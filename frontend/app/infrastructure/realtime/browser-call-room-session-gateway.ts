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
/** The server pings every 10 s; silence for longer means a half-open socket. */
const LIVENESS_TIMEOUT_MS = 25_000
const LIVENESS_CHECK_MS = 5_000

/** One room socket; separate from the messenger realtime socket. */
export class BrowserCallRoomSessionGateway implements CallRoomSessionGateway {
  constructor(private readonly apiOrigin = '') {}

  connect(roomId: string, callbacks: CallRoomSessionCallbacks): CallRoomSessionConnection {
    const url = new URL(
      `/api/v1/call-sessions/rooms/${encodeURIComponent(roomId)}`,
      this.apiOrigin || window.location.href,
    )
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
    const socket = new WebSocket(url)
    let explicitlyClosed = false
    let lastMessageAt = Date.now()
    let liveness: ReturnType<typeof setInterval> | null = null
    const stopLiveness = (): void => {
      if (liveness !== null) clearInterval(liveness)
      liveness = null
    }
    socket.addEventListener('open', () => {
      lastMessageAt = Date.now()
      liveness = setInterval(() => {
        if (Date.now() - lastMessageAt > LIVENESS_TIMEOUT_MS) socket.close(LIVENESS_CLOSE, 'server silent')
      }, LIVENESS_CHECK_MS)
      callbacks.onOpen()
    })
    socket.addEventListener('message', event => {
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
      stopLiveness()
      if (!explicitlyClosed) {
        callbacks.onClose({
          unauthorized: event.code === UNAUTHORIZED_CLOSE || event.code === FORBIDDEN_CLOSE,
          code: event.code,
        })
      }
    })
    socket.addEventListener('error', () => socket.close())
    const send = (frame: unknown): boolean => {
      if (socket.readyState !== WebSocket.OPEN) return false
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
      leave(): void {
        send({ type: 'leave' })
        explicitlyClosed = true
      },
      close(): void {
        explicitlyClosed = true
        stopLiveness()
        socket.close(1000, 'page closed')
      },
    }
  }
}
