import type { CallRoomGuestAccess } from '../../../domain/calls/call-room'
import type { CallRoomGateway } from '../../ports/call-room-gateway'

export class JoinCallRoom {
  constructor(private readonly gateway: CallRoomGateway) {}

  execute(linkSecret: string, displayName: string): Promise<CallRoomGuestAccess> {
    return this.gateway.join(linkSecret, displayName.trim())
  }
}

export class GetCallRoomGuestAccess {
  constructor(private readonly gateway: CallRoomGateway) {}

  /** `null` when this browser holds no usable guest access. */
  execute(): Promise<CallRoomGuestAccess | null> {
    return this.gateway.currentGuestAccess()
  }
}
