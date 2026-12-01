import type {
  CallRoom,
  CallRoomSettings,
  CallRoomWithLink,
} from '../../../domain/calls/call-room'
import type { CallRoomGateway } from '../../ports/call-room-gateway'

export class ListCallRooms {
  constructor(private readonly gateway: CallRoomGateway) {}

  execute(): Promise<CallRoom[]> {
    return this.gateway.listRooms()
  }
}

export class CreateCallRoom {
  constructor(private readonly gateway: CallRoomGateway) {}

  execute(settings: CallRoomSettings): Promise<CallRoomWithLink> {
    return this.gateway.createRoom(settings)
  }
}

export class UpdateCallRoomSettings {
  constructor(private readonly gateway: CallRoomGateway) {}

  execute(roomId: string, settings: CallRoomSettings): Promise<CallRoom> {
    return this.gateway.updateSettings(roomId, settings)
  }
}

export class RotateCallRoomLink {
  constructor(private readonly gateway: CallRoomGateway) {}

  execute(roomId: string, revokeExistingGuests: boolean): Promise<CallRoomWithLink> {
    return this.gateway.rotateLink(roomId, revokeExistingGuests)
  }
}

export class DeleteCallRoom {
  constructor(private readonly gateway: CallRoomGateway) {}

  execute(roomId: string): Promise<void> {
    return this.gateway.deleteRoom(roomId)
  }
}

export class EndCallRoomCall {
  constructor(private readonly gateway: CallRoomGateway) {}

  execute(roomId: string): Promise<void> {
    return this.gateway.endCall(roomId)
  }
}
