import type {
  CallParticipantRole,
  CallRoomIceServer,
  CallRoomOutgoingSignal,
  CallRoomSessionFrame,
} from '../../../domain/calls/call-room'
import type {
  RoomLocalMedia,
  RoomPeer,
  RoomPeerFactory,
  RoomPeerState,
} from '../../ports/room-call-media'
import type { Clock } from '../../ports/clock'
import type { PageVisibility } from '../../ports/page-visibility'
import type { ScheduledTask, Scheduler } from '../../ports/scheduler'
import type { CallRoomSessionState } from './call-room-session-service'
import { planPeerLinks } from './room-peer-plan'

type SignalFrame = Extract<CallRoomSessionFrame, { type: 'signal' }>

/** The subset of the room session that media orchestration depends on. */
export interface RoomCallSession {
  readonly state: CallRoomSessionState
  subscribe(listener: (state: CallRoomSessionState) => void): () => void
  onSignal(listener: (signal: SignalFrame) => void): () => void
  onRestored(listener: (participantId: string | null) => void): () => void
  sendSignal(signal: CallRoomOutgoingSignal): boolean
}

export interface RoomIceSource {
  iceServers(roomId: string): Promise<CallRoomIceServer[]>
}

export type RoomMediaStatus = 'idle' | 'starting' | 'ready'
export type RoomMediaError = 'microphone_denied' | 'camera_failed' | 'screen_failed' | 'calls_unavailable'

export interface RoomRemoteView {
  participantId: string
  displayName: string
  role: CallParticipantRole
  connected: boolean
  /** Remote audio only: play it on its own element, independent of video frames. */
  audio: MediaStream | null
  /** Remote camera/screen only: render it muted. */
  video: MediaStream | null
  peerState: RoomPeerState
}

export interface RoomCallState {
  media: RoomMediaStatus
  /** Current local camera/screen preview; replaced after every track change. */
  localPreview: MediaStream | null
  mediaError: RoomMediaError | null
  microphoneEnabled: boolean
  /** A microphone is captured; false after a denied capture (the mic button retries). */
  microphoneAvailable: boolean
  /** The system silenced a microphone that is switched on: nobody hears us now. */
  microphoneInterrupted: boolean
  cameraEnabled: boolean
  screenSharing: boolean
  remotes: RoomRemoteView[]
}

export const IDLE_ROOM_CALL_STATE: RoomCallState = {
  media: 'idle',
  localPreview: null,
  mediaError: null,
  microphoneEnabled: false,
  microphoneAvailable: false,
  microphoneInterrupted: false,
  cameraEnabled: false,
  screenSharing: false,
  remotes: [],
}

/** What the participant chose on the pre-join screen. */
export interface RoomJoinPreferences {
  microphone: boolean
  camera: boolean
}

export const DEFAULT_ROOM_JOIN_PREFERENCES: RoomJoinPreferences = { microphone: true, camera: false }

interface Link {
  peer: RoomPeer
  remoteGeneration: number
  localGeneration: number
  audio: MediaStream | null
  video: MediaStream | null
  peerState: RoomPeerState
}

const MAX_PENDING_SIGNALS = 64
/** Relay credentials live at least 5 minutes on the server; never use older ones. */
const ICE_SERVERS_MAX_AGE_MS = 4 * 60_000
/** Negotiation waits for fresh relay credentials, but not for a stalled request. */
const ICE_REQUEST_TIMEOUT_MS = 5_000
const ICE_RETRY_MS = 3_000
/** The system usually gives an interrupted microphone back within a moment. */
const RESTORE_CAPTURE_DELAY_MS = 1_500

/**
 * Whether the local participant is in a live call: joined, and the host is
 * present (or is us). Guests never capture media while they wait for the host;
 * the server does not relay guest-to-guest signaling without the host anyway.
 */
export function roomCallReady(state: CallRoomSessionState): boolean {
  if (state.ended !== null || state.status !== 'joined' || state.you === null) return false
  return state.you.role === 'host' || state.participants.some(item => item.role === 'host')
}

/**
 * Builds one WebRTC link per joined participant on top of the room session.
 * Room calls carry no endpoint verification; the UI labels them accordingly.
 */
