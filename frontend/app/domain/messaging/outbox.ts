export type OutboxMessageStatus = 'pending' | 'sending' | 'sent' | 'failed'

export type OutboxFailureCode = 'conflict' | 'unauthorized' | 'forbidden' | 'rejected'

export interface OutboxMessage {
  ownerUserId: string
  senderDeviceId: string
  clientMessageId: string
  conversationId: string
  protocolVersion: number
  ciphertextBase64: string
  /** Canonical content, sealed inside the local encrypted outbox only. */
  localPlaintext?: string
  cryptoGenerationId: string | null
  cryptoEpoch: number | null
  attachmentIds?: readonly string[]
  /**
   * The server rejected the stored MLS v2 ciphertext because its generation is
   * no longer current. The sealed `localPlaintext` must be re-encrypted with the
   * same client message ID before the next delivery attempt.
   */
  cryptoRefreshRequired?: true
  /** Bounded count of stale-generation deferrals; reset only by manual retry. */
  cryptoRefreshCount?: number
  status: OutboxMessageStatus
  attemptCount: number
  createdAt: string
  updatedAt: string
  nextAttemptAt: string | null
  failureCode: OutboxFailureCode | null
}
