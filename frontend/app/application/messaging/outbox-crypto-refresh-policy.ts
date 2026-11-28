import { ApplicationError } from '../errors'
import type { OutboxMessage } from '../../domain/messaging/outbox'

/** Backend send gate detail for not-ready, stale-generation and roster drift. */
export const CRYPTO_NOT_READY_REASON = 'conversation encryption is not ready'

/** Stale-generation deferrals before the entry needs an explicit retry. */
export const MAX_CRYPTO_REFRESHES = 20

const CRYPTO_REFRESH_DELAYS_MS = [
  1_000,
  2_000,
  5_000,
  10_000,
  30_000,
  60_000,
  120_000,
  300_000,
] as const

export function isStaleCryptoRejection(error: unknown): boolean {
  return error instanceof ApplicationError
    && error.status === 409
    && error.reason === CRYPTO_NOT_READY_REASON
}

export function canRefreshCrypto(message: OutboxMessage): boolean {
  return message.protocolVersion === 2 && message.localPlaintext !== undefined
}

/** Delay before the next stale-generation attempt; `count` starts at 1. */
export function cryptoRefreshDelay(count: number): number {
  const index = Math.max(0, Math.min(count - 1, CRYPTO_REFRESH_DELAYS_MS.length - 1))
  return CRYPTO_REFRESH_DELAYS_MS[index] ?? 300_000
}
