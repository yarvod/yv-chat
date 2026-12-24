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

function ended(track: MediaStreamTrack | null): boolean {
  return track?.readyState === 'ended'
}

/** `muted` is the system's doing (background, phone call); our own mute is `enabled`. */
function interrupted(track: MediaStreamTrack | null): track is MediaStreamTrack {
  return track !== null && (track.muted === true || ended(track))
}

/** Room-only capture; independent from the direct-call media code. */
export class BrowserRoomLocalMedia implements RoomLocalMedia {
  private current = new MediaStream()
  /** Bumped by stop(): captures that resolve afterwards are released at once. */
  private epoch = 0
  private microphone: MediaStreamTrack | null = null
  /** The participant's choice; survives a microphone being captured again. */
  private microphoneEnabled = true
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
    this.adoptMicrophone(stream)
  }

  setMicrophoneEnabled(enabled: boolean): void {
    if (this.microphone === null) return
    this.microphoneEnabled = enabled
    this.microphone.enabled = enabled
    this.changed()
  }

  async restoreInterrupted(): Promise<void> {
    try {
      if (interrupted(this.microphone)) await this.restoreMicrophone(this.microphone)
    } finally {
      if (interrupted(this.camera)) await this.restoreCamera(this.camera)
    }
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
    this.adoptCamera(stream)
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
      microphoneInterrupted: interrupted(this.microphone),
      cameraInterrupted: interrupted(this.camera),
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
    this.microphoneEnabled = true
    this.camera = null
    this.screen = null
    this.changed()
  }

  private adoptMicrophone(stream: MediaStream): void {
    const track = stream.getAudioTracks()[0] ?? null
    this.microphone?.stop()
    this.microphone = track
    if (track !== null) {
      track.enabled = this.microphoneEnabled
      this.watch(track)
    }
    this.changed()
  }

  private adoptCamera(stream: MediaStream): void {
    const track = stream.getVideoTracks()[0] ?? null
    this.camera?.stop()
    this.camera = track
    if (track !== null) {
      this.watch(track)
      track.addEventListener('ended', () => {
        // Unplugged in front of the user: switch off rather than silently pick another
        // camera. Ended in the background, it is captured again on return.
        if (this.camera !== track || document.visibilityState !== 'visible') return
        this.camera = null
        this.changed()
      })
    }
    this.changed()
  }

  private async restoreMicrophone(previous: MediaStreamTrack): Promise<void> {
    const epoch = this.epoch
    let stream: MediaStream
    try {
      stream = await this.devices.getUserMedia({ audio: MICROPHONE, video: false })
    } catch (error) {
      // A muted track may still come back by itself; an ended one never does.
      if (this.microphone === previous && ended(previous)) {
        this.microphone = null
        this.changed()
      }
      throw error
    }
    if (this.released(epoch, stream)) return
    this.adoptMicrophone(stream)
  }

  private async restoreCamera(previous: MediaStreamTrack): Promise<void> {
    const epoch = this.epoch
    let stream: MediaStream
    try {
      stream = await this.devices.getUserMedia({ audio: false, video: CAMERA })
    } catch (error) {
      if (this.camera === previous && ended(previous)) {
        this.camera = null
        this.changed()
      }
      throw error
    }
    if (this.released(epoch, stream)) return
    if (this.camera !== previous) {
      // Turned off (or on again) by the participant in the meantime.
      for (const track of stream.getTracks()) track.stop()
      return
    }
    this.adoptCamera(stream)
  }

  private watch(track: MediaStreamTrack): void {
    const notify = (): void => {
      if (this.microphone === track || this.camera === track) this.notify()
    }
    track.addEventListener('mute', notify)
    track.addEventListener('unmute', notify)
    track.addEventListener('ended', notify)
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
    this.notify()
  }

  private notify(): void {
    for (const listener of this.listeners) listener()
  }
}
