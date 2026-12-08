import { flushPromises, mount } from '@vue/test-utils'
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
import {
  roomCallReady,
  RoomCallService,
  type RoomCallSession,
  type RoomCallState,
  type RoomJoinPreferences,
} from '../app/application/calls/rooms/room-call-service'
import { planPeerLinks } from '../app/application/calls/rooms/room-peer-plan'
import type {
  RoomCaptureRequest,
  RoomLocalMedia,
  RoomLocalMediaStatus,
  RoomOutgoingTracks,
  RoomPeer,
  RoomPeerOptions,
} from '../app/application/ports/room-call-media'
import { roomMicrophoneControl, roomStageLayout } from '../app/presentation/calls/call-room-view'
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
  captured = false
  microphone = false
  camera = false
  screen = false
  stopped = 0
  failMicrophone = false
  microphoneRequests = 0
  readonly primed: RoomCaptureRequest[] = []
  /** Set to hold startMicrophone, like a permission prompt nobody answered yet. */
  prompt: Promise<void> | null = null
  private listener: (() => void) | null = null

  /** Set to hold primePermissions, like the join click's prompt still being open. */
  primeHold: Promise<void> | null = null

  async primePermissions(request: RoomCaptureRequest): Promise<RoomCaptureRequest> {
    this.primed.push(request)
    if (this.primeHold !== null) await this.primeHold
    return request
  }

  async startMicrophone(): Promise<void> {
    this.microphoneRequests += 1
    if (this.prompt !== null) await this.prompt
    if (this.failMicrophone) throw new Error('denied')
    this.captured = true
    this.microphone = true
    this.listener?.()
  }

  setMicrophoneEnabled(enabled: boolean): void {
    if (this.captured) this.microphone = enabled
  }

  async setCameraEnabled(enabled: boolean): Promise<void> { this.camera = enabled; this.listener?.() }
  async startScreenShare(): Promise<void> { this.screen = true; this.listener?.() }
  stopScreenShare(): void { this.screen = false; this.listener?.() }
  tracks(): RoomOutgoingTracks {
    return {
      audio: this.captured ? ({ kind: 'audio' } as MediaStreamTrack) : null,
      video: this.camera || this.screen ? ({ kind: 'video' } as MediaStreamTrack) : null,
    }
  }
  status(): RoomLocalMediaStatus {
    return { microphone: this.microphone, microphoneCaptured: this.captured, camera: this.camera, screen: this.screen }
  }
  onTracksChanged(listener: () => void): () => void {
    this.listener = listener
    return () => { this.listener = null }
  }
  stop(): void {
    this.stopped += 1
    this.captured = false
    this.microphone = false
    this.camera = false
    this.screen = false
  }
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

function harness(media = new FakeMedia(), preferences?: RoomJoinPreferences) {
  const session = new FakeSession()
  const peers: { participant: string, peer: FakePeer }[] = []
  const iceServers = vi.fn(async () => [{ urls: ['stun:stun.example'], username: null, credential: null }])
  const service = new RoomCallService(session, { iceServers }, media, options => {
    const peer = new FakePeer(options)
    peers.push({ participant: '', peer })
    return peer
  })
  service.start('room-1', preferences)
  return { session, peers, service, media, iceServers }
}

