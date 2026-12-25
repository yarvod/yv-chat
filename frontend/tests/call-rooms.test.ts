import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'

import CallRoomSettingsPanel from '../app/components/calls/rooms/CallRoomSettingsPanel.vue'
import CallPage from '../app/pages/call.vue'
import {
  CALL_ROOM_RECONNECT_DELAYS_MS,
  CallRoomSessionService,
} from '../app/application/calls/rooms/call-room-session-service'
import { ApplicationError } from '../app/application/errors'
import type {
  CallRoomSessionCallbacks,
  CallRoomSessionConnection,
  CallRoomSessionGateway,
} from '../app/application/ports/call-room-session-gateway'
import type { NetworkStatus } from '../app/application/ports/network-status'
import type { ScheduledTask, Scheduler } from '../app/application/ports/scheduler'
import type { CallRoom } from '../app/domain/calls/call-room'
import { BrowserLocation } from '../app/infrastructure/browser/browser-location'
import type { ApiClient } from '../app/infrastructure/http/api-client'
import { HttpCallRoomGateway } from '../app/infrastructure/http/call-room-gateway'
import { parseCallRooms, parseCallRoomWithLink } from '../app/infrastructure/http/call-room-parsers'
import {
  parseCallRoomFrame,
  UnknownCallRoomFrameError,
} from '../app/infrastructure/realtime/call-room-session-parser'
import { useCallRoomLinks } from '../app/presentation/composables/useCallRoomLinks'
import {
  createRoomCallController,
  roomCallKey,
  type RoomCallFrontend,
} from '../app/presentation/composables/useRoomCall'

const ROOM: CallRoom = {
  roomId: 'room-1',
  title: 'Daily',
  linkVersion: 1,
  maxParticipants: 2,
  status: 'active',
  createdAt: '2026-12-01T12:00:00Z',
  updatedAt: '2026-12-01T12:00:00Z',
  expiresAt: null,
}

const HOST = {
  participant_id: 'host-p',
  display_name: 'Alice',
  role: 'host',
  generation: 1,
  connected: true,
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  useCallRoomLinks().forget(ROOM.roomId)
})

class FakeScheduler implements Scheduler {
  readonly scheduled: { delayMs: number, callback: () => void, cancelled: boolean }[] = []

  once(delayMs: number, callback: () => void): ScheduledTask {
    const entry = { delayMs, callback, cancelled: false }
    this.scheduled.push(entry)
    return { cancel: () => { entry.cancelled = true } }
  }

  repeat(): ScheduledTask {
    return { cancel: () => undefined }
  }
}

class FakeSessionGateway implements CallRoomSessionGateway {
  readonly connections: {
    roomId: string
    callbacks: CallRoomSessionCallbacks
    resumeGeneration: number | null
    /** Null while still connecting, like a socket that has not opened yet. */
    silentMs: number | null
    closed: boolean
    left: boolean
  }[] = []

  connect(
    roomId: string,
    callbacks: CallRoomSessionCallbacks,
    resumeGeneration: number | null,
  ): CallRoomSessionConnection {
    const entry = { roomId, callbacks, resumeGeneration, silentMs: null as number | null, closed: false, left: false }
    this.connections.push(entry)
    return {
      sendSignal: () => true,
      dropIfSilent: maxSilenceMs => {
        if (entry.silentMs !== null && entry.silentMs >= maxSilenceMs) callbacks.onClose({ unauthorized: false, code: 4000 })
      },
      leave: () => { entry.left = true },
      close: () => { entry.closed = true },
    }
  }

  get last(): CallRoomSessionCallbacks {
    const entry = this.connections.at(-1)
    if (!entry) throw new Error('no connection')
    return entry.callbacks
  }
}

class FakeNetwork implements NetworkStatus {
  listener: ((online: boolean) => void) | null = null
  isOnline(): boolean { return true }
  subscribe(listener: (online: boolean) => void): () => void {
    this.listener = listener
    return () => { this.listener = null }
  }
}