export class RoomCallService {
  private readonly links = new Map<string, Link>()
  private readonly pending: SignalFrame[] = []
  private readonly listeners = new Set<(state: RoomCallState) => void>()
  private unsubscribers: (() => void)[] = []
  private iceServers: { servers: CallRoomIceServer[], loadedAt: number } | null = null
  private iceRequest: Promise<void> | null = null
  private iceRetry: ScheduledTask | null = null
  private restoreTask: ScheduledTask | null = null
  /** One automatic capture per interruption, so a held microphone is not fought over. */
  private restoreAttempted = false
  private mediaStarted = false
  private roomId: string | null = null
  /** Bumped by stop(): async media work of an earlier run must not touch this one. */
  private run = 0
  private preferences: RoomJoinPreferences = DEFAULT_ROOM_JOIN_PREFERENCES
  /**
   * The permission probe of the last join click. The real capture waits for it:
   * a second getUserMedia racing the probe could be the one the probe's late
   * result mutes (iOS Safari keeps one capture per device), or prompt twice.
   */
  private priming: Promise<unknown> = Promise.resolve()
  private queue: Promise<void> = Promise.resolve()
  private current: RoomCallState = IDLE_ROOM_CALL_STATE

  constructor(
    private readonly session: RoomCallSession,
    private readonly ice: RoomIceSource,
    private readonly media: RoomLocalMedia,
    private readonly createPeer: RoomPeerFactory,
    private readonly clock: Clock,
    private readonly scheduler: Scheduler,
    private readonly visibility: PageVisibility,
  ) {}

  get state(): RoomCallState {
    return this.current
  }

  get screenShareSupported(): boolean {
    return this.media.screenShareSupported
  }

  subscribe(listener: (state: RoomCallState) => void): () => void {
    this.listeners.add(listener)
    listener(this.current)
    return () => this.listeners.delete(listener)
  }

  /**
   * Call synchronously from the join click, before any other await: the browser
   * asks for permission inside the gesture and the devices are released at once.
   * The capture after admission then succeeds without a prompt.
   */
  async primeMedia(preferences: RoomJoinPreferences = DEFAULT_ROOM_JOIN_PREFERENCES): Promise<void> {
    // The microphone is always captured on join (muted if so chosen), so it is
    // always primed; the camera only when the participant wants it.
    const priming = this.media.primePermissions({ microphone: true, camera: preferences.camera })
    this.priming = priming
    await priming
  }

  start(roomId: string, preferences: RoomJoinPreferences = DEFAULT_ROOM_JOIN_PREFERENCES): void {
    this.stop()
    this.roomId = roomId
    this.preferences = { ...preferences }
    this.emit({ mediaError: null })
    this.unsubscribers = [
      this.session.subscribe(state => this.schedule(state)),
      this.session.onSignal(signal => this.route(signal)),
      this.session.onRestored(participantId => this.signalingRestored(participantId)),
      this.media.onTracksChanged(() => this.tracksChanged()),
      this.visibility.subscribe(() => this.pageReturned()),
    ]
  }

  stop(): void {
    this.run += 1
    for (const unsubscribe of this.unsubscribers) unsubscribe()
    this.unsubscribers = []
    this.roomId = null
    this.closeAll()
    if (this.mediaStarted) this.media.stop()
    this.mediaStarted = false
    this.iceServers = null
    this.iceRequest = null
    this.iceRetry?.cancel()
    this.iceRetry = null
    this.cancelRestore()
    this.emit({
      media: 'idle',
      localPreview: null,
      microphoneEnabled: false,
      microphoneAvailable: false,
      microphoneInterrupted: false,
      cameraEnabled: false,
      screenSharing: false,
    })
  }

  /**
   * Mute/unmute, or retry the capture when no microphone is available (e.g. it
   * was denied). Call directly from a click so a retry still has the gesture.
   */
  async toggleMicrophone(): Promise<void> {
    if (!this.mediaStarted) return
    const status = this.media.status()
    if (status.microphoneCaptured) {
      this.media.setMicrophoneEnabled(!status.microphone)
      this.emitMediaStatus()
      return
    }
    const run = this.run
    const captured = await this.captureMicrophone()
    if (this.run !== run) return
    if (captured) this.clearError('microphone_denied')
    else this.emit({ mediaError: 'microphone_denied' })
    this.emitMediaStatus()
  }

  async toggleCamera(): Promise<void> {
    try {
      await this.media.setCameraEnabled(!this.media.status().camera)
      this.clearError('camera_failed')
    } catch {
      this.emit({ mediaError: 'camera_failed' })
    }
    this.emitMediaStatus()
  }

  /** Call directly from a click: the browser picker needs transient activation. */
  async toggleScreenShare(): Promise<void> {
    if (this.media.status().screen) {
      this.media.stopScreenShare()
      this.emitMediaStatus()
      return
    }
    try {
      await this.media.startScreenShare()
      this.clearError('screen_failed')
    } catch {
      this.emit({ mediaError: 'screen_failed' })
    }
    this.emitMediaStatus()
  }

