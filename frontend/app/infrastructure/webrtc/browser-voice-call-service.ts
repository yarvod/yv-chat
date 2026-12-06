import type { CallRealtimeFrame } from '../../domain/messaging/realtime'
import type { OutgoingCallSignal } from '../../application/ports/realtime-gateway'
import type {
  ScreenShareQuality,
  VoiceCallAudioOutput,
  VoiceCallState,
  VoiceCallSummary,
} from '../../domain/calls/voice-call'
import {
  DEFAULT_SCREEN_SHARE_QUALITY,
  SCREEN_SHARE_FRAME_RATES,
  SCREEN_SHARE_RESOLUTIONS,
} from '../../domain/calls/voice-call'
import {
  BrowserCallToneService,
  type CallTonePlayer,
} from '../browser/browser-call-tone-service'
import type { CallIdentityGateway } from '../../application/ports/call-identity-gateway'
import type {
  NativeCallAudioPort,
  NativeCallAudioRoute,
  NativeCallAudioState,
} from '../../application/ports/native-call-audio'

interface CallSignalingTransport {
  sendCallSignal(signal: OutgoingCallSignal): boolean
  /** Called on every realtime (re)connect; returns an unsubscribe function. */
  onConnected?(listener: () => void): () => void
}

interface PendingTerminalSignal {
  readonly signal: OutgoingCallSignal
  readonly expiresAt: number
}

interface CallConfigGateway {
  load(): Promise<{ enabled: boolean, configuration: RTCConfiguration }>
}

interface AudioOutputMediaDevices extends MediaDevices {
  selectAudioOutput?: () => Promise<MediaDeviceInfo>
}

interface ScreenCaptureOptions {
  video: boolean | (MediaTrackConstraints & { displaySurface?: 'monitor' | 'window' | 'browser' })
  audio: boolean
  monitorTypeSurfaces?: 'include' | 'exclude'
  selfBrowserSurface?: 'include' | 'exclude'
  surfaceSwitching?: 'include' | 'exclude'
}

interface ScreenCaptureMediaDevices {
  getDisplayMedia?: (constraints?: ScreenCaptureOptions) => Promise<MediaStream>
}

const VIDEO_MAX_BITRATE = 1_200_000
const CALL_CONNECTION_TIMEOUT_MS = 30_000
const CALL_RECONNECT_TIMEOUT_MS = 15_000
const MAX_BUFFERED_ICE_CANDIDATES = 64
const AUDIO_BLOCKED_NOTICE = 'Нажмите на экран, чтобы включить звук'
const MEDIA_CHECK_DELAY_MS = 6_000
const NO_INCOMING_AUDIO_NOTICE = 'Звук от собеседника не доходит. Проверьте сеть или позвоните ещё раз'
const NO_OUTGOING_AUDIO_NOTICE = 'Ваш микрофон не передаёт звук. Проверьте разрешение на микрофон'
// A terminal signal that could not be sent (socket closed) is retried on the
// next realtime open, so the server does not keep a stale call that blocks the
// next call in the conversation. The server forgets ringing calls after 60 s.
const TERMINAL_SIGNAL_TTL_MS = 60_000
const MAX_PENDING_TERMINAL_SIGNALS = 8

function screenShareConstraints(quality: ScreenShareQuality): MediaTrackConstraints {
  const width = { 720: 1_280, 1080: 1_920, 1440: 2_560 }[quality.resolution]
  return {
    width: { ideal: width, max: width },
    height: { ideal: quality.resolution, max: quality.resolution },
    frameRate: { ideal: quality.frameRate, max: quality.frameRate },
  }
}

function screenShareBitrate(quality: ScreenShareQuality): number {
  const base = { 720: 1_200_000, 1080: 1_800_000, 1440: 3_000_000 }[quality.resolution]
  return base * quality.frameRate / 15
}

function cameraConstraints(facingMode: VoiceCallState['cameraFacingMode']): MediaTrackConstraints {
  return {
    facingMode: { ideal: facingMode },
    width: { ideal: 1_280, max: 1_280 },
    height: { ideal: 720, max: 720 },
    frameRate: { ideal: 24, max: 30 },
  }
}

export type VoiceCallHistoryRecorder = (
  conversationId: string,
  summary: VoiceCallSummary,
) => Promise<boolean>

const IDLE_STATE: VoiceCallState = {
  phase: 'idle',
  conversationId: null,
  callId: null,
  muted: false,
  startedAt: null,
  notice: null,
  audioOutputSupported: false,
  audioOutputPickerSupported: false,
  audioOutputs: [],
  selectedAudioOutputId: '',
  identityVerified: false,
  verificationCode: null,
  cameraSupported: false,
  cameraEnabled: false,
  cameraBusy: false,
  cameraFacingMode: 'user',
  screenShareSupported: false,
  screenSharing: false,
  screenShareQuality: DEFAULT_SCREEN_SHARE_QUALITY,
  remoteVideoEnabled: false,
}

interface AuthenticatedOffer {
  sdp: string
  signature: Uint8Array
  callerUserId: string
  callerDeviceId: string
  calleeUserId: string
}

export class BrowserVoiceCallService {
  private state: VoiceCallState = IDLE_STATE
  private listeners = new Set<(state: VoiceCallState) => void>()
  private peer: RTCPeerConnection | null = null
  private localStream: MediaStream | null = null
  private remoteAudio: HTMLAudioElement | null = null
  private remoteAudioStream: MediaStream | null = null
  private remoteAudioBlocked = false
  private mediaCheckTimer: ReturnType<typeof setTimeout> | null = null
  private remoteMediaStream: MediaStream | null = null
  private cameraStream: MediaStream | null = null
  private screenStream: MediaStream | null = null
  private restoreCameraAfterScreenShare = false
  private videoSender: RTCRtpSender | null = null
  private localVideoElement: HTMLVideoElement | null = null
  private remoteVideoElement: HTMLVideoElement | null = null
  private cameraOperation: Promise<void> | null = null
  private cameraOperationToken = 0
  private pendingOffer: AuthenticatedOffer | null = null
  private localOffer: AuthenticatedOffer | null = null
  private pendingCandidates: RTCIceCandidateInit[] = []
  private pendingLocalCandidates: string[] = []
  private localDescriptionSignaled = false
  private ringTimer: ReturnType<typeof setTimeout> | null = null
  private connectionTimer: ReturnType<typeof setTimeout> | null = null
  private caller = false
  private offerSent = false
  private summaryRecorded = false
  private connectedAt: number | null = null
  private listeningForDeviceChanges = false
  private nativeAudioActive = false
  private stopNativeAudioSubscription: (() => Promise<void>) | null = null
  private nativeAudioCleanup: Promise<void> = Promise.resolve()
  private signalingQueue: Promise<void> = Promise.resolve()
  private signalingGeneration = 0
  private operationGeneration = 0
  private pendingTerminalSignals: PendingTerminalSignal[] = []
  private readonly stopConnectedSubscription: (() => void) | null

  constructor(
    private readonly signaling: CallSignalingTransport,
    private readonly config: CallConfigGateway,
    private readonly identity: CallIdentityGateway,
    private readonly localUserId: string,
    private readonly localDeviceId: string,
    private readonly recordHistory: VoiceCallHistoryRecorder | null = null,
    private readonly tones: CallTonePlayer = new BrowserCallToneService(),
    private readonly nativeCallAudio: NativeCallAudioPort | null = null,
  ) {
    this.stopConnectedSubscription = signaling.onConnected?.(
      () => this.flushTerminalSignals(),
    ) ?? null
  }

  subscribe(listener: (state: VoiceCallState) => void): () => void {
    this.listeners.add(listener)
    listener(this.state)
    return () => this.listeners.delete(listener)
  }

