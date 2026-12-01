import { ApplicationError } from '../../application/errors'
import type {
  CallLeaveReason,
  CallParticipant,
  CallParticipantRole,
  CallParticipantStatus,
  CallRemovalReason,
  CallRoomSessionFrame,
  CallSignalKind,
  CallWaitingGuest,
} from '../../domain/calls/call-room'
import {
  arrayField,
  booleanField,
  integerField,
  record,
  stringField,
} from '../http/runtime-parsers'

export class UnknownCallRoomFrameError extends Error {}

const ROLES: readonly CallParticipantRole[] = ['host', 'guest']
const STATUSES: readonly CallParticipantStatus[] = ['waiting_approval', 'waiting_seat', 'joined']
const KINDS: readonly CallSignalKind[] = ['offer', 'answer', 'ice']
const LEAVE_REASONS: readonly CallLeaveReason[] = [
  'left', 'connection_lost', 'revoked', 'host_timeout',
]
const REMOVAL_REASONS: readonly CallRemovalReason[] = [
  'replaced', 'revoked', 'ended', 'deleted', 'host_timeout',
]

function oneOf<T extends string>(value: string, allowed: readonly T[], name: string): T {
  if (!(allowed as readonly string[]).includes(value)) {
    throw new ApplicationError(200, 'invalid-response', `invalid ${name}`)
  }
  return value as T
}

function positive(item: Record<string, unknown>, name: string): number {
  const value = integerField(item, name)
  if (value < 1) throw new ApplicationError(200, 'invalid-response', `invalid ${name}`)
  return value
}

function participant(value: unknown): CallParticipant {
  const item = record(value)
  return {
    participantId: stringField(item, 'participant_id'),
    displayName: stringField(item, 'display_name'),
    role: oneOf(stringField(item, 'role'), ROLES, 'role'),
    generation: positive(item, 'generation'),
    connected: booleanField(item, 'connected'),
  }
}

function waiting(value: unknown): CallWaitingGuest {
  const item = record(value)
  return {
    participantId: stringField(item, 'participant_id'),
    guestId: stringField(item, 'guest_id'),
    displayName: stringField(item, 'display_name'),
    status: oneOf(stringField(item, 'status'), STATUSES, 'status'),
  }
}

/** Strictly parse a known room frame; a newer unknown type is reported separately. */
export function parseCallRoomFrame(value: unknown): CallRoomSessionFrame {
  const item = record(value)
  const type = stringField(item, 'type')
  switch (type) {
    case 'session_state':
      return {
        type,
        you: participant(item.you),
        status: oneOf(stringField(item, 'status'), STATUSES, 'status'),
        participants: arrayField(item, 'participants').map(participant),
        waiting: arrayField(item, 'waiting').map(waiting),
        maxParticipants: positive(item, 'max_participants'),
      }
    case 'participant_joined':
      return { type, participant: participant(item.participant) }
    case 'participant_reconnecting':
      return { type, participantId: stringField(item, 'participant_id') }
    case 'participant_left':
      return {
        type,
        participantId: stringField(item, 'participant_id'),
        reason: oneOf(stringField(item, 'reason'), LEAVE_REASONS, 'reason'),
      }
    case 'waiting_changed':
      return { type, waiting: arrayField(item, 'waiting').map(waiting) }
    case 'signal':
      return {
        type,
        from: stringField(item, 'from'),
        fromGeneration: positive(item, 'from_generation'),
        kind: oneOf(stringField(item, 'kind'), KINDS, 'kind'),
        payload: stringField(item, 'payload'),
      }
    case 'removed':
      return { type, reason: oneOf(stringField(item, 'reason'), REMOVAL_REASONS, 'reason') }
    case 'ping':
      return { type }
    default:
      throw new UnknownCallRoomFrameError(type)
  }
}
