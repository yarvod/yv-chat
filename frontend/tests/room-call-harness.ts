import { vi } from 'vitest'

import {
  INITIAL_CALL_ROOM_SESSION_STATE,
  type CallRoomSessionState,
} from '../app/application/calls/rooms/call-room-session-service'
import {
  IDLE_ROOM_CALL_STATE,
  type RoomCallState,
} from '../app/application/calls/rooms/room-call-service'
import type { CallRoom } from '../app/domain/calls/call-room'
import {
  createRoomCallController,
  type RoomCallEntry,
} from '../app/presentation/composables/useRoomCall'

/** A room call controller on scripted services: no socket, no devices. */
export function roomCallHarness() {
  let session: CallRoomSessionState = INITIAL_CALL_ROOM_SESSION_STATE
  let call: RoomCallState = IDLE_ROOM_CALL_STATE
  let sessionListener: (state: CallRoomSessionState) => void = () => undefined
  let callListener: (state: RoomCallState) => void = () => undefined

  function pushSession(patch: Partial<CallRoomSessionState>): void {
    session = { ...session, ...patch }
    sessionListener(session)
  }
  function pushCall(patch: Partial<RoomCallState>): void {
    call = { ...call, ...patch }
    callListener(call)
  }

  const sessionService = {
    get state() { return session },
    subscribe: (listener: (state: CallRoomSessionState) => void) => {
      sessionListener = listener
      listener(session)
      return () => { sessionListener = () => undefined }
    },
    onSignal: () => () => undefined,
    onRestored: () => () => undefined,
    sendSignal: () => true,
    start: vi.fn((_roomId: string) => pushSession({ ...INITIAL_CALL_ROOM_SESSION_STATE, connection: 'connecting' })),
    leave: vi.fn(() => pushSession({ connection: 'closed', ended: 'left' })),
    stop: vi.fn(),
  }
  const callService = {
    screenShareSupported: true,
    subscribe: (listener: (state: RoomCallState) => void) => {
      callListener = listener
      listener(call)
      return () => { callListener = () => undefined }
    },
    primeMedia: vi.fn(async () => undefined),
    start: vi.fn(),
    stop: vi.fn(() => pushCall(IDLE_ROOM_CALL_STATE)),
    toggleMicrophone: vi.fn(async () => undefined),
    toggleCamera: vi.fn(async () => undefined),
    toggleScreenShare: vi.fn(async () => undefined),
  }
  const wakeLock = { hold: vi.fn() }
  const frontend = {
    createCallRoomSession: vi.fn(() => sessionService),
    createRoomCall: () => callService,
    createScreenWakeLock: () => wakeLock,
    listCallRooms: { execute: vi.fn(async (): Promise<CallRoom[]> => []) },
    admitCallRoomGuest: { execute: vi.fn(async () => undefined) },
    revokeCallRoomGuest: { execute: vi.fn(async () => undefined) },
    endCallRoomCall: { execute: vi.fn(async () => undefined) },
    clipboard: { writeText: vi.fn(async () => undefined) },
  }
  const roomCall = createRoomCallController(frontend)

  /** Enter as the host and be in the call with one guest. */
  function join(entry: Partial<RoomCallEntry> = {}): void {
    roomCall.start({
      roomId: 'room-1',
      title: 'Daily',
      displayName: '',
      host: true,
      room: null,
      preferences: { microphone: true, camera: false },
      ...entry,
    })
    admitted(entry.host ?? true)
  }

  function admitted(host = true): void {
    const alice = { participantId: 'a', displayName: 'Alice', role: 'host' as const, generation: 1, connected: true }
    const bob = { participantId: 'b', displayName: 'Bob', role: 'guest' as const, generation: 2, connected: true }
    pushSession({
      connection: 'open',
      status: 'joined',
      you: host ? alice : bob,
      participants: [host ? bob : alice],
      maxParticipants: 4,
    })
    pushCall({ media: 'ready', microphoneEnabled: true, microphoneAvailable: true })
  }

  return { roomCall, frontend, sessionService, callService, wakeLock, pushSession, pushCall, join, admitted }
}