  async start(conversationId: string, calleeUserId: string): Promise<void> {
    if (this.state.phase !== 'idle' && this.state.phase !== 'ended' && this.state.phase !== 'error') {
      return
    }
    this.invalidatePendingSignals()
    this.cleanup()
    const generation = this.operationGeneration
    this.tones.unlock()
    // Unlock remote playback inside the click, before any await expires it.
    this.primeRemoteAudio()
    const callId = crypto.randomUUID()
    this.caller = true
    this.offerSent = false
    this.localDescriptionSignaled = false
    this.pendingLocalCandidates = []
    this.summaryRecorded = false
    this.connectedAt = null
    this.update({
      phase: 'connecting',
      conversationId,
      callId,
      muted: false,
      startedAt: null,
      notice: 'Подключаем микрофон…',
      audioOutputSupported: false,
      audioOutputPickerSupported: false,
      audioOutputs: [],
      selectedAudioOutputId: '',
      identityVerified: false,
      verificationCode: null,
      cameraSupported: false,
      cameraEnabled: false,
      cameraBusy: false,
      cameraFacingMode: 'user',
      screenShareSupported: false,
      screenSharing: false,
      screenShareQuality: this.state.screenShareQuality,
      remoteVideoEnabled: false,
    })
    try {
      const peer = await this.preparePeer()
      if (!peer || generation !== this.operationGeneration) return
      const offer = await peer.createOffer({ offerToReceiveAudio: true })
      if (generation !== this.operationGeneration) return
      await peer.setLocalDescription(offer)
      if (generation !== this.operationGeneration) return
      const sdp = peer.localDescription?.sdp
      if (!sdp) throw new Error('missing local SDP')
      const signed = await this.identity.signCallBinding({
        role: 'offer',
        conversationId,
        callId,
        callerUserId: this.localUserId,
        callerDeviceId: this.localDeviceId,
        calleeUserId,
        calleeDeviceId: null,
        sdp,
      })
      if (generation !== this.operationGeneration) return
      this.localOffer = {
        sdp,
        signature: signed.signature,
        callerUserId: this.localUserId,
        callerDeviceId: this.localDeviceId,
        calleeUserId,
      }
      if (!this.send({
        type: 'call_offer',
        version: 2,
        conversation_id: conversationId,
        call_id: callId,
        sdp,
        identity_signature: bytesToHex(signed.signature),
      })) {
        throw new Error('signaling unavailable')
      }
      this.localDescriptionSignaled = true
      this.flushLocalCandidates()
      this.offerSent = true
      this.update({ ...this.state, phase: 'outgoing', notice: 'Вызываем…' })
      this.tones.startOutgoing()
      this.armRingTimeout()
    } catch (error) {
      if (generation !== this.operationGeneration) return
      this.fail(this.microphoneError(error))
    }
  }

  async accept(): Promise<void> {
    if (
      this.state.phase !== 'incoming'
      || !this.state.conversationId
      || !this.state.callId
      || !this.pendingOffer
    ) return
    const generation = this.operationGeneration
    const offer = this.pendingOffer
    const conversationId = this.state.conversationId
    const callId = this.state.callId
    this.tones.unlock()
    // Unlock remote playback inside the tap, before any await expires it.
    this.primeRemoteAudio()
    this.tones.stop()
    this.clearRingTimeout()
    this.update({ ...this.state, phase: 'connecting', notice: 'Соединяем…' })
    try {
      const peer = await this.preparePeer()
      if (!peer || generation !== this.operationGeneration) return
      await peer.setRemoteDescription({ type: 'offer', sdp: offer.sdp })
      if (generation !== this.operationGeneration) return
      this.bindIncomingVideoSender(peer)
      await this.flushCandidates()
      if (generation !== this.operationGeneration) return
      const answer = await peer.createAnswer()
      if (generation !== this.operationGeneration) return
      await peer.setLocalDescription(answer)
      if (generation !== this.operationGeneration) return
      const sdp = peer.localDescription?.sdp
      if (!sdp) throw new Error('missing local SDP')
      const signed = await this.identity.signCallBinding({
        role: 'answer',
        conversationId,
        callId,
        callerUserId: offer.callerUserId,
        callerDeviceId: offer.callerDeviceId,
        calleeUserId: this.localUserId,
        calleeDeviceId: this.localDeviceId,
        sdp,
      })
      const verification = await this.identity.deriveCallVerificationCode({
        conversationId,
        callId,
        callerUserId: offer.callerUserId,
        callerDeviceId: offer.callerDeviceId,
        calleeUserId: this.localUserId,
        calleeDeviceId: this.localDeviceId,
        offerSdp: offer.sdp,
        offerSignature: offer.signature,
        answerSdp: sdp,
        answerSignature: signed.signature,
      })
      if (generation !== this.operationGeneration) return
      if (!this.send({
        type: 'call_answer',
        version: 2,
        conversation_id: this.state.conversationId,
        call_id: this.state.callId,
        sdp,
        identity_signature: bytesToHex(signed.signature),
      })) throw new Error('signaling unavailable')
      this.localDescriptionSignaled = true
      this.flushLocalCandidates()
      this.pendingOffer = null
      this.update({
        ...this.state,
        identityVerified: true,
        verificationCode: verification.code,
        notice: 'Устройство подтверждено MLS',
      })
      this.armConnectionTimeout(CALL_CONNECTION_TIMEOUT_MS)
    } catch (error) {
      if (generation !== this.operationGeneration) return
      this.fail(this.microphoneError(error), true)
    }
  }

  reject(): void {
    if (this.state.phase !== 'incoming') return
    this.invalidatePendingSignals()
    this.sendTerminal('call_rejected', 'declined')
    this.finish('Звонок отклонён', 'declined')
  }

  hangup(): void {
    this.invalidatePendingSignals()
    if (this.state.phase === 'idle') {
      this.cleanup()
      return
    }
    this.sendTerminal('call_ended', 'hangup')
    this.finish(
      'Звонок завершён',
      this.connectedAt === null ? 'cancelled' : 'completed',
    )
  }

  toggleMute(): void {
    const next = !this.state.muted
    for (const track of this.localStream?.getAudioTracks() ?? []) track.enabled = !next
    this.update({ ...this.state, muted: next })
  }

  toggleCamera(): Promise<void> {
    if (this.cameraOperation) return this.cameraOperation
    if (this.state.screenSharing) return Promise.resolve()
    const operation = this.state.cameraEnabled
      ? this.disableCamera()
      : this.enableCamera(this.state.cameraFacingMode)
    const token = ++this.cameraOperationToken
    this.cameraOperation = operation.finally(() => {
      if (this.cameraOperationToken === token) this.cameraOperation = null
    })
    return this.cameraOperation
  }

  switchCamera(): Promise<void> {
    if (this.cameraOperation || !this.state.cameraEnabled || this.state.screenSharing) {
      return this.cameraOperation ?? Promise.resolve()
    }
    const facingMode = this.state.cameraFacingMode === 'user' ? 'environment' : 'user'
    const operation = this.enableCamera(facingMode)
    const token = ++this.cameraOperationToken
    this.cameraOperation = operation.finally(() => {
      if (this.cameraOperationToken === token) this.cameraOperation = null
    })
    return this.cameraOperation
  }

  toggleScreenShare(): Promise<void> {
    if (this.cameraOperation) return this.cameraOperation
    const operation = this.state.screenSharing
      ? this.stopScreenShare(true)
      : this.startScreenShare()
    const token = ++this.cameraOperationToken
    this.cameraOperation = operation.finally(() => {
      if (this.cameraOperationToken === token) this.cameraOperation = null
    })
    return this.cameraOperation
  }

