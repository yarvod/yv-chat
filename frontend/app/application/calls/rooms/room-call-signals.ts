/** Bounded JSON payloads carried inside room `signal` frames. */

export const MAX_SDP_LENGTH = 60_000
export const MAX_CANDIDATE_LENGTH = 2_048

export interface RoomIceCandidate {
  candidate: string
  sdpMid: string | null
  sdpMLineIndex: number | null
}

export class InvalidRoomSignalError extends Error {}

function parseObject(payload: string): Record<string, unknown> {
  let value: unknown
  try {
    value = JSON.parse(payload)
  } catch {
    throw new InvalidRoomSignalError('signal payload is not JSON')
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new InvalidRoomSignalError('signal payload is not an object')
  }
  return value as Record<string, unknown>
}

export function encodeDescription(sdp: string): string {
  return JSON.stringify({ sdp })
}

export function decodeDescription(payload: string): string {
  const { sdp } = parseObject(payload)
  if (typeof sdp !== 'string' || sdp.length === 0 || sdp.length > MAX_SDP_LENGTH) {
    throw new InvalidRoomSignalError('invalid session description')
  }
  return sdp
}

export function encodeCandidate(candidate: RoomIceCandidate): string {
  return JSON.stringify(candidate)
}

export function decodeCandidate(payload: string): RoomIceCandidate {
  const value = parseObject(payload)
  const { candidate, sdpMid, sdpMLineIndex } = value
  if (typeof candidate !== 'string' || candidate.length > MAX_CANDIDATE_LENGTH) {
    throw new InvalidRoomSignalError('invalid candidate')
  }
  if (sdpMid !== null && (typeof sdpMid !== 'string' || sdpMid.length > 64)) {
    throw new InvalidRoomSignalError('invalid sdpMid')
  }
  if (
    sdpMLineIndex !== null
    && (!Number.isSafeInteger(sdpMLineIndex) || Number(sdpMLineIndex) < 0 || Number(sdpMLineIndex) > 64)
  ) {
    throw new InvalidRoomSignalError('invalid sdpMLineIndex')
  }
  return {
    candidate,
    sdpMid: sdpMid as string | null,
    sdpMLineIndex: sdpMLineIndex as number | null,
  }
}
