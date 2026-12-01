import type { CallRoomGuest } from '../../../domain/calls/call-room'
import type { CallRoomGateway } from '../../ports/call-room-gateway'

export class ListCallRoomGuests {
  constructor(private readonly gateway: CallRoomGateway) {}

  execute(roomId: string): Promise<CallRoomGuest[]> {
    return this.gateway.listGuests(roomId)
  }
}

export class AdmitCallRoomGuest {
  constructor(private readonly gateway: CallRoomGateway) {}

  execute(roomId: string, guestId: string): Promise<CallRoomGuest> {
    return this.gateway.admitGuest(roomId, guestId)
  }
}

/** Denying a waiting guest, kicking a joined one and revoking access are one action. */
export class RevokeCallRoomGuest {
  constructor(private readonly gateway: CallRoomGateway) {}

  execute(roomId: string, guestId: string): Promise<void> {
    return this.gateway.revokeGuest(roomId, guestId)
  }
}
