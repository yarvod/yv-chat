import type {
  RoomLocalMedia,
  RoomLocalMediaStatus,
  RoomOutgoingTracks,
} from '../../application/ports/room-call-media'

const MICROPHONE: MediaTrackConstraints = {
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
}
const CAMERA: MediaTrackConstraints = {
  width: { ideal: 1280, max: 1280 },
  height: { ideal: 720, max: 720 },
  frameRate: { ideal: 24, max: 30 },
}
const SCREEN: MediaTrackConstraints = {
  width: { max: 1920 },
  height: { max: 1080 },
  frameRate: { ideal: 15, max: 15 },
}

/** Room-only capture; independent from the direct-call media code. */
export class BrowserRoomLocalMedia implements RoomLocalMedia {
  readonly preview = new MediaStream()
  private microphone: MediaStreamTrack | null = null
  private camera: MediaStreamTrack | null = null
  private screen: MediaStreamTrack | null = null
  private readonly listeners = new Set<() => void>()

  constructor(private readonly devices: MediaDevices = navigator.mediaDevices) {}

  get screenShareSupported(): boolean {
    return typeof this.devices?.getDisplayMedia === 'function'
  }

  async startMicrophone(): Promise<void> {
    if (this.microphone !== null) return
    const stream = await this.devices.getUserMedia({ audio: MICROPHONE, video: false })
    this.microphone = stream.getAudioTracks()[0] ?? null
    this.changed()
  }

  setMicrophoneEnabled(enabled: boolean): void {
    if (this.microphone === null) return
    this.microphone.enabled = enabled
    this.changed()
  }

  async setCameraEnabled(enabled: boolean): Promise<void> {
    if (!enabled) {
      this.camera?.stop()
      this.camera = null
      this.changed()
      return
    }
    if (this.camera !== null) return
    const stream = await this.devices.getUserMedia({ audio: false, video: CAMERA })
    this.camera = stream.getVideoTracks()[0] ?? null
    this.changed()
  }

  async startScreenShare(): Promise<void> {
    // getDisplayMedia is the first call so the click's activation is still valid.
    const stream = await this.devices.getDisplayMedia({ video: SCREEN, audio: false })
    const track = stream.getVideoTracks()[0] ?? null
    if (track === null) return
    track.contentHint = 'detail'
    track.addEventListener('ended', () => {
      if (this.screen === track) this.stopScreenShare()
    })
    this.screen?.stop()
    this.screen = track
    this.changed()
  }

  stopScreenShare(): void {
    this.screen?.stop()
    this.screen = null
    this.changed()
  }

  tracks(): RoomOutgoingTracks {
    return { audio: this.microphone, video: this.screen ?? this.camera }
  }

  status(): RoomLocalMediaStatus {
    return {
      microphone: this.microphone?.enabled ?? false,
      camera: this.camera !== null,
      screen: this.screen !== null,
    }
  }

  onTracksChanged(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  stop(): void {
    for (const track of [this.microphone, this.camera, this.screen]) track?.stop()
    this.microphone = null
    this.camera = null
    this.screen = null
    this.changed()
  }

  private changed(): void {
    const { audio, video } = this.tracks()
    for (const track of this.preview.getTracks()) {
      if (track !== audio && track !== video) this.preview.removeTrack(track)
    }
    // The local preview never plays our own microphone back.
    if (video !== null && !this.preview.getTracks().includes(video)) this.preview.addTrack(video)
    for (const listener of this.listeners) listener()
  }
}