  private schedule(state: CallRoomSessionState): void {
    this.queue = this.queue.then(() => this.reconcile(state)).catch(() => undefined)
  }

  private async reconcile(state: CallRoomSessionState): Promise<void> {
    const roomId = this.roomId
    if (roomId === null) return
    if (state.ended !== null || state.status !== 'joined' || state.you === null) {
      this.closeAll()
      if (state.ended !== null && this.mediaStarted) {
        // A capture still in flight must not finish (or turn the camera on) later.
        this.run += 1
        this.media.stop()
        this.mediaStarted = false
        this.cancelRestore()
        this.emitMediaStatus()
      }
      return
    }
    if (!this.mediaStarted) {
      if (!roomCallReady(state)) return
      this.startMedia()
    }
    const run = this.run
    const servers = await this.currentIceServers()
    if (this.run !== run) return
    if (servers === null) {
      this.emit({ mediaError: 'calls_unavailable' })
      this.iceRetry?.cancel()
      this.iceRetry = this.scheduler.once(ICE_RETRY_MS, () => this.schedule(this.session.state))
      return
    }
    this.clearError('calls_unavailable')
    this.applyPlan(this.session.state, servers)
  }

  /** Fresh relay credentials, the last known ones if the request fails, or null. */
  private async currentIceServers(): Promise<CallRoomIceServer[] | null> {
    const roomId = this.roomId
    const known = this.iceServers
    if (roomId === null) return null
    if (known !== null && this.clock.nowMilliseconds() - known.loadedAt < ICE_SERVERS_MAX_AGE_MS) {
      return known.servers
    }
    const run = this.run
    this.iceRequest ??= this.ice.iceServers(roomId).then(servers => {
      if (this.run === run) this.iceServers = { servers, loadedAt: this.clock.nowMilliseconds() }
    }, () => undefined).finally(() => {
      if (this.run === run) this.iceRequest = null
    })
    let expire = (): void => undefined
    const expired = new Promise<void>(resolve => { expire = resolve })
    const timeout = this.scheduler.once(ICE_REQUEST_TIMEOUT_MS, () => expire())
    await Promise.race([this.iceRequest, expired])
    timeout.cancel()
    return this.run === run ? this.iceServers?.servers ?? null : null
  }

  private applyPlan(state: CallRoomSessionState, iceServers: CallRoomIceServer[]): void {
    const you = state.you
    if (you === null || state.status !== 'joined' || state.ended !== null) return
    const relevant = state.participants.filter(
      item => item.connected || this.links.has(item.participantId),
    )
    const plan = planPeerLinks(you.generation, relevant, this.links)
    for (const participantId of plan.close) {
      this.links.get(participantId)?.peer.close()
      this.links.delete(participantId)
    }
    for (const { participant, initiator } of plan.open) {
      const remoteGeneration = participant.generation
      const link: Link = {
        peer: this.createPeer({
          initiator,
          iceServers,
          refreshIceServers: () => this.currentIceServers(),
          tracks: this.media.tracks(),
          events: {
            signal: (kind, payload) => {
              this.session.sendSignal({
                to: participant.participantId,
                toGeneration: remoteGeneration,
                kind,
                payload,
              })
            },
            remoteMedia: media => {
              link.audio = media.audio
              link.video = media.video
              this.emitRemotes()
            },
            state: peerState => {
              link.peerState = peerState
              this.emitRemotes()
            },
          },
        }),
        remoteGeneration,
        localGeneration: you.generation,
        audio: null,
        video: null,
        peerState: 'connecting',
      }
      this.links.set(participant.participantId, link)
      void link.peer.start().catch(() => {
        link.peerState = 'failed'
        this.emitRemotes()
      })
    }
    this.flushPending()
    this.emitRemotes()
  }

  private route(signal: SignalFrame): void {
    const link = this.links.get(signal.from)
    if (link === undefined) {
      // A frame may overtake our own reconcile; keep a few until the link exists.
      if (this.pending.length < MAX_PENDING_SIGNALS) this.pending.push(signal)
      return
    }
    if (signal.fromGeneration > link.remoteGeneration) {
      // The remote reconnected and its new link is not built yet: keep the frame.
      if (this.pending.length < MAX_PENDING_SIGNALS) this.pending.push(signal)
      return
    }
    if (link.remoteGeneration !== signal.fromGeneration) return
    void link.peer.handleSignal(signal.kind, signal.payload).catch(() => undefined)
  }

  private flushPending(): void {
    const frames = this.pending.splice(0)
    for (const frame of frames) {
      const link = this.links.get(frame.from)
      if (link !== undefined && link.remoteGeneration === frame.fromGeneration) {
        void link.peer.handleSignal(frame.kind, frame.payload).catch(() => undefined)
      }
    }
  }

