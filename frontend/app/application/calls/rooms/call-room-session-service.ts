import type {
  CallParticipant,
  CallParticipantStatus,
  CallRemovalReason,
  CallRoomOutgoingSignal,
  CallRoomSessionFrame,
  CallWaitingGuest,
} from '../../../domain/calls/call-room'
import type {
  CallRoomSessionClose,
  CallRoomSessionConnection,
  CallRoomSessionGateway,
} from '../../ports/call-room-session-gateway'
import type { NetworkStatus } from '../../ports/network-status'
import type { ScheduledTask, Scheduler } from '../../ports/scheduler'

export const CALL_ROOM_RECONNECT_DELAYS_MS = [500, 1_000, 2_000, 4_000, 5_000] as const

export type CallRoomConnectionState = 'idle' | 'connecting' | 'open' | 'reconnecting' | 'closed'
export type CallRoomSessionEnd = CallRemovalReason | 'unauthorized' | 'left'

export interface CallRoomSessionState {
  connection: CallRoomConnectionState
  you: CallParticipant | null
  status: CallParticipantStatus | null
  participants: CallParticipant[]
  waiting: CallWaitingGuest[]
  maxParticipants: number | null
  ended: CallRoomSessionEnd | null
}

type SignalFrame = Extract<CallRoomSessionFrame, { type: 'signal' }>
type IncomingFrame = Exclude<CallRoomSessionFrame, { type: 'ping' }>

const INITIAL_STATE: CallRoomSessionState = {
  connection: 'idle',
  you: null,
  status: null,
  participants: [],
  waiting: [],
  maxParticipants: null,
  ended: null,
}

/**
 * Owns one room socket: live presence, approval status and reconnects.
 * Media and peer connections build on top of it in a later slice.
 */
export class CallRoomSessionService {
  private connection: CallRoomSessionConnection | null = null
  private roomId: string | null = null
  private attempt = 0
  private reconnectTask: ScheduledTask | null = null
  private unsubscribeNetwork: (() => void) | null = null
  private readonly listeners = new Set<(state: CallRoomSessionState) => void>()
  private readonly signalListeners = new Set<(signal: SignalFrame) => void>()
  private current: CallRoomSessionState = INITIAL_STATE

  constructor(
    private readonly gateway: CallRoomSessionGateway,
    private readonly scheduler: Scheduler,
    private readonly network: NetworkStatus | null = null,
  ) {}

  get state(): CallRoomSessionState {
    return this.current
  }

  subscribe(listener: (state: CallRoomSessionState) => void): () => void {
    this.listeners.add(listener)
    listener(this.current)
    return () => this.listeners.delete(listener)
  }

  onSignal(listener: (signal: SignalFrame) => void): () => void {
    this.signalListeners.add(listener)
    return () => this.signalListeners.delete(listener)
  }

  start(roomId: string): void {
    this.stop()
    this.roomId = roomId
    this.attempt = 0
    this.update({ ...INITIAL_STATE, connection: 'connecting' })
    this.unsubscribeNetwork = this.network?.subscribe(online => {
      if (online && this.current.connection === 'reconnecting') this.reconnectNow()
    }) ?? null
    this.open()
  }

  sendSignal(signal: CallRoomOutgoingSignal): boolean {
    return this.connection?.sendSignal(signal) ?? false
  }

  /** Leave the call explicitly; the server frees the seat without grace. */
  leave(): void {
    this.connection?.leave()
    this.finish('left')
  }

  stop(): void {
    this.reconnectTask?.cancel()
    this.reconnectTask = null
    this.unsubscribeNetwork?.()
    this.unsubscribeNetwork = null
    this.connection?.close()
    this.connection = null
    this.roomId = null
    if (this.current.connection !== 'idle') this.update({ ...this.current, connection: 'closed' })
  }

  private open(): void {
    const roomId = this.roomId
    if (roomId === null) return
    // Callbacks of a superseded socket are ignored, so an orphan can neither end
    // the session (e.g. as `replaced`) nor drop the live connection.
    let connection: CallRoomSessionConnection | null = null
    const current = (): boolean => connection !== null && this.connection === connection
    connection = this.gateway.connect(roomId, {
      onOpen: () => {
        if (!current()) return
        this.attempt = 0
        this.update({ ...this.current, connection: 'open' })
      },
      onFrame: frame => {
        if (current()) this.apply(frame)
      },
      onClose: close => {
        if (current()) this.closed(close)
      },
    })
    this.connection = connection
  }

  private apply(frame: IncomingFrame): void {
    const state = this.current
    switch (frame.type) {
      case 'session_state':
        // A state frame proves the socket is open even if `open` raced it.
        this.update({
          ...state,
          connection: 'open',
          you: frame.you,
          status: frame.status,
          participants: frame.participants,
          waiting: frame.waiting,
          maxParticipants: frame.maxParticipants,
        })
        return
      case 'participant_joined':
        this.update({
          ...state,
          participants: [
            ...state.participants.filter(
              item => item.participantId !== frame.participant.participantId,
            ),
            frame.participant,
          ],
        })
        return
      case 'participant_reconnecting':
        this.update({
          ...state,
          participants: state.participants.map(item => (
            item.participantId === frame.participantId ? { ...item, connected: false } : item
          )),
        })
        return
      case 'participant_left':
        this.update({
          ...state,
          participants: state.participants.filter(
            item => item.participantId !== frame.participantId,
          ),
        })
        return
      case 'waiting_changed':
        this.update({ ...state, waiting: frame.waiting })
        return
      case 'signal':
        for (const listener of this.signalListeners) listener(frame)
        return
      case 'removed':
        this.finish(frame.reason)
    }
  }

  private closed(close: CallRoomSessionClose): void {
    this.connection = null
    if (this.current.ended !== null) return
    if (close.unauthorized) {
      this.finish('unauthorized')
      return
    }
    this.update({ ...this.current, connection: 'reconnecting' })
    const index = Math.min(this.attempt, CALL_ROOM_RECONNECT_DELAYS_MS.length - 1)
    this.attempt += 1
    this.reconnectTask?.cancel()
    this.reconnectTask = this.scheduler.once(CALL_ROOM_RECONNECT_DELAYS_MS[index] ?? 5_000, () => {
      this.reconnectTask = null
      this.open()
    })
  }

  private reconnectNow(): void {
    // An attempt that is still connecting is left alone instead of duplicated.
    if (this.connection !== null) return
    this.reconnectTask?.cancel()
    this.reconnectTask = null
    this.open()
  }

  private finish(ended: CallRoomSessionEnd): void {
    this.reconnectTask?.cancel()
    this.reconnectTask = null
    this.unsubscribeNetwork?.()
    this.unsubscribeNetwork = null
    const connection = this.connection
    this.connection = null
    connection?.close()
    this.update({ ...this.current, connection: 'closed', ended })
  }

  private update(state: CallRoomSessionState): void {
    this.current = state
    for (const listener of this.listeners) listener(state)
  }
}
