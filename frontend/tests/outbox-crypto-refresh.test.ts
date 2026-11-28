// @vitest-environment node

import { webcrypto } from 'node:crypto'

import { describe, expect, it, vi } from 'vitest'

import { ApplicationError } from '../app/application/errors'
import { AcknowledgeOutboxMessage } from '../app/application/messaging/acknowledge-outbox-message'
import { DeliverOutboxMessage } from '../app/application/messaging/deliver-outbox-message'
import { encodeDirectMessageContent } from '../app/application/messaging/direct-message-content'
import { ListOutboxMessages } from '../app/application/messaging/list-outbox-messages'
import {
  MessageProtectionError,
  ProtocolMessageProtection,
} from '../app/application/messaging/message-protection'
import {
  CRYPTO_NOT_READY_REASON,
  MAX_CRYPTO_REFRESHES,
} from '../app/application/messaging/outbox-crypto-refresh-policy'
import { QueueOutgoingMessage } from '../app/application/messaging/queue-outgoing-message'
import { ReprotectOutboxMessage } from '../app/application/messaging/reprotect-outbox-message'
import { RetryOutboxMessage } from '../app/application/messaging/retry-outbox-message'
import type { MessageOutbox } from '../app/application/ports/message-outbox'
import type { MessageProtocolAdapter } from '../app/application/ports/message-protocol-adapter'
import type { MessagingGateway } from '../app/application/ports/messaging-gateway'
import type { OutboxMessage } from '../app/domain/messaging/outbox'
import { SyntheticMessageProtocol } from '../app/infrastructure/crypto/synthetic-message-protocol'
import { MessageOutboxCodec } from '../app/infrastructure/storage/message-outbox-codec'
import { useMessageOutbox } from '../app/presentation/composables/useMessageOutbox'

const conversationId = 'direct-1'
const plaintext = encodeDirectMessageContent({
  text: 'hello after rotation',
  attachments: [],
  replyToMessageId: null,
  mentionedUserIds: [],
})

function memoryOutbox() {
  const entries = new Map<string, OutboxMessage>()
  const key = (owner: string, device: string, client: string) => `${owner}:${device}:${client}`
  const outbox: MessageOutbox = {
    enqueue: vi.fn(async (message) => {
      entries.set(key(message.ownerUserId, message.senderDeviceId, message.clientMessageId), message)
    }),
    get: vi.fn(async (owner, device, client) => entries.get(key(owner, device, client)) ?? null),
    list: vi.fn(async (owner, device) => [...entries.values()].filter(
      message => message.ownerUserId === owner && message.senderDeviceId === device,
    )),
    replace: vi.fn(async (message) => {
      entries.set(key(message.ownerUserId, message.senderDeviceId, message.clientMessageId), message)
    }),
    remove: vi.fn(async (owner, device, client) => { entries.delete(key(owner, device, client)) }),
    close: vi.fn(),
  }
  return { entries, outbox }
}

function gateway(sendMessage: MessagingGateway['sendMessage']): MessagingGateway {
  return {
    listDirectory: vi.fn(),
    listConversations: vi.fn(),
    createDirect: vi.fn(),
    createGroup: vi.fn(),
    renameGroup: vi.fn(),
    addGroupMember: vi.fn(),
    removeGroupMember: vi.fn(),
    leaveGroup: vi.fn(),
    listMessages: vi.fn(),
    listMessageHistory: vi.fn(),
    getMessage: vi.fn(),
    sendMessage,
    deleteMessage: vi.fn(),
    listSync: vi.fn(),
  }
}

/** Fake MLS adapter: each protect returns ciphertext bound to the current generation. */
function mlsAdapter() {
  const state = { generation: 'generation-1', epoch: 4, ready: true, protects: 0 }
  const protectText = vi.fn<MessageProtocolAdapter['protectText']>(async (input) => {
    if (!state.ready) throw new MessageProtectionError('provider-unavailable')
    state.protects += 1
    return {
      ciphertextBase64: btoa(`${state.generation}:${input.clientMessageId}:${state.protects}`),
      cryptoGenerationId: state.generation,
      cryptoEpoch: state.epoch,
    }
  })
  const adapter: MessageProtocolAdapter = {
    protocolVersion: 2,
    secure: true,
    label: 'test MLS',
    protectText,
    unprotectText: vi.fn(),
  }
  return { state, protectText, adapter }
}

