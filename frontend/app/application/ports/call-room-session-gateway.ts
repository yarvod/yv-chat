import type { CallRoomOutgoingSignal, CallRoomSessionFrame } from '../../domain/calls/call-room'

export interface CallRoomSessionClose {
  /** No valid owner session or guest access for the room: do not retry. */
  unauthorized: boolean
  code: number
}

export interface CallRoomSessionCallbacks {
  onOpen(): void
  onFrame(frame: Exclude<CallRoomSessionFrame, { type: 'ping' }>): void
  onClose(close: CallRoomSessionClose): void
}

export interface CallRoomSessionConnection {
  sendSignal(signal: CallRoomOutgoingSignal): boolean
  leave(): void
  close(): void
}

export interface CallRoomSessionGateway {
  connect(roomId: string, callbacks: CallRoomSessionCallbacks): CallRoomSessionConnection
}
