import { reactive, readonly } from 'vue'

import type { AcknowledgeOutboxMessage } from '../../application/messaging/acknowledge-outbox-message'
import type {
  DeliverOutboxMessage,
  OutboxDeliveryResult,
} from '../../application/messaging/deliver-outbox-message'
import type { ListOutboxMessages } from '../../application/messaging/list-outbox-messages'
import {
  prepareOutgoingMessageView,
  type OutgoingMessageView,
} from '../../application/messaging/outgoing-message-view'
import type { ProtocolMessageProtection } from '../../application/messaging/message-protection'
import type { QueueOutgoingMessage } from '../../application/messaging/queue-outgoing-message'
import type { RetryOutboxMessage } from '../../application/messaging/retry-outbox-message'
import type {
  ReprotectOutboxMessage,
  ReprotectOutboxResult,
} from '../../application/messaging/reprotect-outbox-message'
import type { HapticsPort } from '../../application/ports/haptics'
import { MessageOutboxError } from '../../application/ports/message-outbox'
import type { ConversationType, SendMessageReceipt } from '../../domain/messaging/models'
import type { OutboxMessage } from '../../domain/messaging/outbox'
import type { DirectAttachmentSecrets } from '../../application/messaging/direct-message-content'

export interface MessageOutboxDependencies {
  messageProtection: ProtocolMessageProtection
  haptics: HapticsPort
  listOutboxMessages: ListOutboxMessages
  queueOutgoingMessage: QueueOutgoingMessage
  deliverOutboxMessage: DeliverOutboxMessage
  acknowledgeOutboxMessage: AcknowledgeOutboxMessage
  retryOutboxMessage: RetryOutboxMessage
  /** Re-encrypts MLS v2 entries rejected as bound to a superseded generation. */
  reprotectOutboxMessage?: Pick<ReprotectOutboxMessage, 'execute'>
  directAttachmentSecrets?: DirectAttachmentSecrets
}

type FlushDeliveryResult =
  | Exclude<OutboxDeliveryResult, { kind: 'crypto-stale' }>
  | Exclude<ReprotectOutboxResult, { kind: 'ready' }>

export interface MessageOutboxCallbacks {
  reconcile(message: OutboxMessage, receipt: SendMessageReceipt): Promise<void>
  unauthorized(): void
  failed(error: unknown): void
}

interface MessageOutboxState {
  status: 'ready' | 'unavailable'
  messages: OutgoingMessageView[]
  sending: boolean
  notice: string | null
}

