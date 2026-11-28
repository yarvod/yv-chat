import type { Clock } from '../ports/clock'
import { MessageOutboxError, type MessageOutbox } from '../ports/message-outbox'
import type { OutboxMessage } from '../../domain/messaging/outbox'
import type { ProtocolMessageProtection } from './message-protection'
import {
  canRefreshCrypto,
  cryptoRefreshDelay,
  MAX_CRYPTO_REFRESHES,
} from './outbox-crypto-refresh-policy'

export type ReprotectOutboxResult =
  | { kind: 'ready', message: OutboxMessage }
  | { kind: 'deferred', message: OutboxMessage }
  | { kind: 'retryable', message: OutboxMessage }
  | { kind: 'failed', message: OutboxMessage }

export type InvalidateConversationCrypto = (conversationId: string) => void

/**
 * Re-encrypt an outbox entry whose MLS v2 ciphertext the server rejected as
 * bound to a superseded generation. The server never stored that envelope, so
 * the same client message ID (part of the MLS AAD) is reused with ciphertext
 * from the current READY generation. Plaintext stays inside the sealed outbox.
 */
export class ReprotectOutboxMessage {
  constructor(
    private readonly outbox: MessageOutbox,
    private readonly protection: ProtocolMessageProtection,
    private readonly clock: Clock,
    private readonly invalidateConversationCrypto: InvalidateConversationCrypto = () => undefined,
  ) {}

  async execute(message: OutboxMessage): Promise<ReprotectOutboxResult> {
    if (!message.cryptoRefreshRequired) return { kind: 'ready', message }
    if (message.status === 'failed') return { kind: 'failed', message }
    const nowMilliseconds = this.clock.nowMilliseconds()
    if (message.nextAttemptAt !== null && Date.parse(message.nextAttemptAt) > nowMilliseconds) {
      return { kind: 'deferred', message }
    }
    if (!canRefreshCrypto(message) || message.localPlaintext === undefined) {
      return { kind: 'failed', message: await this.fail(message, nowMilliseconds) }
    }
    // A stale READY cache produced the rejected ciphertext; always reconcile
    // against the server before encrypting again.
    this.invalidateConversationCrypto(message.conversationId)
    let protectedText
    try {
      protectedText = await this.protection.protectText(message.protocolVersion, {
        conversationId: message.conversationId,
        clientMessageId: message.clientMessageId,
        plaintext: message.localPlaintext,
      })
    } catch (error) {
      if (error instanceof MessageOutboxError) throw error
      return await this.deferUntilReady(message, nowMilliseconds)
    }
    if (
      protectedText.protocolVersion !== message.protocolVersion
      || protectedText.cryptoGenerationId === null
      || protectedText.cryptoEpoch === null
    ) {
      return await this.deferUntilReady(message, nowMilliseconds)
    }
    const { cryptoRefreshRequired: _required, ...unchanged } = message
    const refreshed: OutboxMessage = {
      ...unchanged,
      ciphertextBase64: protectedText.ciphertextBase64,
      cryptoGenerationId: protectedText.cryptoGenerationId,
      cryptoEpoch: protectedText.cryptoEpoch,
      status: 'pending',
      updatedAt: new Date(this.clock.nowMilliseconds()).toISOString(),
      nextAttemptAt: null,
      failureCode: null,
    }
    await this.outbox.replace(refreshed)
    return { kind: 'ready', message: refreshed }
  }

  private async deferUntilReady(
    message: OutboxMessage,
    nowMilliseconds: number,
  ): Promise<ReprotectOutboxResult> {
    const count = (message.cryptoRefreshCount ?? 0) + 1
    if (count > MAX_CRYPTO_REFRESHES) {
      return { kind: 'failed', message: await this.fail(message, nowMilliseconds) }
    }
    const pending: OutboxMessage = {
      ...message,
      status: 'pending',
      cryptoRefreshCount: count,
      updatedAt: new Date(nowMilliseconds).toISOString(),
      nextAttemptAt: new Date(nowMilliseconds + cryptoRefreshDelay(count)).toISOString(),
      failureCode: null,
    }
    await this.outbox.replace(pending)
    return { kind: 'retryable', message: pending }
  }

  private async fail(message: OutboxMessage, nowMilliseconds: number): Promise<OutboxMessage> {
    const failed: OutboxMessage = {
      ...message,
      status: 'failed',
      attemptCount: Math.max(1, message.attemptCount),
      ...(message.cryptoRefreshCount === undefined
        ? {}
        : { cryptoRefreshCount: Math.min(message.cryptoRefreshCount, MAX_CRYPTO_REFRESHES) }),
      updatedAt: new Date(nowMilliseconds).toISOString(),
      nextAttemptAt: null,
      failureCode: 'conflict',
    }
    await this.outbox.replace(failed)
    return failed
  }
}
