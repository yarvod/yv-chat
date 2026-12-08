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
import type { CallRoomSessionState } from './call-room-session-service'
import { planPeerLinks } from './room-peer-plan'

type SignalFrame = Extract<CallRoomSessionFrame, { type: 'signal' }>

/** The subset of the room session that media orchestration depends on. */
export interface RoomCallSession {
  readonly state: CallRoomSessionState
  subscribe(listener: (state: CallRoomSessionState) => void): () => void
  onSignal(listener: (signal: SignalFrame) => void): () => void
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
  cameraEnabled: boolean
  screenSharing: boolean
  remotes: RoomRemoteView[]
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
  private iceServers: CallRoomIceServer[] | null = null
  private iceGeneration: number | null = null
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
  private current: RoomCallState = {
    media: 'idle',
    localPreview: null,
    mediaError: null,
    microphoneEnabled: false,
    microphoneAvailable: false,
    cameraEnabled: false,
    screenSharing: false,
    remotes: [],
  }

  constructor(
    private readonly session: RoomCallSession,
    private readonly ice: RoomIceSource,
    private readonly media: RoomLocalMedia,
    private readonly createPeer: RoomPeerFactory,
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
      this.media.onTracksChanged(() => this.tracksChanged()),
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
    this.iceGeneration = null
    this.emit({
      media: 'idle',
      localPreview: null,
      microphoneEnabled: false,
      microphoneAvailable: false,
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
        this.emitMediaStatus()
      }
      return
    }
    if (!this.mediaStarted) {
      if (!roomCallReady(state)) return
      this.startMedia()
    }
    if (this.iceGeneration !== state.you.generation) {
      try {
        this.iceServers = await this.ice.iceServers(roomId)
        this.iceGeneration = state.you.generation
      } catch {
        if (this.iceServers === null) {
          this.emit({ mediaError: 'calls_unavailable' })
          return
        }
      }
    }
    if (this.roomId !== roomId) return
    this.applyPlan(this.session.state)
  }

  private applyPlan(state: CallRoomSessionState): void {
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
          iceServers: this.iceServers ?? [],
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

  private tracksChanged(): void {
    const tracks = this.media.tracks()
    for (const link of this.links.values()) {
      void link.peer.replaceTracks(tracks).catch(() => undefined)
    }
    this.emitMediaStatus()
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
      : { microphone: false, microphoneCaptured: false, camera: false, screen: false }
    this.emit({
      localPreview: this.mediaStarted ? this.media.preview() : null,
      microphoneEnabled: status.microphone,
      microphoneAvailable: status.microphoneCaptured,
      cameraEnabled: status.camera,
      screenSharing: status.screen,
    })
  }

  private emit(patch: Partial<RoomCallState>): void {
    this.current = { ...this.current, ...patch }
    for (const listener of this.listeners) listener(this.current)
  }
}
