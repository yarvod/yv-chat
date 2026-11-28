import { describe, expect, it, vi } from 'vitest'

import { RealtimeSyncService } from '../app/application/messaging/realtime-sync-service'
import type {
  RealtimeCallbacks,
  RealtimeConnection,
  RealtimeGateway,
} from '../app/application/ports/realtime-gateway'
import type { ScheduledTask, Scheduler } from '../app/application/ports/scheduler'
import { ApplicationError } from '../app/application/errors'
import { BrowserRealtimeGateway } from '../app/infrastructure/realtime/browser-realtime-gateway'
import {
  CapacitorRealtimeGateway,
  type NativeRealtimePlugin,
} from '../app/infrastructure/capacitor/capacitor-realtime-gateway'
import { parseRealtimeFrame } from '../app/infrastructure/realtime/realtime-parser'

class FakeScheduledTask implements ScheduledTask {
  cancelled = false

  constructor(
    readonly delay: number,
    readonly callback: () => void,
  ) {}

  cancel(): void {
    this.cancelled = true
  }

  run(): void {
    if (!this.cancelled) this.callback()
  }
}

class FakeScheduler implements Scheduler {
  onceTasks: FakeScheduledTask[] = []
  repeatTasks: FakeScheduledTask[] = []

  once(delayMs: number, callback: () => void): ScheduledTask {
    const task = new FakeScheduledTask(delayMs, callback)
    this.onceTasks.push(task)
    return task
  }

  repeat(intervalMs: number, callback: () => void): ScheduledTask {
    const task = new FakeScheduledTask(intervalMs, callback)
    this.repeatTasks.push(task)
    return task
  }
}

class FakeRealtimeGateway implements RealtimeGateway {
  callbacks: RealtimeCallbacks[] = []
  close = vi.fn()

  connect(callbacks: RealtimeCallbacks): RealtimeConnection {
    this.callbacks.push(callbacks)
    return { close: this.close, setTyping: vi.fn(), sendCall: vi.fn(() => true) }
  }
}

class FakeWebSocket extends EventTarget {
  static OPEN = 1
  static instances: FakeWebSocket[] = []
  readonly url: string
  sent: string[] = []
  close = vi.fn()
  readyState = FakeWebSocket.OPEN

  constructor(url: string | URL) {
    super()
    this.url = String(url)
    FakeWebSocket.instances.push(this)
  }

  send(value: string): void {
    this.sent.push(value)
  }
}