  setScreenShareQuality(quality: ScreenShareQuality): Promise<void> {
    if (
      !SCREEN_SHARE_RESOLUTIONS.includes(quality.resolution)
      || !SCREEN_SHARE_FRAME_RATES.includes(quality.frameRate)
      || !this.state.identityVerified
      || !this.state.screenShareSupported
      || !['connecting', 'active'].includes(this.state.phase)
    ) return Promise.resolve()
    if (this.cameraOperation) return this.cameraOperation
    const selected = { ...quality }
    if (!this.state.screenSharing) {
      this.update({ ...this.state, screenShareQuality: selected })
      return Promise.resolve()
    }
    const operation = this.applyScreenShareQuality(selected)
    const token = ++this.cameraOperationToken
    this.cameraOperation = operation.finally(() => {
      if (this.cameraOperationToken === token) this.cameraOperation = null
    })
    return this.cameraOperation
  }

  private async applyScreenShareQuality(quality: ScreenShareQuality): Promise<void> {
    const peer = this.peer
    const sender = this.videoSender
    const track = this.screenStream?.getVideoTracks()[0]
    if (!peer || !sender || !track) return
    this.update({ ...this.state, cameraBusy: true, notice: 'Меняем качество демонстрации…' })
    try {
      await track.applyConstraints(screenShareConstraints(quality))
      if (this.peer !== peer || this.screenStream?.getVideoTracks()[0] !== track) return
      await this.limitVideoSender(sender, 'screen', quality)
      if (this.peer !== peer || this.screenStream?.getVideoTracks()[0] !== track) return
      this.update({ ...this.state, screenShareQuality: quality, cameraBusy: false, notice: null })
    } catch {
      // applyConstraints is atomic: a rejected profile leaves the existing
      // capture constraints and sender limits in place.
      if (this.peer !== peer || this.screenStream?.getVideoTracks()[0] !== track) return
      this.update({
        ...this.state,
        cameraBusy: false,
        notice: 'Браузер не смог изменить качество. Демонстрация продолжается в прежнем режиме.',
      })
    }
  }

  attachVideoElements(
    local: HTMLVideoElement | null,
    remote: HTMLVideoElement | null,
  ): void {
    this.detachRemoteVideoListeners()
    if (this.localVideoElement && this.localVideoElement !== local) {
      this.localVideoElement.srcObject = null
    }
    if (this.remoteVideoElement && this.remoteVideoElement !== remote) {
      this.remoteVideoElement.srcObject = null
    }
    this.localVideoElement = local
    this.remoteVideoElement = remote
    this.attachRemoteVideoListeners()
    this.attachStream(local, this.cameraStream)
    this.attachStream(remote, this.state.screenSharing ? null : this.remoteMediaStream)
  }

  async selectAudioOutput(deviceId: string): Promise<void> {
    const allowed = deviceId === '' || this.state.audioOutputs.some(item => (
      item.deviceId === deviceId
    ))
    if (!allowed || !this.state.audioOutputSupported) return
    if (this.nativeCallAudio && this.nativeAudioActive) {
      const route: NativeCallAudioRoute = deviceId === 'native:speaker'
        ? 'speaker'
        : deviceId === 'native:earpiece'
          ? 'earpiece'
          : 'system'
      try {
        this.applyNativeAudioState(await this.nativeCallAudio.selectRoute(route))
        await this.syncNativeProximity()
      } catch {
        this.update({ ...this.state, notice: 'Система не разрешила сменить аудиовыход' })
      }
      return
    }
    const audio = this.remoteAudio
    if (!audio?.setSinkId) return
    try {
      await audio.setSinkId(deviceId)
      this.update({ ...this.state, selectedAudioOutputId: deviceId, notice: null })
    } catch {
      this.update({ ...this.state, notice: 'Браузер не разрешил выбрать этот аудиовыход' })
    }
  }

  async requestAudioOutput(): Promise<void> {
    const audio = this.remoteAudio
    const mediaDevices = navigator.mediaDevices as AudioOutputMediaDevices | undefined
    if (
      !audio?.setSinkId
      || !this.state.audioOutputPickerSupported
      || typeof mediaDevices?.selectAudioOutput !== 'function'
    ) return
    try {
      const selected = await mediaDevices.selectAudioOutput()
      if (selected.kind !== 'audiooutput' || selected.deviceId.length === 0) return
      await audio.setSinkId(selected.deviceId)
      const output = this.describeAudioOutput(selected, this.state.audioOutputs.length)
      const outputs = this.state.audioOutputs.some(item => item.deviceId === output.deviceId)
        ? this.state.audioOutputs
        : [...this.state.audioOutputs, output]
      this.update({
        ...this.state,
        audioOutputs: outputs,
        selectedAudioOutputId: output.deviceId,
        notice: null,
      })
      await this.refreshAudioOutputs(output)
    } catch (error) {
      if (error instanceof DOMException && (
        error.name === 'NotAllowedError' || error.name === 'AbortError'
      )) return
      this.update({ ...this.state, notice: 'Браузер не разрешил выбрать аудиовыход' })
    }
  }

  resumeAudio(): void {
    this.tones.unlock()
    this.playRemoteAudio()
  }

  reset(): void {
    this.invalidatePendingSignals()
    if (this.state.phase === 'incoming') this.reject()
    else if (
      this.state.phase === 'active'
      || this.state.phase === 'connecting'
      || this.state.phase === 'outgoing'
    ) this.hangup()
    this.cleanup()
    this.update(IDLE_STATE)
  }

  dispose(): void {
    this.reset()
    this.tones.dispose()
    this.stopConnectedSubscription?.()
  }

  apply(frame: CallRealtimeFrame): Promise<void> {
    // WebSocket callbacks do not await MLS verification. Keep candidates behind
    // the authenticated offer/answer that establishes their call context.
    const generation = this.signalingGeneration
    const operation = this.signalingQueue.then(async () => {
      if (generation !== this.signalingGeneration) return
      const lifecycle = this.operationGeneration
      try {
        await this.applySignal(frame)
      } catch (error) {
        // An obsolete addIceCandidate rejection must not reach the caller's
        // hangup handler and terminate a newer call.
        if (lifecycle === this.operationGeneration) throw error
      }
    })
    this.signalingQueue = operation.catch(() => undefined)
    return operation
  }

  private invalidatePendingSignals(): void {
    this.signalingGeneration += 1
    // A new call must not wait for an obsolete asynchronous verification.
    this.signalingQueue = Promise.resolve()
  }

