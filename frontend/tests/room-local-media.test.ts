import { afterEach, describe, expect, it, vi } from 'vitest'

import { BrowserRoomLocalMedia } from '../app/infrastructure/webrtc/browser-room-local-media'

function fakeTrack(kind: 'audio' | 'video') {
  return { kind, enabled: true, stop: vi.fn(), addEventListener: vi.fn(), contentHint: '' }
}

function fakeStream(track: ReturnType<typeof fakeTrack>): MediaStream {
  return {
    getTracks: () => [track],
    getAudioTracks: () => (track.kind === 'audio' ? [track] : []),
    getVideoTracks: () => (track.kind === 'video' ? [track] : []),
  } as unknown as MediaStream
}

/** A track the system can mute or end behind the page's back. */
class SystemTrack extends EventTarget {
  enabled = true
  muted = false
  readyState: MediaStreamTrackState = 'live'
  contentHint = ''
  stop = vi.fn()

  constructor(readonly kind: 'audio' | 'video') {
    super()
  }

  mute(muted: boolean): void {
    this.muted = muted
    this.dispatchEvent(new Event(muted ? 'mute' : 'unmute'))
  }

  end(): void {
    this.readyState = 'ended'
    this.dispatchEvent(new Event('ended'))
  }
}

function systemStream(track: SystemTrack): MediaStream {
  return fakeStream(track as unknown as ReturnType<typeof fakeTrack>)
}