describe('realtime sync', () => {
  it('strictly parses only bounded routing frames', () => {
    expect(parseRealtimeFrame({ type: 'hello' })).toEqual({ type: 'hello' })
    expect(parseRealtimeFrame({
      type: 'call_offer',
      version: 2,
      event_id: 'call-event',
      conversation_id: 'conversation',
      call_id: 'call',
      actor_user_id: 'alice',
      actor_device_id: 'alice-phone',
      sdp: 'v=0',
      candidate: null,
      reason: null,
      identity_signature: 'a'.repeat(128),
    })).toEqual({
      type: 'call_offer',
      version: 2,
      eventId: 'call-event',
      conversationId: 'conversation',
      callId: 'call',
      actorUserId: 'alice',
      actorDeviceId: 'alice-phone',
      sdp: 'v=0',
      candidate: null,
      reason: null,
      identitySignature: 'a'.repeat(128),
    })
    expect(parseRealtimeFrame({
      type: 'new_message',
      event_id: 'event',
      conversation_id: 'conversation',
      message_id: 'message',
      token_hash: 'must-not-escape',
    })).toEqual({
      type: 'new_message',
      eventId: 'event',
      conversationId: 'conversation',
      messageId: 'message',
      actorUserId: null,
      readSequence: null,
      deliverySequence: null,
    })
    expect(parseRealtimeFrame({
      type: 'presence',
      event_id: 'presence-event',
      conversation_id: 'conversation',
      message_id: null,
      actor_user_id: 'bob',
      online: true,
    })).toEqual({
      type: 'presence',
      eventId: 'presence-event',
      conversationId: 'conversation',
      actorUserId: 'bob',
      online: true,
    })
    expect(parseRealtimeFrame({
      type: 'read_receipt',
      event_id: 'read-event',
      conversation_id: 'conversation',
      message_id: null,
      actor_user_id: 'alice',
      read_sequence: 8,
    })).toEqual({
      type: 'read_receipt',
      eventId: 'read-event',
      conversationId: 'conversation',
      messageId: null,
      actorUserId: 'alice',
      readSequence: 8,
      deliverySequence: null,
    })
    expect(parseRealtimeFrame({
      type: 'delivery_receipt',
      event_id: 'delivery-event',
      conversation_id: 'conversation',
      message_id: null,
      actor_user_id: 'bob',
      read_sequence: null,
      delivery_sequence: 9,
    })).toEqual({
      type: 'delivery_receipt',
      eventId: 'delivery-event',
      conversationId: 'conversation',
      messageId: null,
      actorUserId: 'bob',
      readSequence: null,
      deliverySequence: 9,
    })
    expect(parseRealtimeFrame({
      type: 'message_reaction_updated',
      event_id: 'reaction-event',
      conversation_id: 'conversation',
      message_id: 'message',
      actor_user_id: 'bob',
    })).toEqual({
      type: 'message_reaction_updated',
      eventId: 'reaction-event',
      conversationId: 'conversation',
      messageId: 'message',
      actorUserId: 'bob',
      readSequence: null,
      deliverySequence: null,
    })
    expect(() => parseRealtimeFrame({
      type: 'read_receipt',
      event_id: 'event',
      conversation_id: 'conversation',
      message_id: null,
    })).toThrow(ApplicationError)
    expect(() => parseRealtimeFrame({ type: 'typing', user_id: 'arbitrary' }))
      .toThrow(ApplicationError)
    expect(parseRealtimeFrame({
      type: 'typing',
      event_id: 'typing-event',
      conversation_id: 'conversation',
      message_id: null,
      actor_user_id: 'bob',
      active: true,
      expires_at: '2026-08-11T12:00:05+00:00',
    })).toEqual({
      type: 'typing',
      eventId: 'typing-event',
      conversationId: 'conversation',
      actorUserId: 'bob',
      active: true,
      expiresAt: '2026-08-11T12:00:05+00:00',
    })
  })

  it('keeps one connection, catches up on hints and reconnects with backoff', async () => {
    const gateway = new FakeRealtimeGateway()
    const scheduler = new FakeScheduler()
    const catchUp = vi.fn().mockResolvedValue(undefined)
    const unauthorized = vi.fn()
    const onTyping = vi.fn()
    const resetEphemeral = vi.fn()
    const onConnectionState = vi.fn()
    const service = new RealtimeSyncService(gateway, scheduler)

    service.start(catchUp, unauthorized, onTyping, resetEphemeral, onConnectionState)
    service.start(catchUp, unauthorized)
    expect(gateway.callbacks).toHaveLength(1)
    expect(onConnectionState).toHaveBeenLastCalledWith('connecting')
    expect(scheduler.repeatTasks[0]?.delay).toBe(30_000)
    gateway.callbacks[0]?.onFrame({ type: 'hello' })
    gateway.callbacks[0]?.onOpen()
    expect(onConnectionState).toHaveBeenLastCalledWith('connected')
    await vi.waitFor(() => expect(catchUp).toHaveBeenCalledTimes(1))

    gateway.callbacks[0]?.onClose({ unauthorized: false })
    expect(onConnectionState).toHaveBeenLastCalledWith('reconnecting')
    expect(resetEphemeral).toHaveBeenCalledOnce()
    expect(scheduler.onceTasks[0]?.delay).toBe(1_000)
    scheduler.onceTasks[0]?.run()
    await vi.waitFor(() => expect(gateway.callbacks).toHaveLength(2))
    expect(catchUp).toHaveBeenCalledTimes(1)
    gateway.callbacks[1]?.onOpen()
    await vi.waitFor(() => expect(catchUp).toHaveBeenCalledTimes(2))

    gateway.callbacks[1]?.onFrame({
      type: 'typing',
      eventId: 'typing-event',
      conversationId: 'conversation',
      actorUserId: 'bob',
      active: true,
      expiresAt: '2026-08-11T12:00:05+00:00',
    })
    expect(onTyping).toHaveBeenCalledOnce()
    expect(catchUp).toHaveBeenCalledTimes(2)
    gateway.callbacks[1]?.onFrame({
      type: 'presence',
      eventId: 'presence-event',
      conversationId: 'conversation',
      actorUserId: 'bob',
      online: true,
    })
    expect(onTyping).toHaveBeenCalledTimes(2)
    expect(catchUp).toHaveBeenCalledTimes(2)

    gateway.callbacks[1]?.onClose({ unauthorized: true })
    expect(unauthorized).toHaveBeenCalledOnce()
    expect(onConnectionState).toHaveBeenLastCalledWith('stopped')
    expect(scheduler.repeatTasks[0]?.cancelled).toBe(true)
    expect(scheduler.onceTasks).toHaveLength(1)
  })

  it('builds a same-origin credential-free socket URL and answers ping', () => {
    vi.stubGlobal('WebSocket', FakeWebSocket)
    vi.stubGlobal('window', { location: { href: 'https://chat.example/settings' } })
    const callbacks = {
      onFrame: vi.fn(),
      onOpen: vi.fn(),
      onClose: vi.fn(),
    }
    const connection = new BrowserRealtimeGateway().connect(callbacks)
    const socket = FakeWebSocket.instances.at(-1)
    expect(socket?.url).toBe('wss://chat.example/api/v1/realtime')
    expect(socket?.url).not.toContain('?')
    socket?.dispatchEvent(new MessageEvent('message', { data: '{"type":"ping"}' }))
    expect(socket?.sent).toEqual(['{"type":"pong"}'])
    expect(callbacks.onFrame).not.toHaveBeenCalled()
    connection.setTyping('conversation-id', true)
    expect(socket?.sent.at(-1)).toBe('{"type":"typing","conversation_id":"conversation-id","active":true}')
    vi.unstubAllGlobals()
  })

  it('builds native realtime against the explicit API origin without a query credential', () => {
    vi.stubGlobal('WebSocket', FakeWebSocket)
    vi.stubGlobal('window', { location: { href: 'capacitor://app.yvchat.local/chat' } })

    new BrowserRealtimeGateway('https://chat.example').connect({
      onFrame: vi.fn(),
      onOpen: vi.fn(),
      onClose: vi.fn(),
    })

    expect(FakeWebSocket.instances.at(-1)?.url).toBe('wss://chat.example/api/v1/realtime')
    expect(FakeWebSocket.instances.at(-1)?.url).not.toContain('?')
    vi.unstubAllGlobals()
  })

  it('uses the native cookie-aware socket bridge for a cross-origin Capacitor app', async () => {
    const listeners = new Map<string, (event: never) => void>()
    const plugin = {
      connect: vi.fn().mockResolvedValue(undefined),
      send: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
      addListener: vi.fn(async (name: string, listener: (event: never) => void) => {
        listeners.set(name, listener)
        return { remove: vi.fn(async () => listeners.delete(name)) }
      }),
    } as unknown as NativeRealtimePlugin
    const callbacks: RealtimeCallbacks = {
      onFrame: vi.fn(),
      onOpen: vi.fn(),
      onClose: vi.fn(),
    }
    const connection = new CapacitorRealtimeGateway(
      'https://chat.example',
      'https://app.yvchat.local',
      plugin,
    ).connect(callbacks)

    await vi.waitFor(() => expect(plugin.connect).toHaveBeenCalledWith({
      url: 'wss://chat.example/api/v1/realtime',
      origin: 'https://app.yvchat.local',
      connectionId: 1,
    }))
    listeners.get('realtimeOpen')?.({ connectionId: 1 } as never)
    expect(callbacks.onOpen).toHaveBeenCalledOnce()
    listeners.get('realtimeMessage')?.({
      connectionId: 1,
      data: '{"type":"ping"}',
    } as never)
    await vi.waitFor(() => expect(plugin.send).toHaveBeenCalledWith({
      data: '{"type":"pong"}',
      connectionId: 1,
    }))
    connection.setTyping('conversation-id', true)
    await vi.waitFor(() => expect(plugin.send).toHaveBeenLastCalledWith({
      data: '{"type":"typing","conversation_id":"conversation-id","active":true}',
      connectionId: 1,
    }))
    listeners.get('realtimeClose')?.({ connectionId: 1, code: 1006 } as never)
    expect(callbacks.onClose).toHaveBeenCalledWith({ unauthorized: false })
  })

  it('ignores a newer unknown frame type but still closes on a malformed known frame', () => {
    vi.stubGlobal('WebSocket', FakeWebSocket)
    vi.stubGlobal('window', { location: { href: 'https://chat.example/chat' } })
    const callbacks = { onFrame: vi.fn(), onOpen: vi.fn(), onClose: vi.fn() }
    new BrowserRealtimeGateway().connect(callbacks)
    const socket = FakeWebSocket.instances.at(-1)!

    socket.dispatchEvent(new MessageEvent('message', {
      data: JSON.stringify({ type: 'call_quality_hint', event_id: 'future', level: 3 }),
    }))
    expect(socket.close).not.toHaveBeenCalled()
    expect(callbacks.onFrame).not.toHaveBeenCalled()

    socket.dispatchEvent(new MessageEvent('message', {
      data: JSON.stringify({ type: 'call_offer', version: 2 }),
    }))
    expect(socket.close).toHaveBeenCalledWith(4400, 'invalid frame')
    expect(() => parseRealtimeFrame({ type: 'call_quality_hint' })).toThrow(ApplicationError)
    vi.unstubAllGlobals()
  })

  it('notifies connection listeners on every open and runs an explicit catch-up', async () => {
    const gateway = new FakeRealtimeGateway()
    const scheduler = new FakeScheduler()
    const catchUp = vi.fn().mockResolvedValue(undefined)
    const service = new RealtimeSyncService(gateway, scheduler)
    const connected = vi.fn()
    const failing = vi.fn(() => { throw new Error('listener bug') })
    service.onConnected(failing)
    const unsubscribe = service.onConnected(connected)

    service.start(catchUp, vi.fn())
    gateway.callbacks[0]?.onOpen()
    expect(connected).toHaveBeenCalledOnce()
    await vi.waitFor(() => expect(catchUp).toHaveBeenCalledTimes(1))

    gateway.callbacks[0]?.onClose({ unauthorized: false })
    scheduler.onceTasks[0]?.run()
    gateway.callbacks[1]?.onOpen()
    expect(connected).toHaveBeenCalledTimes(2)
    await vi.waitFor(() => expect(catchUp).toHaveBeenCalledTimes(2))
    await new Promise(resolve => setTimeout(resolve, 0))

    await service.catchUpNow()
    await vi.waitFor(() => expect(catchUp).toHaveBeenCalledTimes(3))

    unsubscribe()
    gateway.callbacks[1]?.onClose({ unauthorized: false })
    scheduler.onceTasks[1]?.run()
    gateway.callbacks[2]?.onOpen()
    expect(connected).toHaveBeenCalledTimes(2)
    await vi.waitFor(() => expect(catchUp).toHaveBeenCalledTimes(4))
    await new Promise(resolve => setTimeout(resolve, 0))

    // A stopped service performs no catch-up.
    service.stop()
    await service.catchUpNow()
    expect(catchUp).toHaveBeenCalledTimes(4)
  })
})