  private async applySignal(frame: CallRealtimeFrame): Promise<void> {
    const generation = this.operationGeneration
    if (frame.type === 'call_offer') {
      // Reconnect snapshots repeat the original offer, including after accept.
      if (this.state.callId === frame.callId) return
      if (
        this.state.phase !== 'idle'
        && this.state.phase !== 'ended'
        && this.state.phase !== 'error'
        && this.state.callId !== frame.callId
      ) {
        // Busy is local to this device. Rejecting here would terminate the shared
        // user-level call before another online device has a chance to answer.
        return
      }
      if (!frame.sdp || !frame.identitySignature) return
      let verifiedOffer: AuthenticatedOffer
      try {
        const signature = hexToBytes(frame.identitySignature)
        await this.identity.verifyCallBinding({
          role: 'offer',
          conversationId: frame.conversationId,
          callId: frame.callId,
          callerUserId: frame.actorUserId,
          callerDeviceId: frame.actorDeviceId,
          calleeUserId: this.localUserId,
          calleeDeviceId: null,
          sdp: frame.sdp,
          signature,
        })
        verifiedOffer = {
          sdp: frame.sdp,
          signature,
          callerUserId: frame.actorUserId,
          callerDeviceId: frame.actorDeviceId,
          calleeUserId: this.localUserId,
        }
      } catch {
        if (generation !== this.operationGeneration) return
        this.cleanup()
        this.update({
          ...IDLE_STATE,
          phase: 'error',
          conversationId: frame.conversationId,
          callId: frame.callId,
          notice: 'Не удалось подтвердить устройство звонящего',
        })
        return
      }
      if (generation !== this.operationGeneration) return
      this.cleanup()
      this.caller = false
      this.offerSent = false
      this.localDescriptionSignaled = false
      this.pendingLocalCandidates = []
      this.summaryRecorded = false
      this.connectedAt = null
      this.pendingOffer = verifiedOffer
      this.update({
        phase: 'incoming',
        conversationId: frame.conversationId,
        callId: frame.callId,
        muted: false,
        startedAt: null,
        notice: 'Входящий голосовой звонок',
        audioOutputSupported: false,
        audioOutputPickerSupported: false,
        audioOutputs: [],
      selectedAudioOutputId: '',
      cameraSupported: typeof navigator.mediaDevices?.getUserMedia === 'function',
      cameraEnabled: false,
      cameraBusy: false,
      cameraFacingMode: 'user',
      screenShareSupported: typeof (navigator.mediaDevices as ScreenCaptureMediaDevices | undefined)
        ?.getDisplayMedia === 'function',
      screenSharing: false,
      screenShareQuality: this.state.screenShareQuality,
      remoteVideoEnabled: false,
        identityVerified: true,
        verificationCode: null,
      })
      this.tones.startIncoming()
      navigator.vibrate?.([280, 140, 280])
      this.armRingTimeout()
      return
    }
    if (frame.callId !== this.state.callId) return
    if (['idle', 'ended', 'error'].includes(this.state.phase)) return
    if (
      frame.type === 'call_answer' && this.peer && frame.sdp
      && frame.identitySignature && this.localOffer
    ) {
      const peer = this.peer
      if (peer.remoteDescription) return
      try {
        const signature = hexToBytes(frame.identitySignature)
        const offer = this.localOffer
        await this.identity.verifyCallBinding({
          role: 'answer',
          conversationId: frame.conversationId,
          callId: frame.callId,
          callerUserId: this.localUserId,
          callerDeviceId: this.localDeviceId,
          calleeUserId: frame.actorUserId,
          calleeDeviceId: frame.actorDeviceId,
          sdp: frame.sdp,
          signature,
        })
        const verification = await this.identity.deriveCallVerificationCode({
          conversationId: frame.conversationId,
          callId: frame.callId,
          callerUserId: this.localUserId,
          callerDeviceId: this.localDeviceId,
          calleeUserId: frame.actorUserId,
          calleeDeviceId: frame.actorDeviceId,
          offerSdp: offer.sdp,
          offerSignature: offer.signature,
          answerSdp: frame.sdp,
          answerSignature: signature,
        })
        if (generation !== this.operationGeneration) return
        this.tones.stop()
        this.clearRingTimeout()
        // setRemoteDescription can dispatch connected before its promise settles.
        // Publish the verified identity first, after both MLS operations succeeded.
        this.update({
          ...this.state,
          phase: 'connecting',
          identityVerified: true,
          verificationCode: verification.code,
          notice: 'Устройство подтверждено MLS',
        })
        await peer.setRemoteDescription({ type: 'answer', sdp: frame.sdp })
        if (generation !== this.operationGeneration) return
        await this.flushCandidates()
        if (generation !== this.operationGeneration) return
        this.armConnectionTimeout(CALL_CONNECTION_TIMEOUT_MS)
      } catch {
        if (generation !== this.operationGeneration) return
        this.sendTerminal('call_ended', 'identity_error')
        this.fail('Не удалось подтвердить устройство собеседника')
      }
      return
    }
    if (frame.type === 'ice_candidate' && frame.candidate) {
      let candidate: RTCIceCandidateInit
      try {
        candidate = this.parseCandidate(frame.candidate)
      } catch {
        // One malformed candidate must not end an otherwise healthy call.
        return
      }
      if (!this.peer?.remoteDescription) {
        if (this.pendingCandidates.length < MAX_BUFFERED_ICE_CANDIDATES) {
          this.pendingCandidates.push(candidate)
        }
      } else await this.addRemoteCandidate(this.peer, candidate)
      return
    }
    if (frame.type === 'call_rejected') {
      this.finish(
        frame.reason === 'busy' ? 'Собеседник занят' : 'Звонок отклонён',
        frame.reason === 'busy' ? 'busy' : 'declined',
      )
      return
    }
    if (frame.type === 'call_ended') this.applyRemoteEnd(frame.reason)
  }

  private applyRemoteEnd(reason: string | null): void {
    const connected = this.connectedAt !== null
    switch (reason) {
      case 'timeout':
        this.finish('Звонок завершён', 'missed')
        return
      case 'media_error':
        this.finish('Звонок завершён', 'failed')
        return
      case 'answered_elsewhere':
        this.finish('Принято на другом устройстве', connected ? 'completed' : 'cancelled')
        return
      case 'not_active':
        // The server no longer has this call (ring expired, already ended or
        // never stored), e.g. an answer sent after the 60 s ring window.
        this.finish(
          'Звонок уже завершён',
          connected
            ? 'completed'
            : !this.caller
                ? 'missed'
                : this.state.phase === 'outgoing' ? 'cancelled' : 'failed',
        )
        return
      case 'replaced':
        this.finish('Звонок завершён', connected ? 'completed' : 'cancelled')
        return
      case 'connection_lost':
        this.finish('Связь с собеседником потеряна', connected ? 'completed' : 'failed')
        return
      case 'conflict':
        this.fail('Сервер отклонил сигнал звонка. Попробуйте позвонить ещё раз')
        return
      default:
        this.finish('Звонок завершён', connected ? 'completed' : 'cancelled')
    }
  }