function staleRejection(): ApplicationError {
  return new ApplicationError(409, 'http', 'request failed: 409', CRYPTO_NOT_READY_REASON)
}

function receiptFor(clientMessageId: string, generation: string, epoch: number) {
  return {
    messageId: `message-${clientMessageId}`,
    clientMessageId,
    conversationId,
    senderUserId: 'user-1',
    senderDeviceId: 'device-1',
    protocolVersion: 2,
    cryptoGenerationId: generation,
    cryptoEpoch: epoch,
    sequence: 11,
    createdAt: '2026-11-28T12:00:01Z',
    expiresAt: '2027-11-28T12:00:01Z',
  }
}

function harness(sendMessage: MessagingGateway['sendMessage']) {
  const { entries, outbox } = memoryOutbox()
  const mls = mlsAdapter()
  const protection = new ProtocolMessageProtection([new SyntheticMessageProtocol(), mls.adapter])
  let now = Date.parse('2026-11-28T12:00:00Z')
  const clock = { nowMilliseconds: () => now }
  const invalidate = vi.fn()
  const reconcile = vi.fn(async () => undefined)
  const controller = useMessageOutbox('user-1', 'device-1', {
    messageProtection: protection,
    haptics: { isEnabled: () => true, setEnabled: vi.fn(), perform: vi.fn() },
    listOutboxMessages: new ListOutboxMessages(outbox),
    queueOutgoingMessage: new QueueOutgoingMessage(
      outbox, protection, { create: () => 'client-fixed' }, clock,
    ),
    deliverOutboxMessage: new DeliverOutboxMessage(outbox, gateway(sendMessage), clock),
    acknowledgeOutboxMessage: new AcknowledgeOutboxMessage(outbox),
    retryOutboxMessage: new RetryOutboxMessage(outbox, clock),
    reprotectOutboxMessage: new ReprotectOutboxMessage(outbox, protection, clock, invalidate),
  }, { reconcile, unauthorized: vi.fn(), failed: vi.fn() })
  return {
    entries,
    outbox,
    mls,
    invalidate,
    reconcile,
    controller,
    advance: (milliseconds: number) => { now += milliseconds },
  }
}

