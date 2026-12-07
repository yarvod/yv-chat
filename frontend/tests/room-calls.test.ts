import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'

import CallRoomStage from '../app/components/calls/rooms/CallRoomStage.vue'
import type { CallRoomSessionState } from '../app/application/calls/rooms/call-room-session-service'
import {
  decodeCandidate,
  decodeDescription,
  encodeCandidate,
  encodeDescription,
  InvalidRoomSignalError,
  MAX_SDP_LENGTH,
} from '../app/application/calls/rooms/room-call-signals'
import { RoomCallService, type RoomCallSession } from '../app/application/calls/rooms/room-call-service'
import { planPeerLinks } from '../app/application/calls/rooms/room-peer-plan'
import type {
  RoomLocalMedia,
  RoomOutgoingTracks,
  RoomPeer,
  RoomPeerOptions,
} from '../app/application/ports/room-call-media'
import type {
  CallParticipant,
  CallRoomOutgoingSignal,
  CallRoomSessionFrame,
} from '../app/domain/calls/call-room'

type SignalFrame = Extract<CallRoomSessionFrame, { type: 'signal' }>

function participant(id: string, generation: number, role: 'host' | 'guest' = 'guest'): CallParticipant {
  return { participantId: id, displayName: id, role, generation, connected: true }
}

function joined(you: CallParticipant, participants: CallParticipant[]): CallRoomSessionState {
  return {
    connection: 'open', you, status: 'joined', participants, waiting: [], maxParticipants: 4, ended: null,
  }
}

class FakeSession implements RoomCallSession {
  state: CallRoomSessionState = {
    connection: 'idle', you: null, status: null, participants: [], waiting: [], maxParticipants: null, ended: null,
  }
  readonly sent: CallRoomOutgoingSignal[] = []
  private stateListener: ((state: CallRoomSessionState) => void) | null = null
  private signalListener: ((signal: SignalFrame) => void) | null = null

  subscribe(listener: (state: CallRoomSessionState) => void): () => void {
    this.stateListener = listener
    listener(this.state)
    return () => { this.stateListener = null }
  }

  onSignal(listener: (signal: SignalFrame) => void): () => void {
    this.signalListener = listener
    return () => { this.signalListener = null }
  }

  sendSignal(signal: CallRoomOutgoingSignal): boolean {
    this.sent.push(signal)
    return true
  }

  push(state: CallRoomSessionState): void {
    this.state = state
    this.stateListener?.(state)
  }

  signal(frame: SignalFrame): void {
    this.signalListener?.(frame)
  }
}

class FakeMedia implements RoomLocalMedia {
  previewStream = { id: 'preview-1' } as unknown as MediaStream
  preview(): MediaStream { return this.previewStream }
  readonly screenShareSupported = true
  microphone = false
  camera = false
  screen = false
  stopped = 0
  failMicrophone = false
  private listener: (() => void) | null = null

  async startMicrophone(): Promise<void> {
    if (this.failMicrophone) throw new Error('denied')
    this.microphone = true
  }

  setMicrophoneEnabled(enabled: boolean): void { this.microphone = enabled }
  async setCameraEnabled(enabled: boolean): Promise<void> { this.camera = enabled; this.listener?.() }
  async startScreenShare(): Promise<void> { this.screen = true; this.listener?.() }
  stopScreenShare(): void { this.screen = false; this.listener?.() }
  tracks(): RoomOutgoingTracks {
    return {
      audio: this.microphone ? ({ kind: 'audio' } as MediaStreamTrack) : null,
      video: this.camera || this.screen ? ({ kind: 'video' } as MediaStreamTrack) : null,
    }
  }
  status(): { microphone: boolean, camera: boolean, screen: boolean } {
    return { microphone: this.microphone, camera: this.camera, screen: this.screen }
  }
  onTracksChanged(listener: () => void): () => void {
    this.listener = listener
    return () => { this.listener = null }
  }
  stop(): void { this.stopped += 1; this.microphone = false; this.camera = false; this.screen = false }
}

