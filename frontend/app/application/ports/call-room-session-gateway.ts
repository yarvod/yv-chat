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
  /**
   * Report the connection closed right away if the server has been silent this long.
   * After sleep or a network change a dead socket may look open for a minute.
   */
  dropIfSilent(maxSilenceMs: number): void
  leave(): void
  close(): void
}

export interface CallRoomSessionGateway {
  /**
   * `resumeGeneration` names the generation our live peer connections belong to, so
   * the server keeps it and nobody rebuilds working media; null joins afresh.
   */
  connect(
    roomId: string,
    callbacks: CallRoomSessionCallbacks,
    resumeGeneration: number | null,
  ): CallRoomSessionConnection
}
