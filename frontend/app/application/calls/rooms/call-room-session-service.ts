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
import type { PageVisibility } from '../../ports/page-visibility'
import type { ScheduledTask, Scheduler } from '../../ports/scheduler'

export const CALL_ROOM_RECONNECT_DELAYS_MS = [500, 1_000, 2_000, 4_000, 5_000] as const
/** The server pings every 10 s; a page back from the background trusts nothing older. */
const RESUME_MAX_SILENCE_MS = 12_000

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

export const INITIAL_CALL_ROOM_SESSION_STATE: CallRoomSessionState = {
  connection: 'idle',
  you: null,
  status: null,
  participants: [],
  waiting: [],
  maxParticipants: null,
  ended: null,
}

/**
 * Owns one room socket: live presence, approval status and reconnects. A reconnect
 * resumes the current generation, so peer connections survive a signaling outage.
 */
export class CallRoomSessionService {
  private connection: CallRoomSessionConnection | null = null
  private roomId: string | null = null
  private attempt = 0
  private reconnectTask: ScheduledTask | null = null
  private unsubscribeNetwork: (() => void) | null = null
  private unsubscribeVisibility: (() => void) | null = null
  private readonly restoredListeners = new Set<(participantId: string | null) => void>()
  private readonly listeners = new Set<(state: CallRoomSessionState) => void>()
  private readonly signalListeners = new Set<(signal: SignalFrame) => void>()
  private current: CallRoomSessionState = INITIAL_CALL_ROOM_SESSION_STATE

  constructor(
    private readonly gateway: CallRoomSessionGateway,
    private readonly scheduler: Scheduler,
    private readonly network: NetworkStatus | null = null,
    private readonly visibility: PageVisibility | null = null,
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

  /**
   * Signaling came back without a new generation: ours (null) or one participant's.
   * Signals sent meanwhile are lost, so the kept peer connections must renegotiate.
   */
  onRestored(listener: (participantId: string | null) => void): () => void {
    this.restoredListeners.add(listener)
    return () => this.restoredListeners.delete(listener)
  }

  start(roomId: string): void {
    this.stop()
    this.roomId = roomId
    this.attempt = 0
    this.update({ ...INITIAL_CALL_ROOM_SESSION_STATE, connection: 'connecting' })
    this.unsubscribeNetwork = this.network?.subscribe(online => {
      if (online) this.reviveConnection(0)
    }) ?? null
    this.unsubscribeVisibility = this.visibility?.subscribe(
      () => this.reviveConnection(RESUME_MAX_SILENCE_MS),
    ) ?? null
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
    this.unsubscribe()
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
        if (current()) this.update({ ...this.current, connection: 'open' })
      },
      onFrame: frame => {
        if (current()) this.apply(frame)
      },
      onClose: close => {
        if (current()) this.closed(close)
      },
    }, this.current.status === 'joined' ? this.current.you?.generation ?? null : null)
    this.connection = connection
  }

  private apply(frame: IncomingFrame): void {
    const state = this.current
    switch (frame.type) {
      case 'session_state': {
        // Only a state frame proves the room works: an accepted socket may still be
        // closed at once, and that must keep backing off.
        this.attempt = 0
        const resumed = state.status === 'joined'
          && frame.status === 'joined'
          && state.you?.participantId === frame.you.participantId
          && state.you.generation === frame.you.generation
        this.update({
          ...state,
          connection: 'open',
          you: frame.you,
          status: frame.status,
          participants: frame.participants,
          waiting: frame.waiting,
          maxParticipants: frame.maxParticipants,
        })
        if (resumed) this.restored(null)
        return
      }
      case 'participant_joined': {
        const resumed = state.participants.some(
          item => item.participantId === frame.participant.participantId
            && item.generation === frame.participant.generation,
        )
        this.update({
          ...state,
          participants: [
            ...state.participants.filter(
              item => item.participantId !== frame.participant.participantId,
            ),
            frame.participant,
          ],
        })
        if (resumed) this.restored(frame.participant.participantId)
        return
      }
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

  /** The network or the page is back: do not wait for a timer to notice a dead socket. */
  private reviveConnection(maxSilenceMs: number): void {
    if (this.current.ended !== null) return
    // Reports a close when the socket is dead; an attempt still connecting is kept.
    this.connection?.dropIfSilent(maxSilenceMs)
    if (this.connection !== null) return
    this.reconnectTask?.cancel()
    this.reconnectTask = null
    this.open()
  }

  private finish(ended: CallRoomSessionEnd): void {
    this.reconnectTask?.cancel()
    this.reconnectTask = null
    this.unsubscribe()
    const connection = this.connection
    this.connection = null
    connection?.close()
    this.update({ ...this.current, connection: 'closed', ended })
  }

  private unsubscribe(): void {
    this.unsubscribeNetwork?.()
    this.unsubscribeNetwork = null
    this.unsubscribeVisibility?.()
    this.unsubscribeVisibility = null
  }

  private restored(participantId: string | null): void {
    for (const listener of this.restoredListeners) listener(participantId)
  }

  private update(state: CallRoomSessionState): void {
    this.current = state
    for (const listener of this.listeners) listener(state)
  }
}
