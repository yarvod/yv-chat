import { describe, expect, it, vi } from 'vitest'

import { ConversationDecryptLock } from '../app/application/messaging/conversation-decrypt-lock'
import { ConversationHistory } from '../app/application/messaging/conversation-history'
import {
  MessageProtectionError,
  ProtocolMessageProtection,
} from '../app/application/messaging/message-protection'
import type { ArchivedMessage, MessageArchive } from '../app/application/ports/message-archive'
import type { MessageProtocolAdapter } from '../app/application/ports/message-protocol-adapter'
import type { MessagingGateway } from '../app/application/ports/messaging-gateway'
import type { OpaqueMessage } from '../app/domain/messaging/models'
import { LocalRetentionDrainCursor } from '../app/infrastructure/storage/local-retention-drain-cursor'

const scope = 'device:alice:device-alice'
const conversationId = 'direct-ordering'

function message(sequence: number, epoch = 1): OpaqueMessage {
  return {
    messageId: `message-${sequence}`,
    clientMessageId: `client-${sequence}`,
    conversationId,
    senderUserId: 'user-bob',
    senderDeviceId: 'device-bob',
    protocolVersion: 2,
    cryptoGenerationId: `generation-${epoch}`,
    cryptoEpoch: epoch,
    sequence,
    createdAt: '2026-11-28T12:00:00Z',
    expiresAt: '2027-11-28T12:00:00Z',
    ciphertextBase64: 'AQID',
    deletionReason: null,
    deletedAt: null,
  }
}

function sequenceOf(clientMessageId: string): number {
  return Number(clientMessageId.slice('client-'.length))
}

function memoryArchive(initial: readonly ArchivedMessage[] = []) {
  const records = new Map<string, ArchivedMessage>()
  const key = (owner: string, item: ArchivedMessage) => `${owner}:${item.conversationId}:${item.sequence}`
  for (const item of initial) records.set(key(scope, item), item)
  const list = (owner: string, conversation: string) => [...records.entries()]
    .filter(([entryKey, item]) => entryKey.startsWith(`${owner}:`) && item.conversationId === conversation)
    .map(([, item]) => item)
    .sort((left, right) => left.sequence - right.sequence)
  const archive = {
    loadLatest: vi.fn(async (owner: string, conversation: string, limit: number) => (
      list(owner, conversation).slice(-limit)
    )),
    loadBefore: vi.fn(async (owner: string, conversation: string, before: number, limit: number) => (
      list(owner, conversation).filter(item => item.sequence < before).slice(-limit)
    )),
    loadAfter: vi.fn(async (owner: string, conversation: string, after: number, limit: number) => (
      list(owner, conversation).filter(item => item.sequence > after).slice(0, limit)
    )),
    put: vi.fn(async (owner: string, _conversation: string, messages: readonly ArchivedMessage[]) => {
      for (const item of messages) {
        const existing = records.get(key(owner, item))
        records.set(key(owner, item), item.localPlaintext === undefined && existing?.localPlaintext
          ? { ...item, localPlaintext: existing.localPlaintext }
          : item)
      }
    }),
    close: vi.fn(),
  } satisfies MessageArchive
  return { records, archive }
}

function serverGateway(retained: () => readonly OpaqueMessage[]) {
  const listMessages = vi.fn(async (_conversation: string, afterSequence = 0) => (
    retained().filter(item => item.sequence > afterSequence).slice(0, 100)
  ))
  const listMessageHistory = vi.fn(async (_conversation: string, before?: number, limit = 100) => {
    const older = retained().filter(item => before === undefined || item.sequence < before)
    const messages = older.slice(-limit)
    return {
      messages,
      hasMore: older.length > messages.length,
      oldestSequence: messages[0]?.sequence ?? null,
      newestSequence: messages.at(-1)?.sequence ?? null,
    }
  })
  return {
    listMessages,
    listMessageHistory,
    gateway: { listMessages, listMessageHistory } as unknown as MessagingGateway,
  }
}