function stream(id: string): MediaStream {
  return { id } as unknown as MediaStream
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

  it('exposes remote audio on its own stream while the remote camera is off', async () => {
    const { session, peers, service } = harness()
    session.push(joined(participant('me', 5, 'guest'), [participant('host', 1, 'host')]))
    await settle()
    const audio = stream('remote-audio')
    const video = stream('remote-video')

    // Camera off: the peer has audio and only a frameless video track, reported as no video.
    peers[0]?.peer.options.events.remoteMedia({ audio, video: null })
    expect(service.state.remotes[0]).toMatchObject({ participantId: 'host', audio, video: null })

    peers[0]?.peer.options.events.remoteMedia({ audio, video })
    expect(service.state.remotes[0]).toMatchObject({ audio, video })
  })

  it('primes the microphone (and the chosen camera) without keeping any capture', async () => {
    const media = new FakeMedia()
    const { service } = harness(media)

    await service.primeMedia({ microphone: false, camera: false })
    await service.primeMedia({ microphone: true, camera: true })

    // Muted-on-join still needs the permission: the mic button must work without a prompt.
    expect(media.primed).toEqual([{ microphone: true, camera: false }, { microphone: true, camera: true }])
    expect(media.microphoneRequests).toBe(0)
    expect(service.state.media).toBe('idle')
  })

  it('captures only after the join click\'s permission probe has finished', async () => {
    const media = new FakeMedia()
    let release: () => void = () => undefined
    media.primeHold = new Promise(resolve => { release = resolve })
    const { session, peers, service } = harness(media)

    void service.primeMedia({ microphone: true, camera: false })
    session.push(joined(participant('me', 1, 'host'), [participant('guest', 2)]))
    await settle()
    // The links do not wait for the probe; the capture does.
    expect(peers).toHaveLength(1)
    expect(media.microphoneRequests).toBe(0)
    expect(service.state.media).toBe('starting')

    release()
    await settle()
    expect(media.microphoneRequests).toBe(1)
    expect(service.state).toMatchObject({ media: 'ready', microphoneAvailable: true })
  })

  it('retries a denied microphone from the mic button and then toggles mute', async () => {
    const media = new FakeMedia()
    media.failMicrophone = true
    const { session, peers, service } = harness(media)
    session.push(joined(participant('me', 5, 'guest'), [participant('host', 1, 'host')]))
    await settle()
    expect(service.state).toMatchObject({ media: 'ready', mediaError: 'microphone_denied', microphoneAvailable: false })
    expect(roomMicrophoneControl(service.state).unavailable).toBe(true)

    media.failMicrophone = false
    await service.toggleMicrophone()

    expect(service.state).toMatchObject({ mediaError: null, microphoneAvailable: true, microphoneEnabled: true })
    expect(peers[0]?.peer.replaced.at(-1)?.audio).not.toBeNull()
    expect(roomMicrophoneControl(service.state)).toMatchObject({ label: 'Микрофон', pressed: true, unavailable: false })

    await service.toggleMicrophone()
    expect(service.state.microphoneEnabled).toBe(false)
    expect(media.microphoneRequests).toBe(2)
  })

  it('keeps a still-denied microphone reported on retry', async () => {
    const media = new FakeMedia()
    media.failMicrophone = true
    const { session, service } = harness(media)
    session.push(joined(participant('me', 5, 'host'), []))
    await settle()
    await service.toggleMicrophone()
    expect(service.state).toMatchObject({ mediaError: 'microphone_denied', microphoneAvailable: false })
  })

  it('does not touch a guest\'s devices until the host is present', async () => {
    const media = new FakeMedia()
    const { session, peers, service, iceServers } = harness(media)
    const me = participant('me', 5, 'guest')

    session.push(joined(me, []))
    session.push(joined(me, [participant('other', 2)]))
    await settle()
    expect(roomCallReady(session.state)).toBe(false)
    expect(service.state.media).toBe('idle')
    expect(media.microphoneRequests).toBe(0)
    expect(iceServers).not.toHaveBeenCalled()
    expect(peers).toHaveLength(0)

    session.push(joined(me, [participant('other', 2), participant('host', 1, 'host')]))
    await settle()
    expect(roomCallReady(session.state)).toBe(true)
    expect(media.microphoneRequests).toBe(1)
    expect(peers).toHaveLength(2)
  })

  it('links participants while the permission prompt is still unanswered', async () => {
    const media = new FakeMedia()
    let answer: (() => void) | undefined
    media.prompt = new Promise(resolve => { answer = resolve })
    const { session, peers, service } = harness(media)
    session.push(joined(participant('me', 5, 'guest'), [participant('host', 1, 'host')]))
    await settle()

    // The participant already hears the others; their own audio follows once granted.
    expect(service.state.media).toBe('starting')
    expect(peers).toHaveLength(1)
    expect(peers[0]?.peer.started).toBe(true)
    expect(peers[0]?.peer.options.tracks.audio).toBeNull()

    answer?.()
    await settle()
    expect(service.state).toMatchObject({ media: 'ready', microphoneEnabled: true, mediaError: null })
    expect(peers[0]?.peer.replaced.at(-1)?.audio).not.toBeNull()
  })

  it('applies the pre-join choice: muted microphone, camera on', async () => {
    const { session, service, media } = harness(new FakeMedia(), { microphone: false, camera: true })
    session.push(joined(participant('me', 5, 'host'), []))
    await settle()

    expect(media.captured).toBe(true)
    expect(service.state).toMatchObject({
      media: 'ready', microphoneAvailable: true, microphoneEnabled: false, cameraEnabled: true,
    })
  })

  it('abandons an initial capture that finishes after leaving', async () => {
    const media = new FakeMedia()
    let answer: (() => void) | undefined
    media.prompt = new Promise(resolve => { answer = resolve })
    const { session, service } = harness(media, { microphone: true, camera: true })
    session.push(joined(participant('me', 5, 'host'), []))
    await settle()

    service.stop()
    answer?.()
    await settle()

    expect(media.stopped).toBe(1)
    expect(media.camera).toBe(false)
    expect(service.state).toMatchObject({ media: 'idle', microphoneAvailable: false, cameraEnabled: false })
  })
})

