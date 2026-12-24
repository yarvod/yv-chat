import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  decodeDescription,
  encodeDescription,
} from '../app/application/calls/rooms/room-call-signals'
import type { RoomRemoteMedia } from '../app/application/ports/room-call-media'
import type { CallRoomIceServer, CallSignalKind } from '../app/domain/calls/call-room'
import { BrowserRoomPeer } from '../app/infrastructure/webrtc/browser-room-peer'

class FakeStream {
  constructor(readonly tracks: MediaStreamTrack[] = []) {}
  getTracks(): MediaStreamTrack[] { return [...this.tracks] }
}

class FakePeerConnection extends EventTarget {
  static last: FakePeerConnection | null = null
  connectionState: RTCPeerConnectionState = 'new'
  signalingState: RTCSignalingState = 'stable'
  remoteDescription: RTCSessionDescriptionInit | null = null
  readonly offers: RTCOfferOptions[] = []
  readonly remotes: string[] = []
  readonly log: string[] = []
  close = vi.fn()
  setConfiguration = vi.fn((_configuration: RTCConfiguration) => { this.log.push('configure') })

  constructor() {
    super()
    FakePeerConnection.last = this
  }

  remoteTrack(track: MediaStreamTrack): void {
    this.dispatchEvent(Object.assign(new Event('track'), { track }))
  }

  addTransceiver(kind: 'audio' | 'video') {
    return { direction: 'sendrecv', sender: { replaceTrack: async () => undefined }, receiver: { track: { kind } } }
  }

  getTransceivers(): [] { return [] }

  async createOffer(options: RTCOfferOptions): Promise<RTCSessionDescriptionInit> {
    this.offers.push(options)
    this.log.push('offer')
    return { type: 'offer', sdp: `offer-${this.offers.length}` }
  }

  async createAnswer(): Promise<RTCSessionDescriptionInit> {
    this.log.push('answer')
    return { type: 'answer', sdp: 'answer' }
  }

  async setLocalDescription(description: RTCSessionDescriptionInit): Promise<void> {
    this.signalingState = description.type === 'offer' ? 'have-local-offer' : 'stable'
  }

  async setRemoteDescription(description: RTCSessionDescriptionInit): Promise<void> {
    this.log.push(`remote ${description.type}`)
    this.remoteDescription = description
    this.remotes.push(description.sdp ?? '')
    this.signalingState = description.type === 'answer' ? 'stable' : 'have-remote-offer'
  }

  async addIceCandidate(candidate: RTCIceCandidateInit): Promise<void> {
    this.log.push(`candidate ${candidate.candidate}`)
  }

  become(state: RTCPeerConnectionState): void {
    this.connectionState = state
    this.dispatchEvent(new Event('connectionstatechange'))
  }
}

const FRESH: CallRoomIceServer[] = [{ urls: ['turn:fresh.example'], username: 'u', credential: 'c' }]

function linked(initiator: boolean) {
  vi.useFakeTimers()
  vi.stubGlobal('RTCPeerConnection', FakePeerConnection)
  const signals: { kind: CallSignalKind, payload: string }[] = []
  const states: string[] = []
  const peer = new BrowserRoomPeer({
    initiator,
    iceServers: [],
    refreshIceServers: async () => FRESH,
    tracks: { audio: null, video: null },
    events: {
      signal: (kind, payload) => signals.push({ kind, payload }),
      state: state => states.push(state),
      remoteMedia: vi.fn(),
    },
  })
  const connection = FakePeerConnection.last
  if (connection === null) throw new Error('no connection')
  const offerIds = (): (number | null)[] => signals
    .filter(signal => signal.kind === 'offer')
    .map(signal => decodeDescription(signal.payload).offerId)
  return { peer, connection, signals, states, offerIds }
}

function track(kind: 'audio' | 'video'): MediaStreamTrack {
  return { kind } as MediaStreamTrack
}

