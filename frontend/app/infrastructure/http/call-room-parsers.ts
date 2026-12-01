import { ApplicationError } from '../../application/errors'
import type {
  CallRoom,
  CallRoomGuest,
  CallRoomGuestAccess,
  CallRoomGuestStatus,
  CallRoomIceServer,
  CallRoomStatus,
  CallRoomWithLink,
} from '../../domain/calls/call-room'
import {
  arrayField,
  booleanField,
  integerField,
  nullableStringField,
  record,
  stringField,
} from './runtime-parsers'

function invalid(name: string): ApplicationError {
  return new ApplicationError(200, 'invalid-response', `invalid ${name}`)
}

function oneOf<T extends string>(value: string, allowed: readonly T[], name: string): T {
  if (!(allowed as readonly string[]).includes(value)) throw invalid(name)
  return value as T
}

const ROOM_STATUSES: readonly CallRoomStatus[] = ['active', 'expired']
const GUEST_STATUSES: readonly CallRoomGuestStatus[] = ['waiting', 'admitted']

export function parseCallRoom(value: unknown): CallRoom {
  const item = record(value)
  return {
    roomId: stringField(item, 'room_id'),
    title: nullableStringField(item, 'title'),
    linkVersion: integerField(item, 'link_version'),
    maxParticipants: integerField(item, 'max_participants'),
    status: oneOf(stringField(item, 'status'), ROOM_STATUSES, 'status'),
    createdAt: stringField(item, 'created_at'),
    updatedAt: stringField(item, 'updated_at'),
    expiresAt: nullableStringField(item, 'expires_at'),
  }
}

export function parseCallRooms(value: unknown): CallRoom[] {
  if (!Array.isArray(value)) throw invalid('call rooms')
  return value.map(parseCallRoom)
}

export function parseCallRoomWithLink(value: unknown): CallRoomWithLink {
  const item = record(value)
  return { room: parseCallRoom(item.room), linkSecret: stringField(item, 'link_secret') }
}

export function parseCallRoomGuest(value: unknown): CallRoomGuest {
  const item = record(value)
  return {
    guestId: stringField(item, 'guest_id'),
    displayName: stringField(item, 'display_name'),
    status: oneOf(stringField(item, 'status'), GUEST_STATUSES, 'status'),
    linkVersion: integerField(item, 'link_version'),
    createdAt: stringField(item, 'created_at'),
    admittedAt: nullableStringField(item, 'admitted_at'),
    expiresAt: stringField(item, 'expires_at'),
  }
}

export function parseCallRoomGuests(value: unknown): CallRoomGuest[] {
  if (!Array.isArray(value)) throw invalid('call room guests')
  return value.map(parseCallRoomGuest)
}

export function parseCallRoomGuestAccess(value: unknown): CallRoomGuestAccess {
  const item = record(value)
  return {
    guestId: stringField(item, 'guest_id'),
    roomId: stringField(item, 'room_id'),
    roomTitle: nullableStringField(item, 'room_title'),
    displayName: stringField(item, 'display_name'),
    status: oneOf(stringField(item, 'status'), GUEST_STATUSES, 'status'),
    expiresAt: stringField(item, 'expires_at'),
  }
}

function parseIceServer(value: unknown): CallRoomIceServer {
  const item = record(value)
  const urls = arrayField(item, 'urls')
  if (urls.length === 0 || !urls.every(url => typeof url === 'string' && /^(stun|turns?):/.test(url))) {
    throw invalid('ice urls')
  }
  return {
    urls: urls as string[],
    username: item.username === undefined ? null : nullableStringField(item, 'username'),
    credential: item.credential === undefined ? null : nullableStringField(item, 'credential'),
  }
}

/** Disabled calls yield no servers; the room UI then reports calls as unavailable. */
export function parseCallRoomIceServers(value: unknown): CallRoomIceServer[] {
  const item = record(value)
  if (!booleanField(item, 'enabled')) return []
  return arrayField(item, 'ice_servers').map(parseIceServer)
}