  private async preparePeer(): Promise<RTCPeerConnection | null> {
    const generation = this.operationGeneration
    if (!navigator.mediaDevices?.getUserMedia || typeof RTCPeerConnection === 'undefined') {
      throw new Error('unsupported')
    }
    const loaded = await this.config.load()
    if (generation !== this.operationGeneration) return null
    if (!loaded.enabled) throw new Error('disabled')
    const localStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: false,
    })
    if (generation !== this.operationGeneration) {
      for (const track of localStream.getTracks()) track.stop()
      return null
    }
    this.localStream = localStream
    // The caller keeps the normal media route while it rings, so ringback is
    // played loudly instead of through the quiet earpiece; the call route is
    // switched on when the call connects.
    if (!this.caller) await this.activateNativeAudio()
    if (generation !== this.operationGeneration) return null
    const peer = new RTCPeerConnection(loaded.configuration)
    this.peer = peer
    for (const track of localStream.getAudioTracks()) peer.addTrack(track, localStream)
    if (
      typeof peer.addTransceiver === 'function'
      && (this.caller || typeof peer.getTransceivers !== 'function')
    ) {
      try {
        this.videoSender = peer.addTransceiver('video', { direction: 'sendrecv' }).sender
      } catch {
        this.videoSender = null
      }
    }
    this.update({
      ...this.state,
      cameraSupported: this.videoSender !== null,
      cameraEnabled: false,
      cameraBusy: false,
      cameraFacingMode: 'user',
      screenShareSupported: this.videoSender !== null
        && typeof (navigator.mediaDevices as ScreenCaptureMediaDevices).getDisplayMedia === 'function',
      screenSharing: false,
      remoteVideoEnabled: false,
    })
    this.remoteMediaStream = new MediaStream()
    // An audio element must not also consume the remote video track.
    const remoteAudioStream = this.primeRemoteAudio()
    await this.refreshAudioOutputs()
    if (generation !== this.operationGeneration) return null
    if (!this.listeningForDeviceChanges) {
      navigator.mediaDevices.addEventListener?.('devicechange', this.handleDeviceChange)
      this.listeningForDeviceChanges = true
    }
    peer.addEventListener('track', event => {
      if (this.peer !== peer || !this.remoteMediaStream) return
      if (!this.remoteMediaStream.getTracks().some(track => track.id === event.track.id)) {
        this.remoteMediaStream.addTrack(event.track)
      }
      if (event.track.kind === 'video') {
        const updateRemoteVideo = (): void => {
          if (this.peer !== peer) return
          this.update({
            ...this.state,
            remoteVideoEnabled: event.track.readyState === 'live' && !event.track.muted,
          })
          void this.syncNativeProximity()
        }
        event.track.addEventListener('mute', updateRemoteVideo)
        event.track.addEventListener('unmute', updateRemoteVideo)
        event.track.addEventListener('ended', updateRemoteVideo)
        updateRemoteVideo()
        this.attachStream(
          this.remoteVideoElement,
          this.state.screenSharing ? null : this.remoteMediaStream,
        )
      } else if (this.remoteAudio) {
        if (!remoteAudioStream.getTracks().some(track => track.id === event.track.id)) {
          remoteAudioStream.addTrack(event.track)
        }
        this.playRemoteAudio()
      }
    })
    peer.addEventListener('icecandidate', event => {
      if (this.peer !== peer) return
      if (!event.candidate || !this.state.conversationId || !this.state.callId) return
      this.queueOrSendLocalCandidate(JSON.stringify(event.candidate.toJSON()))
    })
    peer.addEventListener('connectionstatechange', () => {
      if (this.peer !== peer) return
      if (peer.connectionState === 'connected') {
        this.tones.stop()
        this.clearRingTimeout()
        this.clearConnectionTimeout()
        this.connectedAt ??= Date.now()
        if (!this.state.identityVerified) {
          this.fail('Не удалось подтвердить устройство собеседника', true)
          return
        }
        this.update({
          ...this.state,
          phase: 'active',
          startedAt: this.connectedAt,
          // A blocked speaker must stay visible: "connected" with silence is the
          // worst outcome, so the hint is never replaced by the connected state.
          notice: this.remoteAudioBlocked ? AUDIO_BLOCKED_NOTICE : null,
        })
        this.playRemoteAudio()
        this.armMediaCheck(peer)
        if (this.caller) {
          void this.activateNativeAudio().then(() => this.syncNativeProximity())
        } else {
          void this.syncNativeProximity()
        }
      } else if (peer.connectionState === 'disconnected') {
        this.update({
          ...this.state,
          phase: 'connecting',
          notice: 'Восстанавливаем защищённое соединение…',
        })
        this.armConnectionTimeout(CALL_RECONNECT_TIMEOUT_MS)
      } else if (peer.connectionState === 'failed') {
        this.fail('Не удалось установить соединение', true)
      }
    })
    return peer
  }

  private bindIncomingVideoSender(peer: RTCPeerConnection): void {
    if (this.caller || typeof peer.getTransceivers !== 'function') return
    const transceiver = peer.getTransceivers().find(item => (
      item.receiver.track.kind === 'video'
    ))
    if (!transceiver) {
      this.videoSender = null
      this.update({ ...this.state, cameraSupported: false, screenShareSupported: false })
      return
    }
    try {
      transceiver.direction = 'sendrecv'
    } catch {
      this.videoSender = null
      this.update({ ...this.state, cameraSupported: false, screenShareSupported: false })
      return
    }
    this.videoSender = transceiver.sender
    this.update({
      ...this.state,
      cameraSupported: true,
      screenShareSupported: typeof (navigator.mediaDevices as ScreenCaptureMediaDevices)
        .getDisplayMedia === 'function',
    })
  }

  /**
   * Create the remote audio element and start it on an empty stream. Called
   * synchronously from the user's click so mobile browsers and WebViews keep
   * the element unlocked; the remote track is attached later.
   */
  private primeRemoteAudio(): MediaStream {
    if (this.remoteAudio && this.remoteAudioStream) return this.remoteAudioStream
    const stream = new MediaStream()
    const audio = new Audio()
    audio.autoplay = true
    audio.srcObject = stream
    this.remoteAudio = audio
    this.remoteAudioStream = stream
    this.remoteAudioBlocked = false
    this.playRemoteAudio(false)
    return stream
  }

  private playRemoteAudio(reportBlocked = true): void {
    const audio = this.remoteAudio
    if (!audio) return
    const blocked = (): void => {
      if (!reportBlocked || this.remoteAudio !== audio) return
      this.remoteAudioBlocked = true
      if (this.state.phase === 'connecting' || this.state.phase === 'active') {
        this.update({ ...this.state, notice: AUDIO_BLOCKED_NOTICE })
      }
    }
    let playback: Promise<void> | undefined
    try {
      playback = audio.play()
    } catch {
      blocked()
      return
    }
    void Promise.resolve(playback).then(() => {
      if (this.remoteAudio !== audio || !this.remoteAudioBlocked) return
      this.remoteAudioBlocked = false
      if (this.state.notice === AUDIO_BLOCKED_NOTICE) this.update({ ...this.state, notice: null })
    }, blocked)
  }

  /** After connecting, verify audio really flows both ways and say so if not. */
  private armMediaCheck(peer: RTCPeerConnection): void {
    this.clearMediaCheck()
    if (typeof peer.getStats !== 'function') return
    this.mediaCheckTimer = setTimeout(() => {
      this.mediaCheckTimer = null
      void this.checkMediaFlow(peer)
    }, MEDIA_CHECK_DELAY_MS)
  }

  private async checkMediaFlow(peer: RTCPeerConnection): Promise<void> {
    if (this.peer !== peer || this.state.phase !== 'active') return
    let received = 0
    let sent = 0
    try {
      const report = await peer.getStats()
      report.forEach(stat => {
        const item = stat as { type?: string, kind?: string, mediaType?: string, packetsReceived?: number, packetsSent?: number }
        const audio = item.kind === 'audio' || item.mediaType === 'audio'
        if (!audio) return
        if (item.type === 'inbound-rtp') received += item.packetsReceived ?? 0
        if (item.type === 'outbound-rtp') sent += item.packetsSent ?? 0
      })
    } catch {
      return
    }
    if (this.peer !== peer || this.state.phase !== 'active') return
    const microphone = this.localStream?.getAudioTracks()[0]
    const microphoneLive = microphone !== undefined && microphone.readyState === 'live'
    if (received === 0) {
      this.update({ ...this.state, notice: NO_INCOMING_AUDIO_NOTICE })
    } else if (sent === 0 || !microphoneLive) {
      this.update({ ...this.state, notice: NO_OUTGOING_AUDIO_NOTICE })
    }
  }

  private clearMediaCheck(): void {
    if (this.mediaCheckTimer !== null) clearTimeout(this.mediaCheckTimer)
    this.mediaCheckTimer = null
  }

  private async flushCandidates(): Promise<void> {
    const peer = this.peer
    if (!peer) return
    for (const candidate of this.pendingCandidates.splice(0)) {
      if (this.peer !== peer) return
      await this.addRemoteCandidate(peer, candidate)
    }
  }

  private async addRemoteCandidate(
    peer: RTCPeerConnection,
    candidate: RTCIceCandidateInit,
  ): Promise<void> {
    try {
      await peer.addIceCandidate(candidate)
    } catch {
      // Browsers reject individual candidates for benign reasons (unknown mid,
      // end-of-candidates markers, an unsupported transport). ICE continues
      // with the remaining candidates; the connection timeout still applies.
    }
  }

  private queueOrSendLocalCandidate(candidate: string): void {
    if (!this.localDescriptionSignaled) {
      if (this.pendingLocalCandidates.length < MAX_BUFFERED_ICE_CANDIDATES) {
        this.pendingLocalCandidates.push(candidate)
      }
      return
    }
    this.sendLocalCandidate(candidate)
  }

  private flushLocalCandidates(): void {
    for (const candidate of this.pendingLocalCandidates.splice(0)) {
      this.sendLocalCandidate(candidate)
    }
  }

  private sendLocalCandidate(candidate: string): void {
    if (!this.state.conversationId || !this.state.callId) return
    this.send({
      type: 'ice_candidate',
      version: 2,
      conversation_id: this.state.conversationId,
      call_id: this.state.callId,
      candidate,
    })
  }

  private async enableCamera(
    facingMode: VoiceCallState['cameraFacingMode'],
  ): Promise<void> {
    const peer = this.peer
    const sender = this.videoSender
    if (
      !peer || !sender || !this.state.identityVerified
      || !['connecting', 'active'].includes(this.state.phase)
      || !navigator.mediaDevices?.getUserMedia
    ) return
    this.update({ ...this.state, cameraBusy: true, notice: 'Включаем камеру…' })
    let stream: MediaStream | null = null
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: cameraConstraints(facingMode),
      })
      const track = stream.getVideoTracks()[0]
      if (!track) throw new Error('camera track unavailable')
      try {
        track.contentHint = 'motion'
      } catch {
        // Some otherwise compatible WebViews expose a read-only property.
      }
      if (this.peer !== peer || this.videoSender !== sender) {
        for (const item of stream.getTracks()) item.stop()
        return
      }
      await sender.replaceTrack(track)
      await this.limitVideoSender(sender, 'camera')
      if (this.peer !== peer || this.videoSender !== sender) {
        for (const item of stream.getTracks()) item.stop()
        return
      }
      const previous = this.cameraStream
      this.cameraStream = stream
      stream = null
      this.attachStream(this.localVideoElement, this.cameraStream)
      for (const item of previous?.getTracks() ?? []) item.stop()
      this.update({
        ...this.state,
        cameraEnabled: true,
        cameraBusy: false,
        cameraFacingMode: facingMode,
        notice: null,
      })
      void this.updateNativeVideo(true)
    } catch (error) {
      for (const item of stream?.getTracks() ?? []) item.stop()
      if (this.peer !== peer) return
      const denied = error instanceof DOMException && error.name === 'NotAllowedError'
      this.update({
        ...this.state,
        cameraBusy: false,
        notice: denied
          ? 'Разрешите доступ к камере в настройках браузера'
          : 'Не удалось включить камеру — аудиозвонок продолжается',
      })
    }
  }

  private async disableCamera(): Promise<void> {
    const peer = this.peer
    const sender = this.videoSender
    this.update({ ...this.state, cameraBusy: true })
    try {
      await sender?.replaceTrack(null)
    } catch {
      // Stopping the local track below is the privacy-preserving fallback.
    }
    for (const track of this.cameraStream?.getTracks() ?? []) track.stop()
    this.cameraStream = null
    this.attachStream(this.localVideoElement, null)
    if (this.peer !== peer) return
    this.update({ ...this.state, cameraEnabled: false, cameraBusy: false, notice: null })
    void this.updateNativeVideo(false)
  }

  private async startScreenShare(): Promise<void> {
    const peer = this.peer
    const sender = this.videoSender
    const mediaDevices = navigator.mediaDevices as ScreenCaptureMediaDevices | undefined
    if (
      !peer || !sender || !this.state.identityVerified
      || !['connecting', 'active'].includes(this.state.phase)
      || typeof mediaDevices?.getDisplayMedia !== 'function'
    ) return
    this.update({
      ...this.state,
      cameraBusy: true,
      notice: 'Выберите монитор, окно или вкладку в системном окне…',
    })
    let stream: MediaStream | null = null
    try {
      stream = await mediaDevices.getDisplayMedia({
        audio: false,
        monitorTypeSurfaces: 'include',
        selfBrowserSurface: 'exclude',
        surfaceSwitching: 'exclude',
        video: {
          ...screenShareConstraints(this.state.screenShareQuality),
          displaySurface: 'monitor',
        },
      })
      const track = stream.getVideoTracks()[0]
      if (!track) throw new Error('screen track unavailable')
      try {
        track.contentHint = 'detail'
      } catch {
        // Some otherwise compatible WebViews expose a read-only property.
      }
      if (this.peer !== peer || this.videoSender !== sender) {
        for (const item of stream.getTracks()) item.stop()
        return
      }
      this.update({ ...this.state, screenSharing: true })
      await sender.replaceTrack(track)
      await this.limitVideoSender(sender, 'screen')
      if (this.peer !== peer || this.videoSender !== sender) {
        for (const item of stream.getTracks()) item.stop()
        return
      }
      const previousCamera = this.cameraStream
      this.restoreCameraAfterScreenShare = this.state.cameraEnabled
      this.cameraStream = null
      this.screenStream = stream
      stream = null
      track.addEventListener('ended', this.handleScreenShareEnded, { once: true })
      for (const item of previousCamera?.getTracks() ?? []) item.stop()
      this.attachStream(this.localVideoElement, null)
      this.update({
        ...this.state,
        cameraEnabled: false,
        cameraBusy: false,
        screenSharing: true,
        notice: null,
      })
      void this.updateNativeVideo(true)
    } catch (error) {
      for (const item of stream?.getTracks() ?? []) item.stop()
      if (this.peer !== peer) return
      this.update({
        ...this.state,
        cameraBusy: false,
        screenSharing: false,
        notice: this.screenShareError(error),
      })
    }
  }

  private async stopScreenShare(restoreCamera: boolean): Promise<void> {
    const peer = this.peer
    const sender = this.videoSender
    const stream = this.screenStream
    const shouldRestoreCamera = restoreCamera && this.restoreCameraAfterScreenShare
    this.restoreCameraAfterScreenShare = false
    this.screenStream = null
    this.update({ ...this.state, cameraBusy: true })
    for (const track of stream?.getVideoTracks() ?? []) {
      track.removeEventListener('ended', this.handleScreenShareEnded)
    }
    try {
      await sender?.replaceTrack(null)
    } catch {
      // Stopping the captured track below is the privacy-preserving fallback.
    }
    for (const track of stream?.getTracks() ?? []) track.stop()
    this.attachStream(this.localVideoElement, null)
    if (this.peer !== peer) return
    this.update({
      ...this.state,
      cameraBusy: false,
      screenSharing: false,
      notice: null,
    })
    if (shouldRestoreCamera) {
      await this.enableCamera(this.state.cameraFacingMode)
      return
    }
    void this.updateNativeVideo(false)
  }

  private readonly handleScreenShareEnded = (): void => {
    if (!this.state.screenSharing) return
    if (this.cameraOperation) {
      const stream = this.screenStream
      void this.cameraOperation.then(() => {
        if (this.screenStream === stream) this.handleScreenShareEnded()
      })
      return
    }
    const operation = this.stopScreenShare(true)
    const token = ++this.cameraOperationToken
    this.cameraOperation = operation.finally(() => {
      if (this.cameraOperationToken === token) this.cameraOperation = null
    })
  }

  private async limitVideoSender(
    sender: RTCRtpSender,
    source: 'camera' | 'screen',
    quality = this.state.screenShareQuality,
  ): Promise<void> {
    try {
      const parameters = sender.getParameters()
      parameters.encodings ??= []
      if (parameters.encodings.length === 0) parameters.encodings.push({})
      parameters.encodings[0]!.maxBitrate = source === 'screen'
        ? screenShareBitrate(quality)
        : VIDEO_MAX_BITRATE
      parameters.encodings[0]!.maxFramerate = source === 'screen' ? quality.frameRate : 30
      parameters.degradationPreference = source === 'screen' ? 'maintain-resolution' : 'balanced'
      await sender.setParameters(parameters)
    } catch {
      // Browser congestion control remains active when explicit caps are unsupported.
    }
  }

  private attachStream(element: HTMLVideoElement | null, stream: MediaStream | null): void {
    if (!element) return
    if (element.srcObject !== stream) element.srcObject = stream
    if (stream) void element.play().catch(() => undefined)
  }

  private attachRemoteVideoListeners(): void {
    for (const type of ['playing', 'loadeddata', 'resize'] as const) {
      this.remoteVideoElement?.addEventListener(type, this.handleRemoteVideoPlayback)
    }
  }

  private detachRemoteVideoListeners(): void {
    for (const type of ['playing', 'loadeddata', 'resize'] as const) {
      this.remoteVideoElement?.removeEventListener(type, this.handleRemoteVideoPlayback)
    }
  }

  private readonly handleRemoteVideoPlayback = (): void => {
    const element = this.remoteVideoElement
    const hasLiveTrack = this.remoteMediaStream?.getVideoTracks().some(track => (
      track.readyState === 'live'
    )) ?? false
    if (
      !element
      || !this.state.identityVerified
      || !hasLiveTrack
      || element.readyState < 2
      || element.videoWidth === 0
    ) return
    this.update({ ...this.state, remoteVideoEnabled: true })
  }

  private parseCandidate(value: string): RTCIceCandidateInit {
    const parsed = JSON.parse(value) as unknown
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new TypeError('invalid ICE candidate')
    }
    const candidate = (parsed as Record<string, unknown>).candidate
    if (typeof candidate !== 'string' || candidate.length === 0) {
      throw new TypeError('invalid ICE candidate')
    }
    return parsed as RTCIceCandidateInit
  }

  private send(signal: OutgoingCallSignal): boolean {
    return this.signaling.sendCallSignal(signal)
  }

  private sendTerminal(type: 'call_rejected' | 'call_ended', reason: string): void {
    if (!this.state.conversationId || !this.state.callId) return
    const signal: OutgoingCallSignal = {
      type,
      version: 2,
      conversation_id: this.state.conversationId,
      call_id: this.state.callId,
      reason,
    }
    if (this.send(signal)) return
    const now = Date.now()
    // One terminal signal per call: the latest decision replaces earlier ones.
    this.pendingTerminalSignals = [
      ...this.pendingTerminalSignals.filter(item => (
        item.expiresAt > now && item.signal.call_id !== signal.call_id
      )),
      { signal, expiresAt: now + TERMINAL_SIGNAL_TTL_MS },
    ].slice(-MAX_PENDING_TERMINAL_SIGNALS)
  }

  private flushTerminalSignals(): void {
    const now = Date.now()
    const pending = this.pendingTerminalSignals.filter(item => item.expiresAt > now)
    this.pendingTerminalSignals = []
    for (const item of pending) {
      if (!this.send(item.signal)) this.pendingTerminalSignals.push(item)
    }
  }

  private armRingTimeout(): void {
    this.clearRingTimeout()
    this.ringTimer = setTimeout(() => {
      this.sendTerminal('call_ended', 'timeout')
      this.finish('Нет ответа', 'missed')
    }, 60_000)
  }

  private clearRingTimeout(): void {
    if (this.ringTimer !== null) clearTimeout(this.ringTimer)
    this.ringTimer = null
  }

  private armConnectionTimeout(delay: number): void {
    this.clearConnectionTimeout()
    const peer = this.peer
    this.connectionTimer = setTimeout(() => {
      if (this.peer !== peer || peer?.connectionState === 'connected') return
      this.fail('Не удалось установить защищённое соединение. Попробуйте ещё раз', true)
    }, delay)
  }

  private clearConnectionTimeout(): void {
    if (this.connectionTimer !== null) clearTimeout(this.connectionTimer)
    this.connectionTimer = null
  }

  private fail(notice: string, notifyPeer = false): void {
    if (notifyPeer) this.sendTerminal('call_ended', 'media_error')
    this.recordSummary('failed')
    this.cleanup()
    this.update({
      ...this.state,
      phase: 'error',
      notice,
      startedAt: null,
      cameraEnabled: false,
      cameraBusy: false,
      screenSharing: false,
      remoteVideoEnabled: false,
    })
  }

  private finish(notice: string, outcome: VoiceCallSummary['outcome']): void {
    this.recordSummary(outcome)
    this.cleanup()
    this.update({
      ...this.state,
      phase: 'ended',
      notice,
      startedAt: null,
      cameraEnabled: false,
      cameraBusy: false,
      screenSharing: false,
      remoteVideoEnabled: false,
    })
  }

  private cleanup(): void {
    this.operationGeneration += 1
    this.tones.stop()
    navigator.vibrate?.(0)
    this.clearRingTimeout()
    this.clearConnectionTimeout()
    const peer = this.peer
    this.peer = null
    peer?.close()
    for (const track of this.localStream?.getTracks() ?? []) track.stop()
    this.localStream = null
    for (const track of this.cameraStream?.getTracks() ?? []) track.stop()
    this.cameraStream = null
    for (const track of this.screenStream?.getVideoTracks() ?? []) {
      track.removeEventListener('ended', this.handleScreenShareEnded)
    }
    for (const track of this.screenStream?.getTracks() ?? []) track.stop()
    this.screenStream = null
    this.restoreCameraAfterScreenShare = false
    this.videoSender = null
    this.cameraOperationToken += 1
    this.cameraOperation = null
    if (this.localVideoElement) this.localVideoElement.srcObject = null
    this.detachRemoteVideoListeners()
    if (this.remoteVideoElement) this.remoteVideoElement.srcObject = null
    this.remoteMediaStream = null
    this.clearMediaCheck()
    if (this.remoteAudio) this.remoteAudio.srcObject = null
    this.remoteAudio = null
    this.remoteAudioStream = null
    this.remoteAudioBlocked = false
    this.pendingOffer = null
    this.localOffer = null
    this.pendingCandidates = []
    this.pendingLocalCandidates = []
    this.localDescriptionSignaled = false
    this.deactivateNativeAudio()
    if (this.listeningForDeviceChanges) {
      navigator.mediaDevices?.removeEventListener?.('devicechange', this.handleDeviceChange)
      this.listeningForDeviceChanges = false
    }
  }

  private readonly handleDeviceChange = (): void => {
    void this.refreshAudioOutputs()
  }

  private async refreshAudioOutputs(preferred?: VoiceCallAudioOutput): Promise<void> {
    if (this.nativeCallAudio && this.nativeAudioActive) return
    const audio = this.remoteAudio
    const mediaDevices = navigator.mediaDevices as AudioOutputMediaDevices | undefined
    const sinkSupported = typeof audio?.setSinkId === 'function'
    const pickerSupported = sinkSupported
      && typeof mediaDevices?.selectAudioOutput === 'function'
    if (!sinkSupported) {
      this.update({
        ...this.state,
        audioOutputSupported: false,
        audioOutputPickerSupported: false,
        audioOutputs: [],
        selectedAudioOutputId: '',
      })
      return
    }
    if (typeof mediaDevices?.enumerateDevices !== 'function') {
      this.update({
        ...this.state,
        audioOutputSupported: pickerSupported,
        audioOutputPickerSupported: pickerSupported,
        audioOutputs: preferred ? [preferred] : this.state.audioOutputs,
      })
      return
    }
    try {
      const devices = await mediaDevices.enumerateDevices()
      const seen = new Set<string>()
      const outputs = devices.filter(device => (
        device.kind === 'audiooutput'
        && device.deviceId.length > 0
        && device.deviceId !== 'default'
        && !seen.has(device.deviceId)
        && seen.add(device.deviceId)
      )).map((device, index) => this.describeAudioOutput(device, index))
      if (preferred && !outputs.some(item => item.deviceId === preferred.deviceId)) {
        outputs.push(preferred)
      }
      const selected = outputs.some(item => item.deviceId === this.state.selectedAudioOutputId)
        ? this.state.selectedAudioOutputId
        : ''
      if (selected !== this.state.selectedAudioOutputId) await audio.setSinkId('')
      this.update({
        ...this.state,
        audioOutputSupported: true,
        audioOutputPickerSupported: pickerSupported,
        audioOutputs: outputs,
        selectedAudioOutputId: selected,
      })
    } catch {
      this.update({
        ...this.state,
        audioOutputSupported: pickerSupported,
        audioOutputPickerSupported: pickerSupported,
        audioOutputs: preferred ? [preferred] : this.state.audioOutputs,
      })
    }
  }

  private describeAudioOutput(
    device: Pick<MediaDeviceInfo, 'deviceId' | 'label'>,
    index: number,
  ): VoiceCallAudioOutput {
    const label = device.label || `Аудиовыход ${index + 1}`
    const normalized = label.toLocaleLowerCase('ru-RU')
    const kind: VoiceCallAudioOutput['kind'] = (
      /bluetooth|airpods|galaxy buds|pixel buds|wireless/.test(normalized)
        ? 'bluetooth'
        : /earpiece|receiver|разговорн|телефон/.test(normalized)
          ? 'earpiece'
          : /headphone|headset|earphone|наушник|гарнитур/.test(normalized)
            ? 'headphones'
            : /speaker|динамик|громк/.test(normalized)
              ? 'speaker'
              : 'other'
    )
    return { deviceId: device.deviceId, label, kind }
  }

  private async activateNativeAudio(): Promise<void> {
    if (!this.nativeCallAudio || this.nativeAudioActive) return
    await this.nativeAudioCleanup
    try {
      const state = await this.nativeCallAudio.activate(false)
      this.nativeAudioActive = true
      this.applyNativeAudioState(state)
      this.stopNativeAudioSubscription = await this.nativeCallAudio.subscribe(state => {
        if (!this.nativeAudioActive) return
        this.applyNativeAudioState(state)
        void this.syncNativeProximity()
      })
    } catch {
      this.nativeAudioCleanup = this.nativeCallAudio.deactivate().catch(() => undefined)
      this.nativeAudioActive = false
      this.stopNativeAudioSubscription = null
    }
  }

  private applyNativeAudioState(state: NativeCallAudioState): void {
    const selectedAudioOutputId = state.selectedRoute === 'speaker'
      ? 'native:speaker'
      : state.selectedRoute === 'earpiece'
        ? 'native:earpiece'
        : ''
    this.update({
      ...this.state,
      audioOutputSupported: true,
      audioOutputPickerSupported: false,
      audioOutputs: state.outputs,
      selectedAudioOutputId,
      notice: null,
    })
  }

  private async updateNativeVideo(video: boolean): Promise<void> {
    if (!this.nativeCallAudio || !this.nativeAudioActive) return
    try {
      this.applyNativeAudioState(await this.nativeCallAudio.setVideo(video))
      await this.syncNativeProximity()
    } catch {
      // WebRTC remains usable when a platform route transition is unavailable.
    }
  }

  private async syncNativeProximity(): Promise<void> {
    if (!this.nativeCallAudio || !this.nativeAudioActive) return
    const enabled = this.state.phase === 'active'
      && !this.state.cameraEnabled
      && !this.state.screenSharing
      && !this.state.remoteVideoEnabled
      && this.state.selectedAudioOutputId !== 'native:speaker'
    await this.nativeCallAudio.setProximity(enabled).catch(() => undefined)
  }

  private deactivateNativeAudio(): void {
    if (!this.nativeCallAudio || !this.nativeAudioActive) return
    this.nativeAudioActive = false
    const stop = this.stopNativeAudioSubscription
    this.stopNativeAudioSubscription = null
    this.nativeAudioCleanup = Promise.all([
      this.nativeCallAudio.setProximity(false),
      this.nativeCallAudio.deactivate(),
      stop?.() ?? Promise.resolve(),
    ]).then(() => undefined).catch(() => undefined)
  }

  private recordSummary(outcome: VoiceCallSummary['outcome']): void {
    if (
      !this.caller
      || !this.offerSent
      || this.summaryRecorded
      || !this.recordHistory
      || !this.state.conversationId
      || !this.state.callId
    ) return
    this.summaryRecorded = true
    const durationSeconds = this.connectedAt === null
      ? 0
      : Math.max(1, Math.min(8 * 60 * 60, Math.round((Date.now() - this.connectedAt) / 1_000)))
    const recordHistory = this.recordHistory
    void recordHistory(this.state.conversationId, {
      callId: this.state.callId,
      outcome,
      durationSeconds,
    }).catch(() => undefined)
  }

  private microphoneError(error: unknown): string {
    if (error instanceof DOMException && error.name === 'NotAllowedError') {
      return 'Разрешите доступ к микрофону в настройках браузера'
    }
    if (error instanceof Error && error.message === 'unsupported') {
      return 'Этот браузер не поддерживает голосовые звонки'
    }
    if (error instanceof Error && error.message === 'disabled') {
      return 'Звонки отключены на сервере'
    }
    return 'Не удалось начать звонок'
  }

  private screenShareError(error: unknown): string {
    if (error instanceof DOMException) {
      if (error.name === 'AbortError') return 'Демонстрация экрана не начата'
      if (error.name === 'NotAllowedError' || error.name === 'NotReadableError') {
        const settings = /Mac/.test(navigator.userAgent)
          ? 'На Mac: Системные настройки → Конфиденциальность и безопасность → Запись экрана и системного аудио. Разрешите доступ браузеру или yv-chat; если система попросит, перезапустите приложение.'
          : 'Проверьте разрешение на захват экрана в настройках браузера и системы.'
        return `Доступ к экрану не получен. Нажмите «Показать экран», чтобы повторить запрос. Если окно выбора не появляется: ${settings}`
      }
      if (error.name === 'InvalidStateError') {
        return 'Вернитесь в окно звонка и снова нажмите «Показать экран»'
      }
    }
    return 'Не удалось показать экран — звонок продолжается'
  }

  private update(state: VoiceCallState): void {
    const sharingChanged = this.state.screenSharing !== state.screenSharing
    this.state = state
    if (sharingChanged) {
      this.attachStream(this.remoteVideoElement, state.screenSharing ? null : this.remoteMediaStream)
    }
    for (const listener of this.listeners) listener(state)
  }
}

function bytesToHex(value: Uint8Array): string {
  return [...value].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

function hexToBytes(value: string): Uint8Array {
  if (!/^[0-9a-f]{128}$/.test(value)) throw new TypeError('invalid call signature')
  const result = new Uint8Array(64)
  for (let index = 0; index < result.length; index += 1) {
    result[index] = Number.parseInt(value.slice(index * 2, index * 2 + 2), 16)
  }
  return result
}
