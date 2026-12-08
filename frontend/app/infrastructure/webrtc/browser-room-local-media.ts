import type {
  RoomCaptureRequest,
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
  private current = new MediaStream()
  /** Bumped by stop(): captures that resolve afterwards are released at once. */
  private epoch = 0
  private microphone: MediaStreamTrack | null = null
  private camera: MediaStreamTrack | null = null
  private screen: MediaStreamTrack | null = null
  private readonly listeners = new Set<() => void>()

  constructor(private readonly devices: MediaDevices = navigator.mediaDevices) {}

  get screenShareSupported(): boolean {
    return typeof this.devices?.getDisplayMedia === 'function'
  }

  preview(): MediaStream {
    return this.current
  }

  async primePermissions(request: RoomCaptureRequest): Promise<RoomCaptureRequest> {
    const none: RoomCaptureRequest = { microphone: false, camera: false }
    if (!request.microphone && !request.camera) return none
    try {
      // getUserMedia must be the first call so the click's activation still holds.
      const stream = await this.devices.getUserMedia({
        audio: request.microphone ? MICROPHONE : false,
        video: request.camera ? CAMERA : false,
      })
      const granted = {
        microphone: stream.getAudioTracks().length > 0,
        camera: stream.getVideoTracks().length > 0,
      }
      // Nothing stays live while the guest waits in the lobby.
      for (const track of stream.getTracks()) track.stop()
      return granted
    } catch {
      // A busy or missing camera must not cost the microphone permission.
      if (!request.microphone || !request.camera) return none
      return this.primePermissions({ microphone: true, camera: false })
    }
  }

  async startMicrophone(): Promise<void> {
    if (this.microphone !== null) return
    const epoch = this.epoch
    const stream = await this.devices.getUserMedia({ audio: MICROPHONE, video: false })
    if (this.released(epoch, stream)) return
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
    const epoch = this.epoch
    const stream = await this.devices.getUserMedia({ audio: false, video: CAMERA })
    if (this.released(epoch, stream)) return
    this.camera = stream.getVideoTracks()[0] ?? null
    this.changed()
  }

  async startScreenShare(): Promise<void> {
    // getDisplayMedia is the first call so the click's activation is still valid.
    const epoch = this.epoch
    const stream = await this.devices.getDisplayMedia({ video: SCREEN, audio: false })
    if (this.released(epoch, stream)) return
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
      microphoneCaptured: this.microphone !== null,
      camera: this.camera !== null,
      screen: this.screen !== null,
    }
  }

  onTracksChanged(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  stop(): void {
    this.epoch += 1
    for (const track of [this.microphone, this.camera, this.screen]) track?.stop()
    this.microphone = null
    this.camera = null
    this.screen = null
    this.changed()
  }

  /** Stop tracks of a capture that finished after stop(); the user already left. */
  private released(epoch: number, stream: MediaStream): boolean {
    if (epoch === this.epoch) return false
    for (const track of stream.getTracks()) track.stop()
    return true
  }

  private changed(): void {
    const { video } = this.tracks()
    // Script-side addTrack fires no `addtrack` event, so a fresh stream object is
    // what lets the preview tile notice camera/screen changes. It never carries
    // our own microphone, so we never hear ourselves.
    this.current = new MediaStream(video === null ? [] : [video])
    for (const listener of this.listeners) listener()
  }
}