describe('browser room peer', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('repeats a lost offer and ignores the late answer to an earlier one', async () => {
    const { peer, connection, offerIds } = linked(true)
    await peer.start()
    expect(offerIds()).toEqual([1])

    // Nobody answered: the offer was lost while the other side changed networks.
    await vi.advanceTimersByTimeAsync(10_000)
    expect(offerIds()).toEqual([1, 2])
    expect(connection.offers.at(-1)).toEqual({ iceRestart: true })

    await peer.handleSignal('answer', encodeDescription({ sdp: 'late', offerId: 1 }))
    expect(connection.remotes).toEqual([])
    await peer.handleSignal('answer', encodeDescription({ sdp: 'current', offerId: 2 }))
    expect(connection.remotes).toEqual(['current'])

    connection.become('connected')
    await vi.advanceTimersByTimeAsync(120_000)
    expect(offerIds()).toEqual([1, 2])
  })

  it('restarts a dropped link with fresh relay credentials until it is back', async () => {
    const { peer, connection, states, offerIds } = linked(true)
    await peer.start()
    // A client that does not number its answers is still understood.
    await peer.handleSignal('answer', encodeDescription({ sdp: 'legacy', offerId: null }))
    connection.become('connected')

    // A blip that heals by itself costs nothing.
    connection.become('disconnected')
    await vi.advanceTimersByTimeAsync(1_000)
    connection.become('connected')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(offerIds()).toEqual([1])

    connection.become('disconnected')
    await vi.advanceTimersByTimeAsync(2_000)
    expect(offerIds()).toEqual([1, 2])
    expect(connection.log.slice(-2)).toEqual(['configure', 'offer'])
    expect(connection.setConfiguration).toHaveBeenLastCalledWith({ iceServers: FRESH })

    // A tunnel longer than any retry budget: admit the loss, keep trying.
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(states.at(-1)).toBe('failed')
    expect(offerIds().length).toBeGreaterThan(20)
    await peer.handleSignal('answer', encodeDescription({ sdp: 'back', offerId: offerIds().at(-1) ?? null }))
    connection.become('connected')
    expect(states.at(-1)).toBe('connected')
  })

  it('renegotiates at once when signaling is restored, only from the initiator', async () => {
    const initiator = linked(true)
    await initiator.peer.start()
    await initiator.peer.handleSignal('answer', encodeDescription({ sdp: 'answer', offerId: 1 }))
    initiator.connection.become('connected')
    initiator.peer.recover()
    await vi.advanceTimersByTimeAsync(0)
    expect(initiator.offerIds()).toEqual([1, 2])

    const other = linked(false)
    await other.peer.start()
    other.peer.recover()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(other.signals).toEqual([])
    expect(other.states.at(-1)).toBe('failed')
  })

  it('answers in order, naming the offer, and refreshes relays for a repeated one', async () => {
    const { peer, connection, signals } = linked(false)
    const candidate = (name: string): string => JSON.stringify({
      candidate: name, sdpMid: '0', sdpMLineIndex: 0,
    })
    await peer.start()

    // Delivered back to back, as they arrive from the socket.
    await Promise.all([
      peer.handleSignal('ice', candidate('early')),
      peer.handleSignal('offer', encodeDescription({ sdp: 'one', offerId: 1 })),
      peer.handleSignal('ice', candidate('next')),
      peer.handleSignal('offer', encodeDescription({ sdp: 'two', offerId: 2 })),
    ])

    expect(connection.log).toEqual([
      'remote offer', 'answer', 'candidate early', 'candidate next',
      'configure', 'remote offer', 'answer',
    ])
    expect(signals.map(signal => decodeDescription(signal.payload).offerId)).toEqual([1, 2])
  })

  it('stops every retry when closed', async () => {
    const { peer, connection, offerIds, states } = linked(true)
    await peer.start()
    connection.become('failed')
    peer.close()
    await vi.advanceTimersByTimeAsync(120_000)
    expect(offerIds()).toEqual([1])
    expect(states.at(-1)).toBe('closed')
  })

  it('reports remote audio apart from the (possibly frameless) video track', () => {
    vi.stubGlobal('RTCPeerConnection', FakePeerConnection)
    vi.stubGlobal('MediaStream', FakeStream)
    const reports: RoomRemoteMedia[] = []
    const peer = new BrowserRoomPeer({
      initiator: false,
      iceServers: [],
      refreshIceServers: async () => null,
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
