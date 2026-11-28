import type { Clock } from '../ports/clock'
import type { MessageOutbox } from '../ports/message-outbox'
import type { OutboxMessage } from '../../domain/messaging/outbox'
import { canRefreshCrypto } from './outbox-crypto-refresh-policy'

/**
 * A crypto-stale terminal failure, or a legacy MLS conflict recorded before
 * the client could distinguish stale generations, must be re-encrypted:
 * resending the old ciphertext is rejected forever.
 */
function requiresCryptoRefresh(message: OutboxMessage): boolean {
  return message.failureCode === 'conflict'
    && canRefreshCrypto(message)
    && (message.cryptoRefreshRequired === true || message.cryptoRefreshCount === undefined)
}

export class RetryOutboxMessage {
  constructor(
    private readonly outbox: MessageOutbox,
    private readonly clock: Clock,
  ) {}

  async execute(
    ownerUserId: string,
    senderDeviceId: string,
    clientMessageId: string,
  ): Promise<OutboxMessage | null> {
    if (!ownerUserId || !senderDeviceId || !clientMessageId) {
      throw new TypeError('outbox scope is required')
    }
    const current = await this.outbox.get(ownerUserId, senderDeviceId, clientMessageId)
    if (!current || current.status !== 'failed') return current
    const pending: OutboxMessage = {
      ...current,
      ...(requiresCryptoRefresh(current)
        ? { cryptoRefreshRequired: true as const, cryptoRefreshCount: 0 }
        : {}),
      status: 'pending',
      updatedAt: new Date(this.clock.nowMilliseconds()).toISOString(),
      nextAttemptAt: null,
      failureCode: null,
    }
    await this.outbox.replace(pending)
    return pending
  }
}