/** happy-dom's MediaStream lacks track accessors; real browsers provide them. */
class EmptyStream extends MediaStream {
  override getTracks(): MediaStreamTrack[] { return [] }
  override getVideoTracks(): MediaStreamTrack[] { return [] }
}

const remoteAudio = new EmptyStream()

function callState(overrides: Partial<RoomCallState> = {}): RoomCallState {
  return {
    media: 'ready',
    localPreview: new EmptyStream(),
    mediaError: null,
    microphoneEnabled: true,
    microphoneAvailable: true,
    cameraEnabled: false,
    screenSharing: false,
    remotes: [{
      participantId: 'b', displayName: 'Bob', role: 'guest', connected: true,
      audio: remoteAudio, video: null, peerState: 'connecting',
    }],
    ...overrides,
  }
}

function stageSession(waiting: CallRoomSessionState['waiting'] = []): CallRoomSessionState {
  return {
    ...joined(participant('me', 5, 'host'), [participant('b', 3)]),
    you: { participantId: 'me', displayName: 'Alice', role: 'host', generation: 5, connected: true },
    waiting,
  }
}

function mountStage(call: RoomCallState, session = stageSession()) {
  return mount(CallRoomStage, {
    attachTo: document.body,
    props: {
      call,
      session,
      title: 'Daily',
      isHost: true,
      screenShareSupported: true,
      inviteLink: null,
      room: null,
      roomLoad: 'loading',
      pendingGuests: [],
      ending: false,
      notice: null,
    },
  })
}

function button(wrapper: ReturnType<typeof mountStage>, label: string) {
  return wrapper.get(`button[aria-label="${label}"]`)
}