class FakePeer implements RoomPeer {
  started = false
  closed = false
  readonly handled: [string, string][] = []
  readonly replaced: RoomOutgoingTracks[] = []
  constructor(readonly options: RoomPeerOptions) {}
  async start(): Promise<void> { this.started = true }
  async handleSignal(kind: string, payload: string): Promise<void> { this.handled.push([kind, payload]) }
  async replaceTracks(tracks: RoomOutgoingTracks): Promise<void> { this.replaced.push(tracks) }
  close(): void { this.closed = true }
}

async function settle(): Promise<void> {
  for (let index = 0; index < 5; index += 1) await Promise.resolve()
  await new Promise(resolve => setTimeout(resolve, 0))
}

function harness(media = new FakeMedia()) {
  const session = new FakeSession()
  const peers: { participant: string, peer: FakePeer }[] = []
  const iceServers = vi.fn(async () => [{ urls: ['stun:stun.example'], username: null, credential: null }])
  const service = new RoomCallService(session, { iceServers }, media, options => {
    const peer = new FakePeer(options)
    peers.push({ participant: '', peer })
    return peer
  })
  service.start('room-1')
  return { session, peers, service, media, iceServers }
}

describe('room peer plan', () => {
  it('opens one link per participant and lets the later joiner offer', () => {
    const plan = planPeerLinks(5, [participant('a', 3), participant('b', 7)], new Map())
    expect(plan.close).toEqual([])
    expect(plan.open.map(item => [item.participant.participantId, item.initiator])).toEqual([
      ['a', true],
      ['b', false],
    ])
  })

  it('rebuilds a link when either side reconnects and closes departed participants', () => {
    const existing = new Map([
      ['a', { remoteGeneration: 3, localGeneration: 5 }],
      ['b', { remoteGeneration: 7, localGeneration: 5 }],
      ['gone', { remoteGeneration: 2, localGeneration: 5 }],
    ])
    const remoteRejoined = planPeerLinks(5, [participant('a', 9), participant('b', 7)], existing)
    expect(remoteRejoined.close.sort()).toEqual(['a', 'gone'])
    expect(remoteRejoined.open.map(item => [item.participant.participantId, item.initiator])).toEqual([['a', false]])

    const localRejoined = planPeerLinks(11, [participant('a', 3), participant('b', 7)], existing)
    expect(localRejoined.close.sort()).toEqual(['a', 'b', 'gone'])
    expect(localRejoined.open.every(item => item.initiator)).toBe(true)
  })
})

describe('room signal payloads', () => {
  it('round-trips bounded descriptions and candidates and rejects malformed ones', () => {
    expect(decodeDescription(encodeDescription('v=0'))).toBe('v=0')
    const candidate = { candidate: 'candidate:1 1 udp 1 1.2.3.4 9 typ host', sdpMid: '0', sdpMLineIndex: 0 }
    expect(decodeCandidate(encodeCandidate(candidate))).toEqual(candidate)
    expect(() => decodeDescription('not json')).toThrow(InvalidRoomSignalError)
    expect(() => decodeDescription(JSON.stringify({ sdp: 'x'.repeat(MAX_SDP_LENGTH + 1) })))
      .toThrow(InvalidRoomSignalError)
    expect(() => decodeCandidate(JSON.stringify({ candidate: 1, sdpMid: null, sdpMLineIndex: null })))
      .toThrow(InvalidRoomSignalError)
  })
})

