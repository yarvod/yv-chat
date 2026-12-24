import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { BrowserCallRoomSessionGateway } from '../app/infrastructure/realtime/browser-call-room-session-gateway'

class FakeSocket extends EventTarget {
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static instances: FakeSocket[] = []
  readyState = 0
  readonly sent: string[] = []
  close = vi.fn()

  constructor(readonly url: URL) {
    super()
    FakeSocket.instances.push(this)
  }

  send(data: string): void { this.sent.push(data) }

  open(): void {
    this.readyState = 1
    this.dispatchEvent(new Event('open'))
  }

  receive(frame: unknown): void {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(frame) }))
  }

  closed(code: number): void {
    this.dispatchEvent(Object.assign(new Event('close'), { code }))
  }
}

function connect(resume: number | null = null) {
  const callbacks = { onOpen: vi.fn(), onFrame: vi.fn(), onClose: vi.fn() }
  const connection = new BrowserCallRoomSessionGateway('https://chat.example')
    .connect('room-1', callbacks, resume)
  const socket = FakeSocket.instances.at(-1)
  if (socket === undefined) throw new Error('no socket')
  return { callbacks, connection, socket }
}

describe('call room session gateway', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    FakeSocket.instances = []
    vi.stubGlobal('WebSocket', FakeSocket)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('names the generation to resume only when there is one', () => {
    expect(String(connect().socket.url)).toBe('wss://chat.example/api/v1/call-sessions/rooms/room-1')
    expect(String(connect(7).socket.url))
      .toBe('wss://chat.example/api/v1/call-sessions/rooms/room-1?resume=7')
  })

  it('reports a silent server at once, without waiting for the closing handshake', () => {
    const { callbacks, connection, socket } = connect()
    socket.open()
    for (let second = 0; second < 60; second += 10) {
      vi.advanceTimersByTime(10_000)
      socket.receive({ type: 'ping' })
    }
    expect(callbacks.onClose).not.toHaveBeenCalled()
    expect(socket.sent).toHaveLength(6)

    vi.advanceTimersByTime(30_000)
    expect(callbacks.onClose).toHaveBeenCalledOnce()
    expect(callbacks.onClose).toHaveBeenCalledWith({ unauthorized: false, code: 4000 })

    // The dead socket may still wake up later; it no longer belongs to anyone.
    socket.receive({ type: 'participant_reconnecting', participant_id: 'x' })
    socket.closed(1006)
    expect(callbacks.onFrame).not.toHaveBeenCalled()
    expect(callbacks.onClose).toHaveBeenCalledOnce()
    expect(connection.sendSignal({ to: 'x', toGeneration: 1, kind: 'ice', payload: '{}' })).toBe(false)
  })

  it('checks silence on demand but leaves a connecting socket to its own timeout', () => {
    const { callbacks, connection, socket } = connect()
    connection.dropIfSilent(0)
    expect(callbacks.onClose).not.toHaveBeenCalled()

    socket.open()
    vi.advanceTimersByTime(11_000)
    connection.dropIfSilent(12_000)
    expect(callbacks.onClose).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1_000)
    connection.dropIfSilent(12_000)
    expect(callbacks.onClose).toHaveBeenCalledOnce()

    const blackholed = connect()
    vi.advanceTimersByTime(10_000)
    expect(blackholed.callbacks.onClose).toHaveBeenCalledOnce()
    expect(blackholed.socket.close).toHaveBeenCalledOnce()
  })

  it('tells a refused access from a lost connection and stays quiet after our own close', () => {
    const refused = connect()
    refused.socket.closed(4403)
    expect(refused.callbacks.onClose).toHaveBeenCalledWith({ unauthorized: true, code: 4403 })

    const left = connect()
    left.socket.open()
    left.connection.leave()
    expect(left.socket.sent).toEqual([JSON.stringify({ type: 'leave' })])
    left.socket.closed(1000)
    expect(left.callbacks.onClose).not.toHaveBeenCalled()
  })
})