describe('room call stage', () => {
  it('plays remote audio on its own element and keeps every video muted', async () => {
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
    const wrapper = mountStage(callState())
    await flushPromises()

    const audio = wrapper.get<HTMLAudioElement>('audio.room-call__audio').element
    expect(audio.srcObject).toBe(remoteAudio)
    expect(play.mock.contexts).toContain(audio)
    const videos = wrapper.findAll<HTMLVideoElement>('video')
    expect(videos).toHaveLength(2)
    expect(videos.every(video => video.element.muted)).toBe(true)
    expect(wrapper.text()).toContain('Alice (вы)')
    expect(wrapper.text()).toContain('Bob')
    expect(wrapper.text()).toContain('соединяем')
    expect(wrapper.get('.room-call__gallery').attributes('data-layout')).toBe('duo')
    wrapper.unmount()
    expect(audio.srcObject).toBeNull()
    play.mockRestore()
  })

  it('offers "Включить звук" when autoplay blocks remote audio and retries on click', async () => {
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockRejectedValue(new Error('NotAllowedError'))
    const wrapper = mountStage(callState())
    await flushPromises()
    const unblock = wrapper.findAll('button').find(item => item.text() === 'Включить звук')
    expect(unblock).toBeDefined()

    play.mockResolvedValue(undefined)
    await unblock?.trigger('click')
    await flushPromises()
    expect(wrapper.findAll('button').some(item => item.text() === 'Включить звук')).toBe(false)
    wrapper.unmount()
    play.mockRestore()
  })

  it('exposes labelled controls and the mic retry state', async () => {
    const wrapper = mountStage(callState({ microphoneAvailable: false, microphoneEnabled: false, mediaError: 'microphone_denied' }))

    const microphone = button(wrapper, 'Микрофон недоступен. Запросить доступ ещё раз')
    expect(microphone.attributes('aria-pressed')).toBeUndefined()
    expect(wrapper.get('[role="alert"]').text()).toContain('Нет доступа к микрофону')
    await microphone.trigger('click')
    expect(button(wrapper, 'Камера').attributes('aria-pressed')).toBe('false')
    await button(wrapper, 'Камера').trigger('click')
    await button(wrapper, 'Показ экрана').trigger('click')
    await button(wrapper, 'Выйти из звонка').trigger('click')

    expect(wrapper.emitted('toggle-microphone')).toHaveLength(1)
    expect(wrapper.emitted('toggle-camera')).toHaveLength(1)
    expect(wrapper.emitted('toggle-screen')).toHaveLength(1)
    expect(wrapper.emitted('leave')).toHaveLength(1)
    wrapper.unmount()
  })

  it('shows knocks to the host, admits from the toast and opens the panel with Esc to close', async () => {
    const guest = { participantId: 'p-anna', guestId: 'g-anna', displayName: 'Анна', status: 'waiting_approval' as const }
    const wrapper = mountStage(callState(), stageSession([guest]))

    expect(wrapper.text()).toContain('«Анна» хочет войти')
    const people = button(wrapper, 'Участники и настройки. Ждут входа: 1')
    expect(people.attributes('aria-expanded')).toBe('false')
    await wrapper.findAll('button').find(item => item.text() === 'Впустить')?.trigger('click')
    expect(wrapper.emitted('admit')).toEqual([[guest]])

    await people.trigger('click')
    expect(wrapper.find('#room-call-panel').exists()).toBe(true)
    expect(wrapper.text()).not.toContain('«Анна» хочет войти')
    expect(wrapper.text()).toContain('Ждут входа')
    expect(wrapper.text()).toContain('Загружаем настройки комнаты…')

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await flushPromises()
    expect(wrapper.find('#room-call-panel').exists()).toBe(false)
    wrapper.unmount()
  })

  it('invites the host to share the link while alone', async () => {
    const wrapper = mountStage(callState({ remotes: [] }))
    await wrapper.setProps({ inviteLink: 'https://example.test/call' })

    expect(wrapper.get('.room-call__gallery').attributes('data-layout')).toBe('solo')
    expect(wrapper.text()).toContain('Пока вы одни')
    await wrapper.findAll('button').find(item => item.text().includes('Скопировать ссылку'))?.trigger('click')
    expect(wrapper.emitted('copy-link')).toHaveLength(1)
    wrapper.unmount()
  })

  it('picks the gallery layout by tile count', () => {
    expect([1, 2, 3, 4].map(roomStageLayout)).toEqual(['solo', 'duo', 'grid', 'grid'])
  })
})