describe('call room transport parsing', () => {
  it('parses room DTOs strictly and never requires secrets in list responses', () => {
    const rooms = parseCallRooms([{
      room_id: 'room-1',
      title: null,
      link_version: 2,
      max_participants: 4,
      status: 'active',
      created_at: '2026-12-01T12:00:00Z',
      updated_at: '2026-12-01T12:00:00Z',
      expires_at: null,
    }])
    expect(rooms[0]?.maxParticipants).toBe(4)
    expect(() => parseCallRooms([{ ...rooms[0], status: 'hacked' }])).toThrow(ApplicationError)
    expect(() => parseCallRoomWithLink({ room: {}, link_secret: 'x' })).toThrow(ApplicationError)
  })

  it('parses known room frames, ignores newer types and rejects malformed ones', () => {
    const frame = parseCallRoomFrame({
      type: 'session_state',
      you: HOST,
      status: 'joined',
      participants: [],
      waiting: [{ participant_id: 'g', guest_id: 'guest-1', display_name: 'Bob', status: 'waiting_approval' }],
      max_participants: 2,
    })
    expect(frame.type).toBe('session_state')
    expect(() => parseCallRoomFrame({ type: 'future_frame' })).toThrow(UnknownCallRoomFrameError)
    expect(() => parseCallRoomFrame({
      type: 'signal', from: 'p', from_generation: 0, kind: 'offer', payload: 'v=0',
    })).toThrow(ApplicationError)
    expect(() => parseCallRoomFrame({ type: 'removed', reason: 'whatever' })).toThrow(ApplicationError)
  })

  it('maps gateway calls to the room API and treats 401 guest access as none', async () => {
    const request = vi.fn(async (path: string) => {
      if (path.endsWith('/guest-access')) throw new ApplicationError(401, 'http', 'unauthorized')
      return null
    })
    const gateway = new HttpCallRoomGateway({ request } as unknown as ApiClient)

    await gateway.revokeGuest('room/1', 'guest-1').catch(() => undefined)
    await gateway.endCall('room-1').catch(() => undefined)
    expect(await gateway.currentGuestAccess()).toBeNull()

    expect(request).toHaveBeenCalledWith('/api/v1/call-rooms/room%2F1/guests/guest-1', { method: 'DELETE' })
    expect(request).toHaveBeenCalledWith('/api/v1/call-rooms/room-1/end', { method: 'POST' })
  })

  it('puts the link secret only in the URL fragment', () => {
    const location = new BrowserLocation(
      { origin: 'https://chat.example' } as Location,
      {} as History,
    )
    const url = new URL(location.callRoomUrl('secret-value'))
    expect(url.pathname).toBe('/call')
    expect(url.search).toBe('')
    expect(url.hash).toBe('#token=secret-value')
  })
})