function recordingAdapter(fail: (sequence: number) => boolean = () => false) {
  const decrypted: number[] = []
  const unprotectText = vi.fn<MessageProtocolAdapter['unprotectText']>(async (input) => {
    const sequence = sequenceOf(input.clientMessageId)
    if (fail(sequence)) throw new MessageProtectionError('provider-unavailable')
    decrypted.push(sequence)
    return JSON.stringify({ text: `message ${sequence}`, attachments: [] })
  })
  const adapter: MessageProtocolAdapter = {
    protocolVersion: 2,
    secure: true,
    label: 'test MLS',
    protectText: vi.fn(),
    unprotectText,
  }
  return { adapter, decrypted, unprotectText }
}

function memoryStorage() {
  const values = new Map<string, string>()
  return {
    getItem: (name: string) => values.get(name) ?? null,
    setItem: (name: string, value: string) => { values.set(name, value) },
  }
}

describe('incremental retention drain', () => {
  it('starts the next epoch drain after the persisted contiguous cursor', async () => {
    let retained = [1, 2, 3].map(sequence => message(sequence))
    const server = serverGateway(() => retained)
    const { archive } = memoryArchive()
    const mls = recordingAdapter()
    const drainCursor = new LocalRetentionDrainCursor(memoryStorage())
    const history = new ConversationHistory(
      scope, server.gateway, archive, new ProtocolMessageProtection([mls.adapter]),
      undefined, undefined, { drainCursor },
    )

    await history.cacheRetainedBeforeEpochAdvance(conversationId)
    expect(mls.decrypted).toEqual([1, 2, 3])
    expect(drainCursor.load(scope, conversationId)).toBe(3)

    retained = [...retained, message(4), message(5)]
    await history.cacheRetainedBeforeEpochAdvance(conversationId)

    expect(server.listMessages.mock.calls.at(-1)?.[1]).toBe(3)
    expect(mls.decrypted).toEqual([1, 2, 3, 4, 5])
    expect(drainCursor.load(scope, conversationId)).toBe(5)
  })

  it('keeps the cursor before a failure that a later epoch advance can still heal', async () => {
    const retained = [message(1, 1), message(2, 2), message(3, 2)]
    const server = serverGateway(() => retained)
    const { archive } = memoryArchive()
    let futureEpochAvailable = false
    const mls = recordingAdapter(sequence => sequence > 1 && !futureEpochAvailable)
    const drainCursor = new LocalRetentionDrainCursor(memoryStorage())
    const history = new ConversationHistory(
      scope, server.gateway, archive, new ProtocolMessageProtection([mls.adapter]),
      undefined, undefined, { drainCursor },
    )

    await history.cacheRetainedBeforeEpochAdvance(conversationId)
    expect(drainCursor.load(scope, conversationId)).toBe(1)

    futureEpochAvailable = true
    await history.cacheRetainedBeforeEpochAdvance(conversationId)

    expect(server.listMessages.mock.calls.at(-1)?.[1]).toBe(1)
    expect(mls.decrypted).toEqual([1, 2, 3])
    expect(drainCursor.load(scope, conversationId)).toBe(3)
  })

  it('skips a failure proven permanent by a later decrypt of the same epoch', async () => {
    const retained = [message(1, 1), message(2, 1)]
    const server = serverGateway(() => retained)
    const { archive } = memoryArchive()
    const mls = recordingAdapter(sequence => sequence === 1)
    const drainCursor = new LocalRetentionDrainCursor(memoryStorage())
    const history = new ConversationHistory(
      scope, server.gateway, archive, new ProtocolMessageProtection([mls.adapter]),
      undefined, undefined, { drainCursor },
    )

    await history.cacheRetainedBeforeEpochAdvance(conversationId)
    expect(drainCursor.load(scope, conversationId)).toBe(2)
    mls.unprotectText.mockClear()

    await history.cacheRetainedBeforeEpochAdvance(conversationId)
    expect(server.listMessages.mock.calls.at(-1)?.[1]).toBe(2)
    expect(mls.unprotectText).not.toHaveBeenCalled()
  })

  it('does not decrypt or rewrite records already archived with local content', async () => {
    const retained = [1, 2, 3].map(sequence => message(sequence))
    const server = serverGateway(() => retained)
    const { archive } = memoryArchive([
      { ...message(1), localPlaintext: 'one' },
      { ...message(2), localPlaintext: 'two' },
    ])
    const mls = recordingAdapter()
    const history = new ConversationHistory(
      scope, server.gateway, archive, new ProtocolMessageProtection([mls.adapter]),
    )

    await history.cacheRetainedBeforeEpochAdvance(conversationId)

    expect(mls.decrypted).toEqual([3])
    expect(archive.put).toHaveBeenCalledOnce()
    const written = archive.put.mock.calls[0]![2]
    expect(written.map(item => item.sequence)).toEqual([3])
    expect(written[0]!.localPlaintext).toContain('message 3')
  })
})