describe('room local media', () => {
  afterEach(() => vi.restoreAllMocks())

  it('reports a microphone silenced by the system and its return', async () => {
    const microphone = new SystemTrack('audio')
    const media = new BrowserRoomLocalMedia({
      getUserMedia: vi.fn(async () => systemStream(microphone)),
    } as unknown as MediaDevices)
    await media.startMicrophone()
    const changed = vi.fn()
    media.onTracksChanged(changed)

    microphone.mute(true)
    expect(media.status()).toMatchObject({ microphone: true, microphoneInterrupted: true })
    microphone.mute(false)
    expect(media.status()).toMatchObject({ microphone: true, microphoneInterrupted: false })
    expect(changed).toHaveBeenCalledTimes(2)

    // Nothing to restore: the working track must not be replaced.
    await media.restoreInterrupted()
    expect(microphone.stop).not.toHaveBeenCalled()
  })

  it('captures an ended microphone again and keeps it muted if it was', async () => {
    const first = new SystemTrack('audio')
    const second = new SystemTrack('audio')
    const getUserMedia = vi.fn()
      .mockResolvedValueOnce(systemStream(first))
      .mockResolvedValueOnce(systemStream(second))
    const media = new BrowserRoomLocalMedia({ getUserMedia } as unknown as MediaDevices)
    await media.startMicrophone()
    media.setMicrophoneEnabled(false)

    first.end()
    expect(media.status().microphoneInterrupted).toBe(true)
    await media.restoreInterrupted()

    expect(media.tracks().audio).toBe(second)
    expect(second.enabled).toBe(false)
    expect(media.status()).toMatchObject({
      microphone: false, microphoneCaptured: true, microphoneInterrupted: false,
    })
  })

  it('gives up an ended microphone that cannot be captured but keeps a muted one', async () => {
    const microphone = new SystemTrack('audio')
    const getUserMedia = vi.fn()
      .mockResolvedValueOnce(systemStream(microphone))
      .mockRejectedValue(new DOMException('denied', 'NotAllowedError'))
    const media = new BrowserRoomLocalMedia({ getUserMedia } as unknown as MediaDevices)
    await media.startMicrophone()

    microphone.mute(true)
    await expect(media.restoreInterrupted()).rejects.toThrow('denied')
    expect(media.status().microphoneCaptured).toBe(true)

    microphone.end()
    await expect(media.restoreInterrupted()).rejects.toThrow('denied')
    expect(media.status().microphoneCaptured).toBe(false)
  })

  it('turns off a camera unplugged in view, but restores one ended in the background', async () => {
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    const cameras = [new SystemTrack('video'), new SystemTrack('video'), new SystemTrack('video')] as const
    const getUserMedia = vi.fn()
    for (const camera of cameras) getUserMedia.mockResolvedValueOnce(systemStream(camera))
    const media = new BrowserRoomLocalMedia({ getUserMedia } as unknown as MediaDevices)

    await media.setCameraEnabled(true)
    cameras[0].end()
    expect(media.status().camera).toBe(false)

    await media.setCameraEnabled(true)
    visibility.mockReturnValue('hidden')
    cameras[1].end()
    expect(media.status()).toMatchObject({ camera: true, cameraInterrupted: true })
    visibility.mockReturnValue('visible')
    await media.restoreInterrupted()
    expect(media.tracks().video).toBe(cameras[2])
    expect(media.status()).toMatchObject({ camera: true, cameraInterrupted: false })
  })

  it('releases a microphone granted after the user already left', async () => {
    const track = fakeTrack('audio')
    let grant: ((stream: MediaStream) => void) | undefined
    const devices = {
      getUserMedia: vi.fn(() => new Promise<MediaStream>(resolve => { grant = resolve })),
    } as unknown as MediaDevices
    const media = new BrowserRoomLocalMedia(devices)

    const starting = media.startMicrophone()
    media.stop()
    grant?.(fakeStream(track))
    await starting

    expect(track.stop).toHaveBeenCalledOnce()
    expect(media.tracks().audio).toBeNull()
    expect(media.status().microphone).toBe(false)
  })

  it('replaces the preview stream object when the camera turns on', async () => {
    const camera = fakeTrack('video')
    const devices = {
      getUserMedia: vi.fn(async () => fakeStream(camera)),
    } as unknown as MediaDevices
    const media = new BrowserRoomLocalMedia(devices)
    const before = media.preview()

    await media.setCameraEnabled(true)

    expect(media.preview()).not.toBe(before)
    expect(media.status().camera).toBe(true)
    media.stop()
    expect(camera.stop).toHaveBeenCalledOnce()
  })

  it('primes permissions inside the click and releases every primed track at once', async () => {
    const microphone = fakeTrack('audio')
    const camera = fakeTrack('video')
    const getUserMedia = vi.fn(async () => ({
      getTracks: () => [microphone, camera],
      getAudioTracks: () => [microphone],
      getVideoTracks: () => [camera],
    } as unknown as MediaStream))
    const media = new BrowserRoomLocalMedia({ getUserMedia } as unknown as MediaDevices)

    const priming = media.primePermissions({ microphone: true, camera: true })
    // Called synchronously, so the browser still sees the user gesture.
    expect(getUserMedia).toHaveBeenCalledOnce()

    expect(await priming).toEqual({ microphone: true, camera: true })
    expect(microphone.stop).toHaveBeenCalledOnce()
    expect(camera.stop).toHaveBeenCalledOnce()
    expect(media.tracks()).toEqual({ audio: null, video: null })
    expect(media.status()).toMatchObject({ microphone: false, microphoneCaptured: false })
  })

  it('falls back to the microphone alone when the camera cannot be primed', async () => {
    const microphone = fakeTrack('audio')
    const getUserMedia = vi.fn(async (constraints: MediaStreamConstraints) => {
      if (constraints.video) throw new DOMException('busy', 'NotReadableError')
      return fakeStream(microphone)
    })
    const media = new BrowserRoomLocalMedia({ getUserMedia } as unknown as MediaDevices)

    expect(await media.primePermissions({ microphone: true, camera: true })).toEqual({ microphone: true, camera: false })
    expect(getUserMedia).toHaveBeenCalledTimes(2)
    expect(microphone.stop).toHaveBeenCalledOnce()
  })

  it('never rejects when permission is denied and asks nothing for an empty request', async () => {
    const getUserMedia = vi.fn(async () => { throw new DOMException('denied', 'NotAllowedError') })
    const media = new BrowserRoomLocalMedia({ getUserMedia } as unknown as MediaDevices)

    expect(await media.primePermissions({ microphone: true, camera: false })).toEqual({ microphone: false, camera: false })
    expect(await media.primePermissions({ microphone: false, camera: false })).toEqual({ microphone: false, camera: false })
    expect(getUserMedia).toHaveBeenCalledOnce()
  })

  it('reports a captured but muted microphone as available', async () => {
    const microphone = fakeTrack('audio')
    const media = new BrowserRoomLocalMedia({ getUserMedia: vi.fn(async () => fakeStream(microphone)) } as unknown as MediaDevices)

    await media.startMicrophone()
    media.setMicrophoneEnabled(false)

    expect(media.status()).toMatchObject({ microphone: false, microphoneCaptured: true })
  })
})