describe('call room session service', () => {
  it('applies presence frames and reconnects with bounded backoff', () => {
    const gateway = new FakeSessionGateway()
    const scheduler = new FakeScheduler()
    const network = new FakeNetwork()
    const service = new CallRoomSessionService(gateway, scheduler, network)

    service.start('room-1')
    gateway.last.onOpen()
    gateway.last.onFrame({
      type: 'session_state',
      you: { participantId: 'host-p', displayName: 'Alice', role: 'host', generation: 1, connected: true },
      status: 'joined',
      participants: [],
      waiting: [],
      maxParticipants: 2,
    })
    gateway.last.onFrame({
      type: 'participant_joined',
      participant: { participantId: 'g', displayName: 'Bob', role: 'guest', generation: 2, connected: true },
    })
    gateway.last.onFrame({ type: 'participant_reconnecting', participantId: 'g' })
    expect(service.state.participants).toEqual([
      { participantId: 'g', displayName: 'Bob', role: 'guest', generation: 2, connected: false },
    ])
    gateway.last.onFrame({ type: 'participant_left', participantId: 'g', reason: 'connection_lost' })
    expect(service.state.participants).toEqual([])

    gateway.last.onClose({ unauthorized: false, code: 1006 })
    scheduler.scheduled[0]?.callback()
    expect(gateway.connections).toHaveLength(2)
    gateway.last.onClose({ unauthorized: false, code: 1006 })
    expect(service.state.connection).toBe('reconnecting')
    expect(scheduler.scheduled.map(item => item.delayMs)).toEqual([
      CALL_ROOM_RECONNECT_DELAYS_MS[0],
      CALL_ROOM_RECONNECT_DELAYS_MS[1],
    ])

    network.listener?.(true)
    expect(gateway.connections).toHaveLength(3)
    expect(scheduler.scheduled.at(-1)?.cancelled).toBe(true)
  })

  it('ignores callbacks of a superseded socket and never duplicates a connecting attempt', () => {
    const gateway = new FakeSessionGateway()
    const scheduler = new FakeScheduler()
    const network = new FakeNetwork()
    const service = new CallRoomSessionService(gateway, scheduler, network)

    service.start('room-1')
    const first = gateway.connections[0]!.callbacks
    first.onClose({ unauthorized: false, code: 1006 })
    // `online` reconnects at once; a second `online` while connecting is a no-op.
    network.listener?.(true)
    network.listener?.(true)
    expect(gateway.connections).toHaveLength(2)

    // The orphaned first socket must not end or disturb the live session.
    first.onFrame({ type: 'removed', reason: 'replaced' })
    first.onClose({ unauthorized: false, code: 4409 })
    expect(service.state.ended).toBeNull()

    gateway.last.onOpen()
    expect(service.state.connection).toBe('open')
  })

  it('resumes its generation so peer connections outlive a signaling outage', () => {
    const gateway = new FakeSessionGateway()
    const scheduler = new FakeScheduler()
    const service = new CallRoomSessionService(gateway, scheduler)
    const restored = vi.fn()
    service.onRestored(restored)
    const you = { participantId: 'me', displayName: 'Bob', role: 'guest' as const, generation: 7, connected: true }
    const host = { participantId: 'host-p', displayName: 'Alice', role: 'host' as const, generation: 3, connected: true }
    const state = {
      type: 'session_state' as const, you, status: 'joined' as const, participants: [host], waiting: [], maxParticipants: 2,
    }

    service.start('room-1')
    gateway.last.onFrame({ ...state, status: 'waiting_approval', participants: [] })
    gateway.last.onClose({ unauthorized: false, code: 1006 })
    scheduler.scheduled.at(-1)?.callback()
    gateway.last.onFrame(state)
    // Neither the first join nor a waiting guest has peer connections to resume.
    expect(gateway.connections.map(item => item.resumeGeneration)).toEqual([null, null])
    expect(restored).not.toHaveBeenCalled()

    gateway.last.onClose({ unauthorized: false, code: 1006 })
    scheduler.scheduled.at(-1)?.callback()
    expect(gateway.connections.at(-1)?.resumeGeneration).toBe(7)
    gateway.last.onFrame(state)
    expect(restored.mock.calls).toEqual([[null]])

    // The other side came back on the same generation, then after a reload.
    gateway.last.onFrame({ type: 'participant_reconnecting', participantId: 'host-p' })
    gateway.last.onFrame({ type: 'participant_joined', participant: host })
    expect(restored.mock.calls).toEqual([[null], ['host-p']])
    gateway.last.onFrame({ type: 'participant_joined', participant: { ...host, generation: 9 } })
    expect(restored).toHaveBeenCalledTimes(2)

    // Too late: the server seated us afresh, so there is nothing to restore.
    gateway.last.onClose({ unauthorized: false, code: 1006 })
    scheduler.scheduled.at(-1)?.callback()
    gateway.last.onFrame({ ...state, you: { ...you, participantId: 'me-2', generation: 12 } })
    expect(restored).toHaveBeenCalledTimes(2)
  })

  it('replaces a dead socket at once when the page or the network is back', () => {
    const gateway = new FakeSessionGateway()
    const network = new FakeNetwork()
    let shown: (() => void) | null = null
    const service = new CallRoomSessionService(gateway, new FakeScheduler(), network, {
      isVisible: () => true,
      subscribe: listener => {
        shown = listener
        return () => { shown = null }
      },
    })
    service.start('room-1')
    const show = (): void => { (shown as (() => void) | null)?.() }

    // The server was heard moments ago: keep the socket.
    gateway.connections[0]!.silentMs = 3_000
    show()
    expect(gateway.connections).toHaveLength(1)

    gateway.connections[0]!.silentMs = 40_000
    show()
    expect(gateway.connections).toHaveLength(2)

    // A socket opened over the previous network is not worth waiting for.
    gateway.connections[1]!.silentMs = 0
    network.listener?.(true)
    expect(gateway.connections).toHaveLength(3)

    service.stop()
    expect(shown).toBeNull()
    expect(network.listener).toBeNull()
  })

  it('stops for good when removed or unauthorized and forwards signals', () => {
    const gateway = new FakeSessionGateway()
    const scheduler = new FakeScheduler()
    const service = new CallRoomSessionService(gateway, scheduler)
    const signals = vi.fn()
    service.onSignal(signals)

    service.start('room-1')
    gateway.last.onFrame({ type: 'signal', from: 'p', fromGeneration: 3, kind: 'offer', payload: 'v=0' })
    gateway.last.onFrame({ type: 'removed', reason: 'revoked' })
    gateway.last.onClose({ unauthorized: false, code: 4410 })

    expect(signals).toHaveBeenCalledOnce()
    expect(service.state).toMatchObject({ connection: 'closed', ended: 'revoked' })
    expect(scheduler.scheduled).toHaveLength(0)

    service.start('room-2')
    gateway.last.onClose({ unauthorized: true, code: 4401 })
    expect(service.state.ended).toBe('unauthorized')
    expect(scheduler.scheduled).toHaveLength(0)
  })
})