export function useMessageOutbox(
  ownerUserId: string,
  senderDeviceId: string,
  dependencies: MessageOutboxDependencies,
  callbacks: MessageOutboxCallbacks,
) {
  const {
    messageProtection,
    haptics,
    listOutboxMessages,
    queueOutgoingMessage,
    deliverOutboxMessage,
    acknowledgeOutboxMessage,
    retryOutboxMessage,
    reprotectOutboxMessage,
    directAttachmentSecrets,
  } = dependencies
  const state = reactive<MessageOutboxState>({
    status: 'ready',
    messages: [],
    sending: false,
    notice: null,
  })
  let flushing = false
  let flushQueued = false

  async function replaceView(message: OutboxMessage): Promise<void> {
    const view = await prepareOutgoingMessageView(
      message,
      messageProtection,
      directAttachmentSecrets,
    )
    state.messages = [
      ...state.messages.filter(item => item.clientMessageId !== view.clientMessageId),
      view,
    ].sort((left, right) => (
      left.createdAt.localeCompare(right.createdAt)
      || left.clientMessageId.localeCompare(right.clientMessageId)
    ))
  }

  function removeView(clientMessageId: string): void {
    state.messages = state.messages.filter(item => item.clientMessageId !== clientMessageId)
  }

  async function load(): Promise<void> {
    try {
      const messages = await listOutboxMessages.execute(ownerUserId, senderDeviceId)
      state.messages = await Promise.all(messages.map(
        message => prepareOutgoingMessageView(message, messageProtection, directAttachmentSecrets),
      ))
      state.status = 'ready'
      state.notice = null
    } catch {
      state.status = 'unavailable'
      state.messages = []
    }
  }

  async function enqueue(
    conversationId: string,
    conversationType: ConversationType,
    plaintext: string,
    attachmentIds: readonly string[] = [],
  ): Promise<boolean> {
    state.sending = true
    state.notice = null
    try {
      const message = await queueOutgoingMessage.execute({
        ownerUserId,
        senderDeviceId,
        conversationId,
        conversationType,
        plaintext,
        attachmentIds,
      })
      await replaceView(message)
      void flush().catch(callbacks.failed)
      return true
    } catch (error) {
      if (!(error instanceof MessageOutboxError)) throw error
      if (error.kind !== 'queue-full') state.status = 'unavailable'
      state.notice = error.kind === 'queue-full'
        ? 'Локальная очередь заполнена. Повторите после доставки ожидающих сообщений.'
        : 'Не удалось надёжно сохранить сообщение. Черновик оставлен в поле ввода.'
      return false
    } finally {
      state.sending = false
    }
  }

  async function retry(clientMessageId: string): Promise<boolean> {
    try {
      const message = await retryOutboxMessage.execute(
        ownerUserId,
        senderDeviceId,
        clientMessageId,
      )
      if (!message) return false
      await replaceView(message)
      state.notice = null
      void flush().catch(callbacks.failed)
      return true
    } catch (error) {
      if (!(error instanceof MessageOutboxError)) throw error
      state.status = 'unavailable'
      state.notice = 'Локальная очередь отправки недоступна.'
      return false
    }
  }

  /**
   * Deliver one entry. A stale-generation rejection re-encrypts once in the
   * same pass after a fresh reconciliation; repeated rejections are deferred
   * by the stored backoff instead of looping.
   */
  async function deliverWithCryptoRefresh(message: OutboxMessage): Promise<FlushDeliveryResult> {
    let current = message
    for (let cycle = 0; cycle < 2; cycle += 1) {
      if (current.cryptoRefreshRequired) {
        if (!reprotectOutboxMessage) return { kind: 'deferred', message: current }
        const refreshed = await reprotectOutboxMessage.execute(current)
        await replaceView(refreshed.message)
        if (refreshed.kind !== 'ready') return refreshed
        current = refreshed.message
      }
      const result = await deliverOutboxMessage.execute(current)
      if (result.kind !== 'crypto-stale') return result
      await replaceView(result.message)
      current = result.message
    }
    return { kind: 'deferred', message: current }
  }

  async function flush(): Promise<void> {
    if (flushing) {
      flushQueued = true
      return
    }
    flushing = true
    try {
      do {
        flushQueued = false
        const messages = await listOutboxMessages.execute(ownerUserId, senderDeviceId)
        state.status = 'ready'
        state.notice = null
        const blockedConversations = new Set<string>()
        for (const message of messages) {
          if (blockedConversations.has(message.conversationId)) continue
          if (message.status === 'failed') continue
          const result = await deliverWithCryptoRefresh(message)
          await replaceView(result.message)
          if (result.kind === 'deferred' || result.kind === 'retryable') {
            blockedConversations.add(message.conversationId)
            continue
          }
          if (result.kind === 'failed') {
            if (result.message.failureCode === 'unauthorized') callbacks.unauthorized()
            continue
          }
          await callbacks.reconcile(result.message, result.receipt)
          await acknowledgeOutboxMessage.execute(
            ownerUserId,
            senderDeviceId,
            result.message.clientMessageId,
          )
          removeView(result.message.clientMessageId)
          haptics.perform('sent')
        }
      } while (flushQueued)
    } catch (error) {
      if (!(error instanceof MessageOutboxError)) throw error
      state.status = 'unavailable'
      state.notice = 'Локальная очередь отправки недоступна. Сообщение не отправлено.'
    } finally {
      flushing = false
    }
  }

  return {
    state: readonly(state),
    load,
    enqueue,
    retry,
    flush,
  }
}