  /** Links kept over a signaling outage may have lost an offer, answer or candidate. */
  private signalingRestored(participantId: string | null): void {
    for (const [id, link] of this.links) {
      if (participantId === null || id === participantId) link.peer.recover()
    }
  }

  private tracksChanged(): void {
    const tracks = this.media.tracks()
    for (const link of this.links.values()) {
      void link.peer.replaceTracks(tracks).catch(() => undefined)
    }
    this.emitMediaStatus()
    const status = this.media.status()
    if (!status.microphoneInterrupted && !status.cameraInterrupted) this.cancelRestore()
    // In the background a capture would only fail; pageReturned() handles it then.
    else if (this.visibility.isVisible()) this.scheduleRestore()
  }

  private pageReturned(): void {
    if (!this.mediaStarted) return
    const status = this.media.status()
    if (!status.microphoneInterrupted && !status.cameraInterrupted) return
    this.cancelRestore()
    this.scheduleRestore()
  }

  /** Give the system a moment to hand the devices back, then capture them again. */
  private scheduleRestore(): void {
    if (this.restoreAttempted || this.restoreTask !== null || !this.mediaStarted) return
    const run = this.run
    this.restoreTask = this.scheduler.once(RESTORE_CAPTURE_DELAY_MS, () => {
      this.restoreTask = null
      this.restoreAttempted = true
      void this.media.restoreInterrupted().catch(() => {
        if (this.run !== run || this.media.status().microphoneCaptured) return
        this.emit({ mediaError: 'microphone_denied' })
      })
    })
  }

  private cancelRestore(): void {
    this.restoreTask?.cancel()
    this.restoreTask = null
    this.restoreAttempted = false
  }

  private closeAll(): void {
    for (const link of this.links.values()) link.peer.close()
    this.links.clear()
    this.pending.splice(0)
    this.emitRemotes()
  }

  private emitRemotes(): void {
    const participants = new Map(
      this.session.state.participants.map(item => [item.participantId, item]),
    )
    const remotes: RoomRemoteView[] = []
    for (const [participantId, link] of this.links) {
      const participant = participants.get(participantId)
      if (participant === undefined) continue
      remotes.push({
        participantId,
        displayName: participant.displayName,
        role: participant.role,
        connected: participant.connected,
        audio: link.audio,
        video: link.video,
        peerState: link.peerState,
      })
    }
    this.emit({ remotes })
  }

  /**
   * First capture after joining. Links are built without waiting for it: an
   * unanswered permission prompt must not keep the participant from hearing the
   * others. Captured tracks reach every link through onTracksChanged.
   */
  private startMedia(): void {
    this.mediaStarted = true
    this.emit({ media: 'starting' })
    void this.captureInitialMedia(this.run)
  }

  private async captureInitialMedia(run: number): Promise<void> {
    // primePermissions never rejects; its devices are released before we capture.
    await this.priming
    if (this.run !== run) return
    // Without a microphone the participant can still listen and watch.
    let error: RoomMediaError | null = (await this.captureMicrophone()) ? null : 'microphone_denied'
    if (this.run !== run) return
    if (error === null && !this.preferences.microphone) this.media.setMicrophoneEnabled(false)
    if (this.preferences.camera) {
      try {
        await this.media.setCameraEnabled(true)
      } catch {
        error ??= 'camera_failed'
      }
      if (this.run !== run) return
    }
    this.emit(error === null ? { media: 'ready' } : { media: 'ready', mediaError: error })
    this.emitMediaStatus()
  }

  /** Clear only the error a successful action resolved, not an unrelated one. */
  private clearError(resolved: RoomMediaError): void {
    if (this.current.mediaError === resolved) this.emit({ mediaError: null })
  }

  private async captureMicrophone(): Promise<boolean> {
    try {
      await this.media.startMicrophone()
      return true
    } catch {
      return false
    }
  }

  private emitMediaStatus(): void {
    const status = this.mediaStarted
      ? this.media.status()
      : {
          microphone: false,
          microphoneCaptured: false,
          microphoneInterrupted: false,
          camera: false,
          screen: false,
        }
    this.emit({
      localPreview: this.mediaStarted ? this.media.preview() : null,
      microphoneEnabled: status.microphone,
      microphoneAvailable: status.microphoneCaptured,
      microphoneInterrupted: status.microphone && status.microphoneInterrupted,
      cameraEnabled: status.camera,
      screenSharing: status.screen,
    })
  }

  private emit(patch: Partial<RoomCallState>): void {
    this.current = { ...this.current, ...patch }
    for (const listener of this.listeners) listener(this.current)
  }
}