describe('call room UI', () => {
  it('shows a room link only while this tab knows it and rotates it on request', async () => {
    const rotate = vi.fn(async () => ({ room: { ...ROOM, linkVersion: 2 }, linkSecret: 'new-secret' }))
    const admit = vi.fn(async () => ({}))
    const shareLink = vi.fn(async () => undefined)
    vi.stubGlobal('useNuxtApp', () => ({
      $frontend: {
        listCallRoomGuests: {
          execute: vi.fn(async () => [{
            guestId: 'guest-1', displayName: 'Bob', status: 'waiting', linkVersion: 1,
            createdAt: '2026-12-01T12:00:00Z', admittedAt: null, expiresAt: '2026-12-02T00:00:00Z',
          }]),
        },
        rotateCallRoomLink: { execute: rotate },
        admitCallRoomGuest: { execute: admit },
        buildCallRoomLink: { execute: (secret: string) => `https://chat.example/call#token=${secret}` },
        clipboard: { writeText: vi.fn(async () => undefined) },
        shareSheet: { available: () => true, shareLink },
      },
    }))
    const wrapper = mount(CallRoomSettingsPanel, {
      props: { room: ROOM },
      global: { stubs: { NuxtLink: { template: '<a><slot /></a>' } } },
    })
    await flushPromises()

    expect(wrapper.find('input[aria-label="Ссылка на комнату"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('Bob')

    // Without a known link the rotate action offers to issue a fresh one.
    await wrapper.findAll('button').find(button => button.text() === 'Получить новую ссылку')?.trigger('click')
    await flushPromises()
    expect(rotate).toHaveBeenCalledWith('room-1', false)
    expect((wrapper.get('input[aria-label="Ссылка на комнату"]').element as HTMLInputElement).value)
      .toBe('https://chat.example/call#token=new-secret')
    expect(wrapper.findAll('button').some(button => button.text() === 'Перевыпустить ссылку')).toBe(true)

    await wrapper.findAll('button').find(button => button.text() === 'Поделиться')?.trigger('click')
    expect(shareLink).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'https://chat.example/call#token=new-secret' }),
    )

    await wrapper.findAll('button').find(button => button.text() === 'Впустить')?.trigger('click')
    await flushPromises()
    expect(admit).toHaveBeenCalledWith('room-1', 'guest-1')
    wrapper.unmount()
  })

  it('guest page reads the fragment once, asks for a name and never renders the secret', async () => {
    const gateway = new FakeSessionGateway()
    const service = new CallRoomSessionService(gateway, new FakeScheduler())
    const join = vi.fn(async () => ({
      guestId: 'guest-1', roomId: 'room-1', roomTitle: 'Daily', displayName: 'Bob',
      status: 'waiting', expiresAt: '2026-12-02T00:00:00Z',
    }))
    vi.stubGlobal('definePageMeta', vi.fn())
    vi.stubGlobal('useRoute', () => ({ query: {} }))
    vi.stubGlobal('useState', (_key: string, factory: () => unknown) => ref(factory()))
    vi.stubGlobal('useNuxtApp', () => ({
      $frontend: {
        consumeCallRoomLinkFragment: { execute: vi.fn(() => 'link-secret-value') },
        getCallRoomGuestAccess: { execute: vi.fn(async () => null) },
        loadCurrentAccount: { execute: vi.fn(async () => { throw new Error('unauthorized') }) },
        joinCallRoom: { execute: join },
      },
    }))
    const roomCall = createRoomCallController({
      createCallRoomSession: () => service,
      createScreenWakeLock: () => ({ hold: vi.fn() }),
      createRoomCall: () => ({
        screenShareSupported: false,
        subscribe: () => () => undefined,
        primeMedia: vi.fn(async () => undefined),
        start: vi.fn(),
        stop: vi.fn(),
      }),
    } as unknown as RoomCallFrontend)
    const wrapper = mount(CallPage, { global: { provide: { [roomCallKey]: roomCall } } })
    await flushPromises()

    await wrapper.get('input[name="guest-name"]').setValue('Bob')
    await wrapper.get('form').trigger('submit')
    await flushPromises()

    expect(join).toHaveBeenCalledWith('link-secret-value', 'Bob')
    expect(wrapper.html()).not.toContain('link-secret-value')
    expect(gateway.connections.map(item => item.roomId)).toEqual(['room-1'])
    gateway.last.onFrame({
      type: 'session_state',
      you: { participantId: 'g', displayName: 'Bob', role: 'guest', generation: 1, connected: true },
      status: 'waiting_approval',
      participants: [],
      waiting: [],
      maxParticipants: 2,
    })
    await flushPromises()
    expect(wrapper.text()).toContain('Ждём, пока организатор вас впустит.')
    expect(wrapper.text()).toContain('собеседник не проверен')
    wrapper.unmount()
    expect(gateway.connections[0]?.closed).toBe(true)
  })
})
