/** Link-based call rooms (ADR-0007). Plain data; no secrets except where named. */

export type CallRoomStatus = 'active' | 'expired'
export type CallRoomGuestStatus = 'waiting' | 'admitted'

export const MIN_CALL_ROOM_PARTICIPANTS = 2
export const MAX_CALL_ROOM_PARTICIPANTS = 4

export interface CallRoom {
  roomId: string
  title: string | null
  linkVersion: number
  maxParticipants: number
  status: CallRoomStatus
  createdAt: string
  updatedAt: string
  expiresAt: string | null
}

/** The link secret is returned only on create and rotation. */
export interface CallRoomWithLink {
  room: CallRoom
  linkSecret: string
}

export interface CallRoomSettings {
  title: string | null
  maxParticipants: number
  expiresAt: string | null
}

export interface CallRoomGuest {
  guestId: string
  displayName: string
  status: CallRoomGuestStatus
  linkVersion: number
  createdAt: string
  admittedAt: string | null
  expiresAt: string
}

export interface CallRoomGuestAccess {
  guestId: string
  roomId: string
  roomTitle: string | null
  displayName: string
  status: CallRoomGuestStatus
  expiresAt: string
}

export type CallParticipantRole = 'host' | 'guest'
export type CallParticipantStatus = 'waiting_approval' | 'waiting_seat' | 'joined'
export type CallSignalKind = 'offer' | 'answer' | 'ice'
export type CallLeaveReason = 'left' | 'connection_lost' | 'revoked' | 'host_timeout'
export type CallRemovalReason = 'replaced' | 'revoked' | 'ended' | 'deleted' | 'host_timeout'

export interface CallParticipant {
  participantId: string
  displayName: string
  role: CallParticipantRole
  generation: number
  connected: boolean
}

export interface CallWaitingGuest {
  participantId: string
  guestId: string
  displayName: string
  status: CallParticipantStatus
}

export type CallRoomSessionFrame =
  | {
    type: 'session_state'
    you: CallParticipant
    status: CallParticipantStatus
    participants: CallParticipant[]
    waiting: CallWaitingGuest[]
    maxParticipants: number
  }
  | { type: 'participant_joined', participant: CallParticipant }
  | { type: 'participant_reconnecting', participantId: string }
  | { type: 'participant_left', participantId: string, reason: CallLeaveReason }
  | { type: 'waiting_changed', waiting: CallWaitingGuest[] }
  | {
    type: 'signal'
    from: string
    fromGeneration: number
    kind: CallSignalKind
    payload: string
  }
  | { type: 'removed', reason: CallRemovalReason }
  | { type: 'ping' }

export interface CallRoomOutgoingSignal {
  to: string
  toGeneration: number
  kind: CallSignalKind
  payload: string
}

export interface CallRoomIceServer {
  urls: string[]
  username: string | null
  credential: string | null
}
