import { afterEach, describe, expect, it, vi } from 'vitest'

import type { RoomRemoteMedia } from '../app/application/ports/room-call-media'
import { BrowserRoomPeer } from '../app/infrastructure/webrtc/browser-room-peer'

class FakeStream {
  constructor(readonly tracks: MediaStreamTrack[] = []) {}
  getTracks(): MediaStreamTrack[] { return [...this.tracks] }
}

class FakePeerConnection extends EventTarget {
  static last: FakePeerConnection | null = null
  connectionState: RTCPeerConnectionState = 'new'
  close = vi.fn()

  constructor() {
    super()
    FakePeerConnection.last = this
  }

  remoteTrack(track: MediaStreamTrack): void {
    this.dispatchEvent(Object.assign(new Event('track'), { track }))
  }
}

function track(kind: 'audio' | 'video'): MediaStreamTrack {
  return { kind } as MediaStreamTrack
}

describe('browser room peer', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('reports remote audio apart from the (possibly frameless) video track', () => {
    vi.stubGlobal('RTCPeerConnection', FakePeerConnection)
    vi.stubGlobal('MediaStream', FakeStream)
    const reports: RoomRemoteMedia[] = []
    const peer = new BrowserRoomPeer({
      initiator: false,
      iceServers: [],
      tracks: { audio: null, video: null },
      events: { signal: vi.fn(), state: vi.fn(), remoteMedia: media => reports.push(media) },
    })
    const connection = FakePeerConnection.last
    const audio = track('audio')
    const video = track('video')

    connection?.remoteTrack(audio)
    connection?.remoteTrack(video)
    connection?.remoteTrack(video)

    expect(reports).toHaveLength(2)
    const [first, second] = reports as [RoomRemoteMedia, RoomRemoteMedia]
    expect((first.audio as unknown as FakeStream).tracks).toEqual([audio])
    expect(first.video).toBeNull()
    // The audio stream never carries video, so its element never waits for frames.
    expect((second.audio as unknown as FakeStream).tracks).toEqual([audio])
    expect((second.video as unknown as FakeStream).tracks).toEqual([video])

    peer.close()
    connection?.remoteTrack(track('audio'))
    expect(reports).toHaveLength(2)
  })
})
