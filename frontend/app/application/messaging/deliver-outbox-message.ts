import { ApplicationError } from '../errors'
import type { Clock } from '../ports/clock'
import type { MessageOutbox } from '../ports/message-outbox'
import type { MessagingGateway } from '../ports/messaging-gateway'
import type { SendMessageReceipt } from '../../domain/messaging/models'
import type {
  OutboxFailureCode,
  OutboxMessage,
} from '../../domain/messaging/outbox'
import {
  canRefreshCrypto,
  cryptoRefreshDelay,
  isStaleCryptoRejection,
  MAX_CRYPTO_REFRESHES,
} from './outbox-crypto-refresh-policy'

const RETRY_DELAYS_MS = [1_000, 2_000, 5_000, 10_000, 30_000, 60_000, 300_000] as const

export type OutboxDeliveryResult =
  | { kind: 'deferred', message: OutboxMessage }
  | { kind: 'retryable', message: OutboxMessage }
  | { kind: 'failed', message: OutboxMessage }
  /** Stored MLS v2 ciphertext is bound to a superseded generation. */
  | { kind: 'crypto-stale', message: OutboxMessage }
  | { kind: 'sent', message: OutboxMessage, receipt: SendMessageReceipt }

function retryable(error: unknown): boolean {
  return error instanceof ApplicationError && (
    error.kind === 'network'
    || error.kind === 'invalid-response'
    || error.status === 408
    || error.status === 429
    || (error.status !== null && error.status >= 500)
  )
}

function failureCode(error: unknown): OutboxFailureCode {
  if (error instanceof ApplicationError && error.status === 409) return 'conflict'
  if (error instanceof ApplicationError && error.status === 401) return 'unauthorized'
  if (error instanceof ApplicationError && error.status === 403) return 'forbidden'
  return 'rejected'
}

export class DeliverOutboxMessage {
  constructor(
    private readonly outbox: MessageOutbox,
    private readonly gateway: MessagingGateway,
    private readonly clock: Clock,
  ) {}

  async execute(message: OutboxMessage): Promise<OutboxDeliveryResult> {
    const nowMilliseconds = this.clock.nowMilliseconds()
    if (
      message.status === 'pending'
      && message.nextAttemptAt !== null
      && Date.parse(message.nextAttemptAt) > nowMilliseconds
    ) {
      return { kind: 'deferred', message }
    }
    if (message.status === 'failed') return { kind: 'failed', message }
    // Never resend ciphertext the server already rejected as stale.
    if (message.cryptoRefreshRequired) return { kind: 'crypto-stale', message }

    const sending: OutboxMessage = {
      ...message,
      status: 'sending',
      attemptCount: message.attemptCount + 1,
      updatedAt: new Date(nowMilliseconds).toISOString(),
      nextAttemptAt: null,
      failureCode: null,
    }
    await this.outbox.replace(sending)
    try {
      const attachmentIds = sending.attachmentIds ?? []
      const sendArguments = [
        sending.conversationId,
        sending.clientMessageId,
        sending.protocolVersion,
        sending.ciphertextBase64,
        sending.cryptoGenerationId,
        sending.cryptoEpoch,
      ] as const
      const receipt = attachmentIds.length > 0
        ? await this.gateway.sendMessage(...sendArguments, attachmentIds)
        : await this.gateway.sendMessage(...sendArguments)
      if (
        receipt.clientMessageId !== sending.clientMessageId
        || receipt.conversationId !== sending.conversationId
        || receipt.senderUserId !== sending.ownerUserId
        || receipt.senderDeviceId !== sending.senderDeviceId
        || receipt.protocolVersion !== sending.protocolVersion
        || receipt.cryptoGenerationId !== sending.cryptoGenerationId
        || receipt.cryptoEpoch !== sending.cryptoEpoch
        || !Number.isSafeInteger(receipt.sequence)
        || receipt.sequence <= 0
      ) {
        throw new ApplicationError(200, 'invalid-response', 'send receipt scope mismatch')
      }
      const sent: OutboxMessage = {
        ...sending,
        status: 'sent',
        updatedAt: new Date(this.clock.nowMilliseconds()).toISOString(),
      }
      await this.outbox.replace(sent)
      return { kind: 'sent', message: sent, receipt }
    } catch (error) {
      if (isStaleCryptoRejection(error) && canRefreshCrypto(sending)) {
        return { kind: 'crypto-stale', message: await this.markCryptoStale(sending) }
      }
      if (retryable(error)) {
        const delayIndex = Math.min(sending.attemptCount - 1, RETRY_DELAYS_MS.length - 1)
        const delay = RETRY_DELAYS_MS[delayIndex] ?? 300_000
        const pending: OutboxMessage = {
          ...sending,
          status: 'pending',
          updatedAt: new Date(this.clock.nowMilliseconds()).toISOString(),
          nextAttemptAt: new Date(this.clock.nowMilliseconds() + delay).toISOString(),
        }
        await this.outbox.replace(pending)
        return { kind: 'retryable', message: pending }
      }
      const failed: OutboxMessage = {
        ...sending,
        status: 'failed',
        updatedAt: new Date(this.clock.nowMilliseconds()).toISOString(),
        nextAttemptAt: null,
        failureCode: failureCode(error),
      }
      await this.outbox.replace(failed)
      return { kind: 'failed', message: failed }
    }
  }

  private async markCryptoStale(sending: OutboxMessage): Promise<OutboxMessage> {
    const nowMilliseconds = this.clock.nowMilliseconds()
    const count = (sending.cryptoRefreshCount ?? 0) + 1
    const updatedAt = new Date(nowMilliseconds).toISOString()
    const stale: OutboxMessage = count > MAX_CRYPTO_REFRESHES
      ? {
          ...sending,
          status: 'failed',
          cryptoRefreshRequired: true,
          cryptoRefreshCount: MAX_CRYPTO_REFRESHES,
          updatedAt,
          nextAttemptAt: null,
          failureCode: 'conflict',
        }
      : {
          ...sending,
          status: 'pending',
          cryptoRefreshRequired: true,
          cryptoRefreshCount: count,
          updatedAt,
          // The first rejection re-encrypts immediately after a fresh
          // reconciliation; repeated rejections back off instead of looping.
          nextAttemptAt: count === 1
            ? null
            : new Date(nowMilliseconds + cryptoRefreshDelay(count - 1)).toISOString(),
          failureCode: null,
        }
    await this.outbox.replace(stale)
    return stale
  }
}
