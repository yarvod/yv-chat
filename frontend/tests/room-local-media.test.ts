import { describe, expect, it, vi } from 'vitest'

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

describe('room local media', () => {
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
})