describe('stale MLS generation outbox refresh', () => {
  it('defers while reconciliation is pending and re-encrypts with the same client ID once ready', async () => {
    let serverMovedToPendingGeneration: () => void = () => undefined
    const send = vi.fn<MessagingGateway['sendMessage']>()
      .mockImplementationOnce(async () => {
        serverMovedToPendingGeneration()
        throw staleRejection()
      })
      .mockImplementation(async (_conversation, clientMessageId, _version, _cipher, generation, epoch) => (
        receiptFor(clientMessageId, generation ?? '', epoch ?? 0)
      ))
    const test = harness(send)
    // The server rotated to a generation that is still pending locally.
    serverMovedToPendingGeneration = () => { test.mls.state.ready = false }
    await test.controller.load()
    await test.controller.enqueue(conversationId, 'direct', plaintext)
    await vi.waitFor(() => expect(test.invalidate).toHaveBeenCalled())
    await test.controller.flush()

    const deferred = test.entries.get('user-1:device-1:client-fixed')!
    expect(deferred).toMatchObject({
      status: 'pending',
      cryptoRefreshRequired: true,
      cryptoGenerationId: 'generation-1',
    })
    expect(deferred.nextAttemptAt).not.toBeNull()
    expect(test.invalidate).toHaveBeenCalledWith(conversationId)
    expect(send).toHaveBeenCalledOnce()

    // Still inside backoff: no reconciliation storm and no stale resend.
    await test.controller.flush()
    expect(send).toHaveBeenCalledOnce()

    test.mls.state.ready = true
    test.mls.state.generation = 'generation-2'
    test.mls.state.epoch = 5
    test.advance(60_000)
    await test.controller.flush()

    expect(send).toHaveBeenCalledTimes(2)
    const resent = send.mock.calls[1]!
    expect(resent[1]).toBe('client-fixed')
    expect(resent[4]).toBe('generation-2')
    expect(resent[5]).toBe(5)
    expect(resent[3]).not.toBe(send.mock.calls[0]![3])
    expect(test.mls.protectText.mock.calls.every(call => call[0].clientMessageId === 'client-fixed'))
      .toBe(true)
    expect(test.mls.protectText.mock.calls.at(-1)![0].plaintext).toBe(plaintext)
    expect(test.entries.size).toBe(0)
    expect(test.reconcile).toHaveBeenCalledOnce()
  })

  it('re-encrypts immediately in the same pass when the generation is already ready', async () => {
    const send = vi.fn<MessagingGateway['sendMessage']>()
      .mockRejectedValueOnce(staleRejection())
      .mockImplementation(async (_conversation, clientMessageId, _version, _cipher, generation, epoch) => (
        receiptFor(clientMessageId, generation ?? '', epoch ?? 0)
      ))
    const test = harness(send)
    await test.controller.load()
    test.mls.state.generation = 'generation-1'
    await test.controller.enqueue(conversationId, 'direct', plaintext)
    test.mls.state.generation = 'generation-2'

    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2))
    await vi.waitFor(() => expect(test.entries.size).toBe(0))
    expect(send.mock.calls[1]![4]).toBe('generation-2')
  })

  it('keeps an idempotency conflict terminal without re-encryption', async () => {
    const send = vi.fn<MessagingGateway['sendMessage']>().mockRejectedValue(
      new ApplicationError(409, 'http', 'request failed: 409', 'client message id conflict'),
    )
    const test = harness(send)
    await test.controller.load()
    await test.controller.enqueue(conversationId, 'direct', plaintext)
    await vi.waitFor(() => expect(test.entries.get('user-1:device-1:client-fixed')?.status)
      .toBe('failed'))

    const failed = test.entries.get('user-1:device-1:client-fixed')!
    expect(failed.failureCode).toBe('conflict')
    expect(failed.cryptoRefreshRequired).toBeUndefined()
    expect(test.mls.protectText).toHaveBeenCalledOnce()
    expect(test.invalidate).not.toHaveBeenCalled()
  })

  it('bounds stale-generation deferrals and then requires an explicit retry', async () => {
    const send = vi.fn<MessagingGateway['sendMessage']>().mockRejectedValue(staleRejection())
    const test = harness(send)
    await test.controller.load()
    await test.controller.enqueue(conversationId, 'direct', plaintext)
    await vi.waitFor(() => expect(send).toHaveBeenCalled())
    test.mls.state.ready = false

    for (let attempt = 0; attempt < MAX_CRYPTO_REFRESHES + 5; attempt += 1) {
      test.advance(10 * 60_000)
      await test.controller.flush()
    }

    const failed = test.entries.get('user-1:device-1:client-fixed')!
    expect(failed).toMatchObject({
      status: 'failed',
      failureCode: 'conflict',
      cryptoRefreshRequired: true,
    })
    const reprotectAttempts = test.invalidate.mock.calls.length
    expect(reprotectAttempts).toBeLessThanOrEqual(MAX_CRYPTO_REFRESHES)
    await test.controller.flush()
    expect(test.invalidate).toHaveBeenCalledTimes(reprotectAttempts)

    // Manual retry resets the budget and re-encrypts once crypto is ready.
    test.mls.state.ready = true
    test.mls.state.generation = 'generation-3'
    send.mockImplementation(async (_conversation, clientMessageId, _version, _cipher, generation, epoch) => (
      receiptFor(clientMessageId, generation ?? '', epoch ?? 0)
    ))
    expect(await test.controller.retry('client-fixed')).toBe(true)
    await vi.waitFor(() => expect(test.entries.size).toBe(0))
    expect(send.mock.calls.at(-1)![4]).toBe('generation-3')
  })

  it('re-encrypts a legacy failed MLS conflict on manual retry instead of resending stale ciphertext', async () => {
    const send = vi.fn<MessagingGateway['sendMessage']>().mockImplementation(
      async (_conversation, clientMessageId, _version, _cipher, generation, epoch) => (
        receiptFor(clientMessageId, generation ?? '', epoch ?? 0)
      ),
    )
    const test = harness(send)
    const legacy: OutboxMessage = {
      ownerUserId: 'user-1',
      senderDeviceId: 'device-1',
      clientMessageId: 'client-legacy',
      conversationId,
      protocolVersion: 2,
      ciphertextBase64: 'c3RhbGU=',
      localPlaintext: plaintext,
      cryptoGenerationId: 'generation-old',
      cryptoEpoch: 2,
      status: 'failed',
      attemptCount: 1,
      createdAt: '2026-11-27T12:00:00Z',
      updatedAt: '2026-11-27T12:00:01Z',
      nextAttemptAt: null,
      failureCode: 'conflict',
    }
    test.entries.set('user-1:device-1:client-legacy', legacy)
    test.mls.state.generation = 'generation-new'
    await test.controller.load()

    expect(await test.controller.retry('client-legacy')).toBe(true)
    await vi.waitFor(() => expect(test.entries.size).toBe(0))
    expect(send).toHaveBeenCalledOnce()
    expect(send.mock.calls[0]![1]).toBe('client-legacy')
    expect(send.mock.calls[0]![3]).not.toBe('c3RhbGU=')
    expect(send.mock.calls[0]![4]).toBe('generation-new')
    expect(test.invalidate).toHaveBeenCalledWith(conversationId)
  })

  it('does not treat a group v1 conflict as a crypto refresh', async () => {
    const { outbox, entries } = memoryOutbox()
    const clock = { nowMilliseconds: () => Date.parse('2026-11-28T12:00:00Z') }
    const deliver = new DeliverOutboxMessage(
      outbox,
      gateway(vi.fn().mockRejectedValue(staleRejection())),
      clock,
    )
    const group: OutboxMessage = {
      ownerUserId: 'user-1',
      senderDeviceId: 'device-1',
      clientMessageId: 'client-group',
      conversationId: 'group-1',
      protocolVersion: 1,
      ciphertextBase64: 'Z3JvdXA=',
      localPlaintext: 'group',
      cryptoGenerationId: null,
      cryptoEpoch: null,
      status: 'pending',
      attemptCount: 0,
      createdAt: '2026-11-28T12:00:00Z',
      updatedAt: '2026-11-28T12:00:00Z',
      nextAttemptAt: null,
      failureCode: null,
    }
    await outbox.enqueue(group)

    await expect(deliver.execute(group)).resolves.toMatchObject({ kind: 'failed' })
    expect(entries.get('user-1:device-1:client-group')).toMatchObject({
      status: 'failed',
      failureCode: 'conflict',
    })
    expect(entries.get('user-1:device-1:client-group')?.cryptoRefreshRequired).toBeUndefined()
  })
})

