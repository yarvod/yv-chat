import type {
  CallRoomSessionCallbacks,
  CallRoomSessionConnection,
  CallRoomSessionGateway,
} from '../../application/ports/call-room-session-gateway'
import { parseCallRoomFrame, UnknownCallRoomFrameError } from './call-room-session-parser'

const UNAUTHORIZED_CLOSE = 4401
const FORBIDDEN_CLOSE = 4403
const INVALID_PAYLOAD_CLOSE = 4400
const LIVENESS_CLOSE = 4000
/** A blackholed connect (mobile network change) otherwise hangs for over a minute. */
const CONNECT_TIMEOUT_MS = 10_000
/** The server pings every 10 s; silence for longer means a half-open socket. */
const LIVENESS_TIMEOUT_MS = 25_000
const LIVENESS_CHECK_MS = 5_000

/** One room socket; separate from the messenger realtime socket. */
export class BrowserCallRoomSessionGateway implements CallRoomSessionGateway {
  constructor(private readonly apiOrigin = '') {}

  connect(
    roomId: string,
    callbacks: CallRoomSessionCallbacks,
    resumeGeneration: number | null,
  ): CallRoomSessionConnection {
    const url = new URL(
      `/api/v1/call-sessions/rooms/${encodeURIComponent(roomId)}`,
      this.apiOrigin || window.location.href,
    )
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
    if (resumeGeneration !== null) url.searchParams.set('resume', String(resumeGeneration))
    const socket = new WebSocket(url)
    // Closed for the caller: by them, by the server or by us giving up on it.
    let finished = false
    let lastMessageAt = Date.now()
    let liveness: ReturnType<typeof setInterval> | null = null
    const connectTimeout = setTimeout(() => fail(), CONNECT_TIMEOUT_MS)
    const finish = (): void => {
      finished = true
      clearTimeout(connectTimeout)
      if (liveness !== null) clearInterval(liveness)
      liveness = null
    }
    /** Give up at once: the closing handshake of a dead socket can take a minute. */
    const fail = (): void => {
      if (finished) return
      finish()
      socket.close(LIVENESS_CLOSE, 'server silent')
      callbacks.onClose({ unauthorized: false, code: LIVENESS_CLOSE })
    }
    const dropIfSilent = (maxSilenceMs: number): void => {
      if (socket.readyState !== WebSocket.CONNECTING && Date.now() - lastMessageAt >= maxSilenceMs) fail()
    }
    socket.addEventListener('open', () => {
      if (finished) return
      clearTimeout(connectTimeout)
      lastMessageAt = Date.now()
      liveness = setInterval(() => dropIfSilent(LIVENESS_TIMEOUT_MS), LIVENESS_CHECK_MS)
      callbacks.onOpen()
    })
    socket.addEventListener('message', event => {
      if (finished) return
      lastMessageAt = Date.now()
      try {
        const frame = parseCallRoomFrame(JSON.parse(String(event.data)) as unknown)
        if (frame.type === 'ping') {
          socket.send(JSON.stringify({ type: 'pong' }))
          return
        }
        callbacks.onFrame(frame)
      } catch (error) {
        if (error instanceof UnknownCallRoomFrameError) return
        socket.close(INVALID_PAYLOAD_CLOSE, 'invalid frame')
      }
    })
    socket.addEventListener('close', event => {
      if (finished) return
      finish()
      callbacks.onClose({
        unauthorized: event.code === UNAUTHORIZED_CLOSE || event.code === FORBIDDEN_CLOSE,
        code: event.code,
      })
    })
    socket.addEventListener('error', () => socket.close())
    const send = (frame: unknown): boolean => {
      if (finished || socket.readyState !== WebSocket.OPEN) return false
      socket.send(JSON.stringify(frame))
      return true
    }
    return {
      sendSignal(signal): boolean {
        return send({
          type: 'signal',
          to: signal.to,
          to_generation: signal.toGeneration,
          kind: signal.kind,
          payload: signal.payload,
        })
      },
      dropIfSilent,
      leave(): void {
        send({ type: 'leave' })
        finish()
      },
      close(): void {
        finish()
        socket.close(1000, 'page closed')
      },
    }
  }
}