describe('sender-ordered decryption', () => {
  it('fills an unseen gap forward before decrypting the latest authoritative page', async () => {
    const retained = Array.from({ length: 202 }, (_, index) => message(index + 1))
    const server = serverGateway(() => retained)
    const { archive } = memoryArchive([
      { ...message(1), localPlaintext: JSON.stringify({ text: 'one', attachments: [] }) },
      { ...message(2), localPlaintext: JSON.stringify({ text: 'two', attachments: [] }) },
    ])
    const mls = recordingAdapter()
    const history = new ConversationHistory(
      scope, server.gateway, archive, new ProtocolMessageProtection([mls.adapter]),
    )

    const window = await history.loadLatest(conversationId)

    expect(mls.decrypted).toEqual(Array.from({ length: 200 }, (_, index) => index + 3))
    expect(window.messages.at(-1)?.sequence).toBe(202)
    expect(window.messages.at(-1)?.contentState).toBe('available')
  })

  it('serializes decrypt passes of one conversation across history instances', async () => {
    const retained = [1, 2, 3].map(sequence => message(sequence))
    const server = serverGateway(() => retained)
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => { release = resolve })
    const order: number[] = []
    const adapter: MessageProtocolAdapter = {
      protocolVersion: 2,
      secure: true,
      label: 'test MLS',
      protectText: vi.fn(),
      unprotectText: async (input) => {
        const sequence = sequenceOf(input.clientMessageId)
        order.push(sequence)
        if (sequence === 1) await gate
        return JSON.stringify({ text: `message ${sequence}`, attachments: [] })
      },
    }
    const protection = new ProtocolMessageProtection([adapter])
    const decryptLock = new ConversationDecryptLock()
    const drainer = new ConversationHistory(
      scope, server.gateway, memoryArchive().archive, protection,
      undefined, undefined, { decryptLock },
    )
    const messenger = new ConversationHistory(
      scope, server.gateway, memoryArchive([message(10), message(11)]).archive, protection,
      undefined, undefined, { decryptLock },
    )

    const drain = drainer.cacheRetainedBeforeEpochAdvance(conversationId)
    await vi.waitFor(() => expect(order).toEqual([1]))
    const cached = messenger.loadCachedLatest(conversationId)
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(order).toEqual([1])

    release()
    await Promise.all([drain, cached])
    expect(order).toEqual([1, 2, 3, 10, 11])
  })

  it('does not retry a failed MLS decrypt while preparing the timeline', async () => {
    const mls = recordingAdapter(() => true)
    const history = new ConversationHistory(
      scope,
      serverGateway(() => []).gateway,
      memoryArchive([message(1)]).archive,
      new ProtocolMessageProtection([mls.adapter]),
    )

    const window = await history.loadCachedLatest(conversationId)

    expect(mls.unprotectText).toHaveBeenCalledOnce()
    expect(window?.messages[0]).toMatchObject({
      contentState: 'unavailable',
      displayBody: 'Защищённое сообщение недоступно на этом устройстве.',
    })
  })
})