describe('outbox codec crypto refresh fields', () => {
  const codec = new MessageOutboxCodec(
    webcrypto.subtle as unknown as SubtleCrypto,
    array => webcrypto.getRandomValues(array),
  )
  const base: OutboxMessage = {
    ownerUserId: 'user-1',
    senderDeviceId: 'device-1',
    clientMessageId: 'client-1',
    conversationId,
    protocolVersion: 2,
    ciphertextBase64: 'AQID',
    localPlaintext: plaintext,
    cryptoGenerationId: 'generation-1',
    cryptoEpoch: 3,
    status: 'pending',
    attemptCount: 1,
    createdAt: '2026-11-28T12:00:00Z',
    updatedAt: '2026-11-28T12:00:01Z',
    nextAttemptAt: null,
    failureCode: null,
  }

  it('round-trips refresh state and still opens legacy records without it', async () => {
    const key = await codec.generateKey()
    const refreshed = { ...base, cryptoRefreshRequired: true as const, cryptoRefreshCount: 3 }
    await expect(codec.open(
      key, await codec.seal(key, refreshed), 'user-1', 'device-1', 'client-1',
    )).resolves.toEqual(refreshed)
    await expect(codec.open(
      key, await codec.seal(key, base), 'user-1', 'device-1', 'client-1',
    )).resolves.toEqual(base)
  })

  it('rejects refresh state on entries that cannot be re-encrypted', async () => {
    const key = await codec.generateKey()
    await expect(codec.seal(key, {
      ...base,
      protocolVersion: 1,
      cryptoGenerationId: null,
      cryptoEpoch: null,
      cryptoRefreshRequired: true,
    })).rejects.toThrow()
    const { localPlaintext: _plaintext, ...withoutPlaintext } = base
    await expect(codec.seal(key, { ...withoutPlaintext, cryptoRefreshCount: 1 }))
      .rejects.toThrow()
  })
})