describe('room call orchestration', () => {
  it('starts media once, fetches ICE and links every joined participant', async () => {
    const { session, peers, iceServers, service } = harness()
    const you = participant('me', 5, 'host')

    session.push(joined(you, [participant('early', 3), participant('late', 8)]))
    await settle()

    expect(iceServers).toHaveBeenCalledWith('room-1')
    expect(peers.map(item => item.peer.options.initiator)).toEqual([true, false])
    expect(peers.every(item => item.peer.started)).toBe(true)
    expect(peers[0]?.peer.options.tracks.audio).not.toBeNull()
    expect(service.state).toMatchObject({ media: 'ready', microphoneEnabled: true })

    peers[0]?.peer.options.events.signal('offer', '{"sdp":"v=0"}')
    expect(session.sent).toEqual([{ to: 'early', toGeneration: 3, kind: 'offer', payload: '{"sdp":"v=0"}' }])
  })

  it('routes incoming signals only to the matching generation', async () => {
    const { session, peers } = harness()
    session.push(joined(participant('me', 5, 'host'), [participant('guest', 3)]))
    await settle()

    session.signal({ type: 'signal', from: 'guest', fromGeneration: 2, kind: 'answer', payload: 'stale' })
    session.signal({ type: 'signal', from: 'guest', fromGeneration: 3, kind: 'answer', payload: 'fresh' })
    await settle()

    expect(peers[0]?.peer.handled).toEqual([['answer', 'fresh']])
  })

  it('replaces tracks on every link and closes everything when the call ends', async () => {
    const { session, peers, service, media } = harness()
    session.push(joined(participant('me', 5, 'host'), [participant('a', 3), participant('b', 4)]))
    await settle()

    await service.toggleCamera()
    expect(peers.every(item => item.peer.replaced.at(-1)?.video !== null)).toBe(true)
    expect(service.state.cameraEnabled).toBe(true)

    session.push(joined(participant('me', 5, 'host'), [participant('b', 4)]))
    await settle()
    expect(peers[0]?.peer.closed).toBe(true)
    expect(peers[1]?.peer.closed).toBe(false)

    session.push({ ...session.state, ended: 'ended' })
    await settle()
    expect(peers[1]?.peer.closed).toBe(true)
    expect(media.stopped).toBe(1)
  })

  it('buffers an offer from a newer remote generation until its link is rebuilt', async () => {
    const { session, peers } = harness()
    session.push(joined(participant('me', 5, 'host'), [participant('guest', 3)]))
    await settle()

    // The guest reconnected (generation 9) and its offer overtakes the new state.
    session.signal({ type: 'signal', from: 'guest', fromGeneration: 9, kind: 'offer', payload: 'new' })
    expect(peers[0]?.peer.handled).toEqual([])
    session.push(joined(participant('me', 5, 'host'), [participant('guest', 9)]))
    await settle()

    expect(peers[0]?.peer.closed).toBe(true)
    expect(peers[1]?.peer.options.initiator).toBe(false)
    expect(peers[1]?.peer.handled).toEqual([['offer', 'new']])
  })

  it('exposes a fresh local preview after camera changes', async () => {
    const media = new FakeMedia()
    const { session, service } = harness(media)
    session.push(joined(participant('me', 5, 'host'), []))
    await settle()
    const before = service.state.localPreview
    media.previewStream = { id: 'preview-2' } as unknown as MediaStream

    await service.toggleCamera()

    expect(before).not.toBeNull()
    expect(service.state.localPreview).not.toBe(before)
  })

  it('keeps receiving when the microphone is denied', async () => {
    const media = new FakeMedia()
    media.failMicrophone = true
    const { session, peers, service } = harness(media)
    session.push(joined(participant('me', 5, 'guest'), [participant('host', 1, 'host')]))
    await settle()

    expect(service.state.mediaError).toBe('microphone_denied')
    expect(peers).toHaveLength(1)
    expect(peers[0]?.peer.options.tracks.audio).toBeNull()
  })
})

/** happy-dom's MediaStream lacks track accessors; real browsers provide them. */
class EmptyStream extends MediaStream {
  override getTracks(): MediaStreamTrack[] { return [] }
  override getVideoTracks(): MediaStreamTrack[] { return [] }
}

describe('room call stage', () => {
  it('renders the local tile and remote tiles and emits controls', async () => {
    const wrapper = mount(CallRoomStage, {
      props: {
        call: {
          media: 'ready',
          mediaError: null,
          microphoneEnabled: true,
          cameraEnabled: false,
          screenSharing: false,
          remotes: [{ participantId: 'b', displayName: 'Bob', role: 'guest', connected: true, stream: null, peerState: 'connecting' }],
        },
        preview: new EmptyStream(),
        localName: 'Alice',
        screenShareSupported: true,
      },
    })
    expect(wrapper.text()).toContain('Alice (вы)')
    expect(wrapper.text()).toContain('Bob')
    expect(wrapper.text()).toContain('соединяем')
    await wrapper.findAll('button').find(button => button.text() === 'Включить камеру')?.trigger('click')
    await wrapper.findAll('button').find(button => button.text() === 'Выйти')?.trigger('click')
    expect(wrapper.emitted('toggle-camera')).toHaveLength(1)
    expect(wrapper.emitted('leave')).toHaveLength(1)
  })
})
