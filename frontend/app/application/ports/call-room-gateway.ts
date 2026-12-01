import type {
  CallRoom,
  CallRoomGuest,
  CallRoomGuestAccess,
  CallRoomIceServer,
  CallRoomSettings,
  CallRoomWithLink,
} from '../../domain/calls/call-room'

export interface CallRoomGateway {
  listRooms(): Promise<CallRoom[]>
  createRoom(settings: CallRoomSettings): Promise<CallRoomWithLink>
  updateSettings(roomId: string, settings: CallRoomSettings): Promise<CallRoom>
  rotateLink(roomId: string, revokeExistingGuests: boolean): Promise<CallRoomWithLink>
  deleteRoom(roomId: string): Promise<void>
  listGuests(roomId: string): Promise<CallRoomGuest[]>
  admitGuest(roomId: string, guestId: string): Promise<CallRoomGuest>
  revokeGuest(roomId: string, guestId: string): Promise<void>
  endCall(roomId: string): Promise<void>
  join(linkSecret: string, displayName: string): Promise<CallRoomGuestAccess>
  currentGuestAccess(): Promise<CallRoomGuestAccess | null>
  /** Owner or approved guest only; relay credentials are short-lived. */
  iceServers(roomId: string): Promise<CallRoomIceServer[]>
}
