import type { ArchivedMessage, MessageArchive } from '../ports/message-archive'
import type { MessagingGateway } from '../ports/messaging-gateway'
import type { RetentionDrainCursor } from '../ports/retention-drain-cursor'
import { ConversationDecryptLock } from './conversation-decrypt-lock'
import type { OpaqueMessage } from '../../domain/messaging/models'
import type { ProtocolMessageProtection } from './message-protection'
import { prepareTimelineMessage, type TimelineMessage } from './timeline-message'
import { RecoverLegacyMessageArchive } from './recover-legacy-message-archive'
import type { DirectAttachmentSecrets } from './direct-message-content'
import {
  conversationMediaItems,
  type ConversationMediaIndex,
} from './conversation-media'

const HISTORY_PAGE_SIZE = 100
const MAX_TIMELINE_MESSAGES = 300
const ANCHOR_BEFORE_LIMIT = 50
const ANCHOR_AFTER_LIMIT = 50
const MAX_SEARCH_MESSAGES = 2_000
const MAX_SEARCH_RESULTS = 100
const MAX_MEDIA_INDEX_MESSAGES = 2_000
const MAX_RETENTION_DRAIN_PAGES = 1_000
const MAX_GAP_FILL_PAGES = 10

export interface ConversationHistoryWindow {
  messages: TimelineMessage[]
  hasMore: boolean
  hasNewer: boolean
}

type HistoryListener = (window: ConversationHistoryWindow) => void

/**
 * Runtime-wide coordination shared by every history instance of one device
 * scope: the messenger's own history and the epoch drainer used by layout-level
 * reconciliation must serialize MLS processing and share drain progress.
 */
export interface ConversationHistoryCoordination {
  readonly decryptLock?: ConversationDecryptLock
  readonly drainCursor?: RetentionDrainCursor
}

type ArchiveProcessingState = 'processed' | 'decrypted' | 'failed'

interface ArchiveProcessingOutcome {
  readonly sequence: number
  readonly epoch: number | null
  readonly state: ArchiveProcessingState
}

class InMemoryRetentionDrainCursor implements RetentionDrainCursor {
  private readonly values = new Map<string, number>()

  load(storageScope: string, conversationId: string): number {
    return this.values.get(`${storageScope}:${conversationId}`) ?? 0
  }

  save(storageScope: string, conversationId: string, processedThrough: number): void {
    const key = `${storageScope}:${conversationId}`
    this.values.set(key, Math.max(this.values.get(key) ?? 0, processedThrough))
  }
}

function sameEnvelope(left: ArchivedMessage, right: ArchivedMessage): boolean {
  return left.messageId === right.messageId
    && left.clientMessageId === right.clientMessageId
    && left.conversationId === right.conversationId
    && left.senderUserId === right.senderUserId
    && left.senderDeviceId === right.senderDeviceId
    && left.protocolVersion === right.protocolVersion
    && left.cryptoGenerationId === right.cryptoGenerationId
    && left.cryptoEpoch === right.cryptoEpoch
    && left.sequence === right.sequence
    && left.createdAt === right.createdAt
    && left.expiresAt === right.expiresAt
    && left.ciphertextBase64 === right.ciphertextBase64
    && left.deletionReason === right.deletionReason
    && left.deletedAt === right.deletedAt
}

/**
 * Largest sequence such that every outcome up to it no longer needs draining.
 * A failed decrypt is skipped only when a later message of the same or a newer
 * epoch was decrypted by this device's MLS state in the same pass: the local
 * group was then already past that epoch, so the failure cannot heal (missing
 * pre-enrollment or consumed keys). Other failures may be a future epoch or a
 * transient Worker/storage problem and keep the cursor before them.
 */
function contiguousProcessedThrough(
  start: number,
  outcomes: readonly ArchiveProcessingOutcome[],
): number {
  const laterDecryptedEpoch: number[] = new Array<number>(outcomes.length + 1)
  laterDecryptedEpoch[outcomes.length] = Number.NEGATIVE_INFINITY
  for (let index = outcomes.length - 1; index >= 0; index -= 1) {
    const outcome = outcomes[index]!
    laterDecryptedEpoch[index] = Math.max(
      laterDecryptedEpoch[index + 1]!,
      outcome.state === 'decrypted' && outcome.epoch !== null
        ? outcome.epoch
        : Number.NEGATIVE_INFINITY,
    )
  }
  let processedThrough = start
  for (let index = 0; index < outcomes.length; index += 1) {
    const outcome = outcomes[index]!
    if (
      outcome.state === 'failed'
      && (outcome.epoch === null || laterDecryptedEpoch[index + 1]! < outcome.epoch)
    ) break
    processedThrough = outcome.sequence
  }
  return processedThrough
}

function sortMessages(messages: readonly TimelineMessage[]): TimelineMessage[] {
  return [...messages].sort((left, right) => left.sequence - right.sequence)
}

function mergeById(
  current: readonly TimelineMessage[],
  incoming: readonly TimelineMessage[],
): TimelineMessage[] {
  const known = new Map(current.map(item => [item.messageId, item]))
  for (const item of incoming) known.set(item.messageId, item)
  return sortMessages([...known.values()])
}

export class ConversationHistory {
  private archiveAvailable = true
  private readonly decryptLock: ConversationDecryptLock
  private readonly drainCursor: RetentionDrainCursor

  constructor(
    private readonly ownerUserId: string,
    private readonly gateway: MessagingGateway,
    private readonly archive: MessageArchive,
    private readonly protection: ProtocolMessageProtection,
    private readonly directSecrets?: DirectAttachmentSecrets,
    private readonly legacyOwnerUserId?: string,
    coordination: ConversationHistoryCoordination = {},
  ) {
    this.decryptLock = coordination.decryptLock ?? new ConversationDecryptLock()
    this.drainCursor = coordination.drainCursor ?? new InMemoryRetentionDrainCursor()
  }

  get archiveStatus(): 'ready' | 'unavailable' {
    return this.archiveAvailable ? 'ready' : 'unavailable'
  }

  async retryUnavailable(messages: readonly TimelineMessage[]): Promise<TimelineMessage[]> {
    return await this.prepare(messages.filter(message => message.contentState === 'unavailable'))
  }

  /**
   * Cache every still-retained message while the local MLS group is still on
   * its current epoch.  The forward endpoint is intentional: processing the
   * sender ratchet in authoritative sequence order avoids turning a backwards
   * history pagination request into artificial out-of-order delivery.
   *
   * The pass starts after the persisted contiguous drain cursor, skips records
   * whose archived copy already has local content and rewrites only changed
   * envelopes, so repeated epoch advances do not re-read the whole retention.
   */
  async cacheRetainedBeforeEpochAdvance(conversationId: string): Promise<void> {
    await this.decryptLock.run(conversationId, async () => {
      const start = this.drainCursor.load(this.ownerUserId, conversationId)
      const outcomes: ArchiveProcessingOutcome[] = []
      try {
        let afterSequence = start
        for (let pageNumber = 0; pageNumber < MAX_RETENTION_DRAIN_PAGES; pageNumber += 1) {
          const messages = await this.gateway.listMessages(conversationId, afterSequence)
          if (messages.length === 0) return
          const ordered = [...messages].sort((left, right) => left.sequence - right.sequence)
          const nextSequence = ordered.at(-1)?.sequence ?? afterSequence
          if (nextSequence <= afterSequence) {
            throw new TypeError('message retention drain did not advance')
          }
          outcomes.push(...await this.processForArchive(conversationId, ordered))
          if (messages.length < HISTORY_PAGE_SIZE) return
          afterSequence = nextSequence
        }
        throw new TypeError('message retention drain exceeded its safety bound')
      } finally {
        const processedThrough = contiguousProcessedThrough(start, outcomes)
        if (processedThrough > start) {
          this.drainCursor.save(this.ownerUserId, conversationId, processedThrough)
        }
      }
    })
  }

  async loadCachedLatest(conversationId: string): Promise<ConversationHistoryWindow | null> {
    const cached = await this.readLatest(conversationId)
    if (cached.length === 0) return null
    return {
      messages: this.latestWindow(await this.prepare(cached)),
      hasMore: cached.length === HISTORY_PAGE_SIZE,
      hasNewer: false,
    }
  }

  async loadCachedEndingAtSequence(
    conversationId: string,
    sequence: number,
  ): Promise<ConversationHistoryWindow | null> {
    if (!Number.isSafeInteger(sequence) || sequence <= 0) return null
    const beforeSequence = sequence === Number.MAX_SAFE_INTEGER ? sequence : sequence + 1
    const [cachedBefore, cachedAfter] = await Promise.all([
      this.readBefore(conversationId, beforeSequence, ANCHOR_BEFORE_LIMIT),
      this.readAfter(conversationId, sequence, ANCHOR_AFTER_LIMIT + 1),
    ])
    if (!cachedBefore.some(message => message.sequence === sequence)) return null
    return {
      messages: this.latestWindow(await this.prepare([
        ...cachedBefore,
        ...cachedAfter.slice(0, ANCHOR_AFTER_LIMIT),
      ])),
      hasMore: cachedBefore.length === ANCHOR_BEFORE_LIMIT,
      hasNewer: cachedAfter.length > ANCHOR_AFTER_LIMIT,
    }
  }

  async loadLatest(
    conversationId: string,
    onCached?: HistoryListener,
  ): Promise<ConversationHistoryWindow> {
    const cached = await this.readLatest(conversationId)
    const cachedPrepared = cached.length > 0 ? await this.prepare(cached) : []
    if (cached.length > 0) {
      onCached?.({
        messages: this.latestWindow(cachedPrepared),
        hasMore: cached.length === HISTORY_PAGE_SIZE,
        hasNewer: false,
      })
    }
    const page = await this.gateway.listMessageHistory(
      conversationId,
      undefined,
      HISTORY_PAGE_SIZE,
    )
    await this.persist(conversationId, page.messages)
    const authoritativePrepared = await this.prepareAfterGap(
      conversationId,
      page.messages,
      cachedPrepared,
      cached.at(-1)?.sequence ?? 0,
    )
    return {
      // A synchronized device may intentionally retain encrypted local history
      // beyond the server window. Reconciliation adds/replaces authoritative
      // rows without treating their absence from the current server page as a
      // deletion; explicit tombstones remain authoritative by stable message ID.
      messages: this.latestWindow(mergeById(cachedPrepared, authoritativePrepared)),
      hasMore: page.hasMore || cached.length === HISTORY_PAGE_SIZE,
      hasNewer: false,
    }
  }

  async loadBefore(
    conversationId: string,
    beforeSequence: number,
    current: readonly TimelineMessage[],
    alreadyHasNewer: boolean,
    onCachedFallback?: HistoryListener,
  ): Promise<ConversationHistoryWindow> {
    try {
      const page = await this.gateway.listMessageHistory(
        conversationId,
        beforeSequence,
        HISTORY_PAGE_SIZE,
      )
      await this.persist(conversationId, page.messages)
      if (page.messages.length > 0) {
        return this.mergeOlder(
          current,
          await this.prepare(page.messages, current),
          page.hasMore,
          alreadyHasNewer,
        )
      }
      const cached = await this.readBefore(conversationId, beforeSequence)
      return this.mergeOlder(
        current,
        await this.prepare(cached),
        cached.length === HISTORY_PAGE_SIZE,
        alreadyHasNewer,
      )
    } catch (error) {
      const cached = await this.readBefore(conversationId, beforeSequence)
      if (cached.length > 0) {
        onCachedFallback?.(this.mergeOlder(
          current,
          await this.prepare(cached),
          cached.length === HISTORY_PAGE_SIZE,
          alreadyHasNewer,
        ))
      }
      throw error
    }
  }

  async loadForward(
    conversationId: string,
    current: readonly TimelineMessage[],
    alreadyHasMore: boolean,
  ): Promise<ConversationHistoryWindow> {
    let messages = [...current]
    let hasMore = alreadyHasMore
    let afterSequence = messages.at(-1)?.sequence ?? 0
    for (let pageNumber = 0; pageNumber < 10; pageNumber += 1) {
      const incoming = await this.gateway.listMessages(conversationId, afterSequence)
      await this.persist(conversationId, incoming)
      const merged = mergeById(messages, await this.prepare(incoming, messages))
      hasMore ||= merged.length > MAX_TIMELINE_MESSAGES
      messages = merged.slice(-MAX_TIMELINE_MESSAGES)
      if (incoming.length < HISTORY_PAGE_SIZE) {
        return { messages, hasMore, hasNewer: false }
      }
      afterSequence = incoming.at(-1)?.sequence ?? afterSequence
    }
    return this.loadLatest(conversationId)
  }

  async loadEndingAtSequence(
    conversationId: string,
    sequence: number,
    onCached?: HistoryListener,
  ): Promise<ConversationHistoryWindow> {
    if (!Number.isSafeInteger(sequence) || sequence <= 0) return this.loadLatest(conversationId)
    const beforeSequence = sequence === Number.MAX_SAFE_INTEGER ? sequence : sequence + 1
    const [cachedBefore, cachedAfter] = await Promise.all([
      this.readBefore(conversationId, beforeSequence, ANCHOR_BEFORE_LIMIT),
      this.readAfter(conversationId, sequence, ANCHOR_AFTER_LIMIT + 1),
    ])
    const cachedOpaque = [
      ...cachedBefore,
      ...cachedAfter.slice(0, ANCHOR_AFTER_LIMIT),
    ]
    const cachedPrepared = cachedBefore.some(message => message.sequence === sequence)
      ? await this.prepare(cachedOpaque)
      : []
    const cachedWindow = cachedPrepared.length > 0
      ? {
          messages: this.latestWindow(cachedPrepared),
          hasMore: cachedBefore.length === ANCHOR_BEFORE_LIMIT,
          hasNewer: cachedAfter.length > ANCHOR_AFTER_LIMIT,
        }
      : null
    if (cachedWindow) onCached?.(cachedWindow)
    try {
      const [page, newer] = await Promise.all([
        this.gateway.listMessageHistory(
          conversationId,
          beforeSequence,
          ANCHOR_BEFORE_LIMIT,
        ),
        this.gateway.listMessages(conversationId, sequence),
      ])
      const opaque = [...page.messages, ...newer.slice(0, ANCHOR_AFTER_LIMIT)]
      await this.persist(conversationId, opaque)
      if (page.messages.some(message => message.sequence === sequence)) {
        return {
          messages: this.latestWindow(await this.prepareAfterGap(
            conversationId,
            opaque,
            cachedPrepared,
            cachedAfter.at(-1)?.sequence ?? cachedBefore.at(-1)?.sequence ?? 0,
          )),
          hasMore: page.hasMore,
          hasNewer: newer.length > ANCHOR_AFTER_LIMIT,
        }
      }
    } catch {
      // The encrypted local archive remains a valid device-local fallback.
    }
    if (cachedWindow) return cachedWindow
    const latestCached = await this.readLatest(conversationId)
    if (latestCached.length > 0) {
      return {
        messages: this.latestWindow(await this.prepare(latestCached)),
        hasMore: latestCached.length === HISTORY_PAGE_SIZE,
        hasNewer: false,
      }
    }
    return this.loadLatest(conversationId)
  }

  async loadMessageWindow(
    conversationId: string,
    messageId: string,
  ): Promise<ConversationHistoryWindow> {
    // Read the local tail before persisting the authoritative window.
    const archivedThrough = await this.latestArchivedSequence(conversationId)
    const target = await this.gateway.getMessage(conversationId, messageId)
    const [before, newer] = await Promise.all([
      this.gateway.listMessageHistory(
        conversationId,
        target.sequence,
        ANCHOR_BEFORE_LIMIT - 1,
      ),
      this.gateway.listMessages(conversationId, target.sequence),
    ])
    const opaque = [
      ...before.messages,
      target,
      ...newer.slice(0, ANCHOR_AFTER_LIMIT),
    ]
    await this.persist(conversationId, opaque)
    return {
      messages: this.latestWindow(await this.prepareAfterGap(
        conversationId,
        opaque,
        [],
        archivedThrough,
      )),
      hasMore: before.hasMore,
      hasNewer: newer.length > ANCHOR_AFTER_LIMIT,
    }
  }

  async fetchTombstone(conversationId: string, messageId: string): Promise<TimelineMessage> {
    const tombstone = await this.gateway.getMessage(conversationId, messageId)
    await this.persist(conversationId, [tombstone])
    return prepareTimelineMessage(tombstone, this.protection, this.directSecrets)
  }

  async search(conversationId: string, query: string): Promise<TimelineMessage[]> {
    const normalized = query.trim().toLocaleLowerCase('ru-RU')
    if (!normalized || normalized.length > 100) return []
    const opaque = new Map<string, OpaqueMessage>()
    let beforeSequence: number | undefined
    for (let pageNumber = 0; pageNumber < MAX_SEARCH_MESSAGES / HISTORY_PAGE_SIZE; pageNumber += 1) {
      const page = await this.gateway.listMessageHistory(
        conversationId,
        beforeSequence,
        HISTORY_PAGE_SIZE,
      )
      for (const message of page.messages) opaque.set(message.messageId, message)
      await this.persist(conversationId, page.messages)
      if (!page.hasMore || page.oldestSequence === null) break
      beforeSequence = page.oldestSequence
    }
    const prepared = await this.prepare(
      [...opaque.values()].sort((left, right) => left.sequence - right.sequence),
    )
    return prepared.filter(message => (
      message.contentState === 'available'
      && message.displayBody?.toLocaleLowerCase('ru-RU').includes(normalized)
    )).slice(-MAX_SEARCH_RESULTS)
  }

  async listMedia(conversationId: string): Promise<ConversationMediaIndex> {
    const cached = await this.readCachedIndex(conversationId, MAX_MEDIA_INDEX_MESSAGES)
    const cachedById = new Map(cached.messages.map(message => [message.messageId, message]))
    const authoritative = new Map<string, ArchivedMessage>()
    let beforeSequence: number | undefined
    let truncated = false
    try {
      for (let pageNumber = 0; pageNumber < MAX_MEDIA_INDEX_MESSAGES / HISTORY_PAGE_SIZE; pageNumber += 1) {
        const page = await this.gateway.listMessageHistory(
          conversationId,
          beforeSequence,
          HISTORY_PAGE_SIZE,
        )
        await this.persist(conversationId, page.messages)
        for (const message of page.messages) {
          const localPlaintext = cachedById.get(message.messageId)?.localPlaintext
          authoritative.set(message.messageId, {
            ...message,
            ...(localPlaintext === undefined ? {} : { localPlaintext }),
          })
        }
        if (!page.hasMore || page.oldestSequence === null) break
        if (page.oldestSequence === beforeSequence) {
          throw new TypeError('message media index did not advance')
        }
        beforeSequence = page.oldestSequence
        truncated = pageNumber + 1 === MAX_MEDIA_INDEX_MESSAGES / HISTORY_PAGE_SIZE
      }
    } catch (error) {
      if (cached.messages.length === 0) throw error
      const prepared = await this.prepare(cached.messages)
      return {
        items: conversationMediaItems(prepared),
        truncated: cached.truncated,
      }
    }
    const prepared = await this.prepare(
      [...authoritative.values()].sort((left, right) => left.sequence - right.sequence),
    )
    return { items: conversationMediaItems(prepared), truncated }
  }

  async acceptAuthoritativeOutgoing(
    message: OpaqueMessage,
    localPlaintext: string | undefined,
    current: readonly TimelineMessage[],
    hasMore: boolean,
    hasNewer: boolean,
  ): Promise<ConversationHistoryWindow> {
    const archived: ArchivedMessage = {
      ...message,
      ...(localPlaintext ? { localPlaintext } : {}),
    }
    await this.persist(message.conversationId, [archived])
    if (hasNewer) return { messages: [...current], hasMore, hasNewer }
    const merged = mergeById(current, [await prepareTimelineMessage(
      archived,
      this.protection,
      this.directSecrets,
    )])
    return {
      messages: this.latestWindow(merged),
      hasMore: hasMore || merged.length > MAX_TIMELINE_MESSAGES,
      hasNewer: false,
    }
  }

  async persist(conversationId: string, messages: readonly ArchivedMessage[]): Promise<void> {
    if (messages.length === 0) return
    try {
      await this.archive.put(this.ownerUserId, conversationId, messages)
      this.archiveAvailable = true
    } catch {
      this.markArchiveUnavailable()
    }
  }

  private async readLatest(conversationId: string): Promise<ArchivedMessage[]> {
    const legacyOwner = this.legacyOwnerUserId
    try {
      const messages = await this.archive.loadLatest(
        this.ownerUserId,
        conversationId,
        HISTORY_PAGE_SIZE,
      )
      this.archiveAvailable = true
      if (!legacyOwner) return messages
      const recovered = await this.recoverLegacy(
        conversationId, messages,
        () => this.archive.loadLatest(legacyOwner, conversationId, HISTORY_PAGE_SIZE),
      )
      return recovered.slice(-HISTORY_PAGE_SIZE)
    } catch {
      this.markArchiveUnavailable()
      return []
    }
  }

  private async readBefore(
    conversationId: string,
    beforeSequence: number,
    limit: number = HISTORY_PAGE_SIZE,
  ): Promise<ArchivedMessage[]> {
    const legacyOwner = this.legacyOwnerUserId
    try {
      const messages = await this.archive.loadBefore(
        this.ownerUserId,
        conversationId,
        beforeSequence,
        limit,
      )
      this.archiveAvailable = true
      if (!legacyOwner) return messages
      const recovered = await this.recoverLegacy(
        conversationId, messages,
        () => this.archive.loadBefore(legacyOwner, conversationId, beforeSequence, limit),
      )
      return recovered.slice(-limit)
    } catch {
      this.markArchiveUnavailable()
      return []
    }
  }

  private async readAfter(
    conversationId: string,
    afterSequence: number,
    limit: number,
  ): Promise<ArchivedMessage[]> {
    const legacyOwner = this.legacyOwnerUserId
    try {
      const messages = await this.archive.loadAfter(
        this.ownerUserId,
        conversationId,
        afterSequence,
        limit,
      )
      this.archiveAvailable = true
      if (!legacyOwner) return messages
      const recovered = await this.recoverLegacy(
        conversationId, messages,
        () => this.archive.loadAfter(legacyOwner, conversationId, afterSequence, limit),
      )
      return recovered.slice(0, limit)
    } catch {
      this.markArchiveUnavailable()
      return []
    }
  }

  private async recoverLegacy(
    conversationId: string,
    scoped: ArchivedMessage[],
    loadLegacy: () => Promise<ArchivedMessage[]>,
  ): Promise<ArchivedMessage[]> {
    try {
      const legacy = await loadLegacy()
      return await new RecoverLegacyMessageArchive(this.archive, this.protection)
        .execute(this.ownerUserId, conversationId, scoped, legacy)
    } catch {
      // A damaged legacy cache must not hide the current device's history.
      return scoped
    }
  }

  private async readCachedIndex(
    conversationId: string,
    limit: number,
  ): Promise<{ messages: ArchivedMessage[], truncated: boolean }> {
    const messages = new Map<string, ArchivedMessage>()
    let page = await this.readLatest(conversationId)
    let truncated = false
    while (page.length > 0 && messages.size < limit) {
      for (const message of page) messages.set(message.messageId, message)
      const oldestSequence = page[0]?.sequence
      if (page.length < HISTORY_PAGE_SIZE || oldestSequence === undefined) break
      if (messages.size >= limit) {
        truncated = true
        break
      }
      page = await this.readBefore(
        conversationId,
        oldestSequence,
        Math.min(HISTORY_PAGE_SIZE, limit - messages.size),
      )
    }
    return {
      messages: [...messages.values()].sort((left, right) => left.sequence - right.sequence),
      truncated,
    }
  }

  /**
   * Before decrypting an authoritative window, process unseen messages between
   * the device's last locally known sequence and the window in sender order.
   * Decrypting the window first would advance sender ratchets past the gap.
   */
  private async prepareAfterGap(
    conversationId: string,
    messages: readonly ArchivedMessage[],
    reusable: readonly TimelineMessage[],
    archivedThrough: number,
  ): Promise<TimelineMessage[]> {
    if (messages.length === 0) return []
    return await this.decryptLock.run(conversationId, async () => {
      const windowStart = Math.min(...messages.map(message => message.sequence))
      const processedThrough = Math.max(
        archivedThrough,
        this.drainCursor.load(this.ownerUserId, conversationId),
      )
      if (processedThrough > 0 && windowStart > processedThrough + 1) {
        await this.fillGapUnlocked(conversationId, processedThrough, windowStart)
      }
      return await this.prepareUnlocked(messages, reusable)
    })
  }

  private async fillGapUnlocked(
    conversationId: string,
    processedThrough: number,
    windowStart: number,
  ): Promise<void> {
    let afterSequence = processedThrough
    try {
      for (let pageNumber = 0; pageNumber < MAX_GAP_FILL_PAGES; pageNumber += 1) {
        const messages = await this.gateway.listMessages(conversationId, afterSequence)
        const gap = [...messages]
          .filter(message => message.sequence > afterSequence && message.sequence < windowStart)
          .sort((left, right) => left.sequence - right.sequence)
        if (gap.length === 0) return
        await this.processForArchive(conversationId, gap)
        const nextSequence = gap.at(-1)!.sequence
        if (messages.length < HISTORY_PAGE_SIZE || nextSequence >= windowStart - 1) return
        afterSequence = nextSequence
      }
    } catch {
      // The authoritative window stays usable; skipped gap messages are
      // retried by the next drain or older-page load.
    }
  }

  /**
   * Decrypt in ascending order only what has no local content yet and persist
   * new plaintext/changed envelopes. Archived local copies are trusted and not
   * decrypted or rewritten again.
   */
  private async processForArchive(
    conversationId: string,
    ordered: readonly ArchivedMessage[],
  ): Promise<ArchiveProcessingOutcome[]> {
    const archivedById = await this.readArchivedRange(conversationId, ordered)
    const outcomes: ArchiveProcessingOutcome[] = []
    const changed: ArchivedMessage[] = []
    for (const message of ordered) {
      const archived = archivedById.get(message.messageId)
      const envelopeChanged = archived === undefined || !sameEnvelope(archived, message)
      if (
        message.ciphertextBase64 === null
        || message.protocolVersion !== 2
        || archived?.localPlaintext !== undefined
      ) {
        outcomes.push({ sequence: message.sequence, epoch: message.cryptoEpoch, state: 'processed' })
        if (envelopeChanged) changed.push(message)
        continue
      }
      try {
        const content = await this.protection.unprotectText(message.protocolVersion, {
          conversationId: message.conversationId,
          clientMessageId: message.clientMessageId,
          ciphertextBase64: message.ciphertextBase64,
        })
        changed.push({ ...message, localPlaintext: content.plaintext })
        outcomes.push({ sequence: message.sequence, epoch: message.cryptoEpoch, state: 'decrypted' })
      } catch {
        if (envelopeChanged) changed.push(message)
        outcomes.push({ sequence: message.sequence, epoch: message.cryptoEpoch, state: 'failed' })
      }
    }
    await this.persist(conversationId, changed)
    return outcomes
  }

  private async readArchivedRange(
    conversationId: string,
    ordered: readonly ArchivedMessage[],
  ): Promise<Map<string, ArchivedMessage>> {
    const last = ordered.at(-1)?.sequence
    if (last === undefined) return new Map()
    try {
      const archived = await this.archive.loadBefore(
        this.ownerUserId,
        conversationId,
        last === Number.MAX_SAFE_INTEGER ? last : last + 1,
        Math.min(HISTORY_PAGE_SIZE, Math.max(1, ordered.length)),
      )
      this.archiveAvailable = true
      return new Map(archived.map(message => [message.messageId, message]))
    } catch {
      this.markArchiveUnavailable()
      return new Map()
    }
  }

  private async latestArchivedSequence(conversationId: string): Promise<number> {
    try {
      const latest = await this.archive.loadLatest(this.ownerUserId, conversationId, 1)
      this.archiveAvailable = true
      return latest.at(-1)?.sequence ?? 0
    } catch {
      this.markArchiveUnavailable()
      return 0
    }
  }

  private async prepare(
    messages: readonly ArchivedMessage[],
    reusable: readonly TimelineMessage[] = [],
  ): Promise<TimelineMessage[]> {
    const conversationIds = [...new Set(messages.map(message => message.conversationId))]
    if (conversationIds.length === 0) return []
    if (conversationIds.length === 1) {
      return await this.decryptLock.run(
        conversationIds[0]!,
        () => this.prepareUnlocked(messages, reusable),
      )
    }
    const prepared = new Map<string, TimelineMessage>()
    for (const conversationId of conversationIds) {
      const group = messages.filter(message => message.conversationId === conversationId)
      for (const item of await this.decryptLock.run(
        conversationId,
        () => this.prepareUnlocked(group, reusable),
      )) prepared.set(item.messageId, item)
    }
    return messages.flatMap(message => {
      const item = prepared.get(message.messageId)
      return item ? [item] : []
    })
  }

  private async prepareUnlocked(
    messages: readonly ArchivedMessage[],
    reusable: readonly TimelineMessage[] = [],
  ): Promise<TimelineMessage[]> {
    const reusableById = new Map(reusable.map(message => [message.messageId, message]))
    const prepared: TimelineMessage[] = []
    const recoveredForArchive: ArchivedMessage[] = []
    for (const message of messages) {
      const existing = reusableById.get(message.messageId)
      if (
        existing
        && existing.sequence === message.sequence
        && existing.protocolVersion === message.protocolVersion
        && existing.cryptoGenerationId === message.cryptoGenerationId
        && existing.cryptoEpoch === message.cryptoEpoch
        && existing.ciphertextBase64 === message.ciphertextBase64
        && existing.expiresAt === message.expiresAt
        && existing.deletedAt === message.deletedAt
        && existing.deletionReason === message.deletionReason
      ) {
        prepared.push(existing)
        continue
      }
      let recoverable = message
      let decryptFailure: { error: unknown } | null = null
      if (message.ciphertextBase64 !== null && message.localPlaintext === undefined) {
        try {
          const content = await this.protection.unprotectText(message.protocolVersion, {
            conversationId: message.conversationId,
            clientMessageId: message.clientMessageId,
            ciphertextBase64: message.ciphertextBase64,
          })
          recoverable = { ...message, localPlaintext: content.plaintext }
          recoveredForArchive.push(recoverable)
        } catch (error) {
          // Missing/deleted MLS sender keys remain an explicit unavailable gap.
          decryptFailure = { error }
        }
      }
      prepared.push(await prepareTimelineMessage(
        recoverable,
        this.protection,
        this.directSecrets,
        decryptFailure ? { decryptFailure: decryptFailure.error } : {},
      ))
    }
    if (recoveredForArchive.length > 0) {
      try {
        for (let offset = 0; offset < recoveredForArchive.length; offset += HISTORY_PAGE_SIZE) {
          const page = recoveredForArchive.slice(offset, offset + HISTORY_PAGE_SIZE)
          if (page.length > 0) {
            await this.archive.put(this.ownerUserId, page[0]!.conversationId, page)
          }
        }
        this.archiveAvailable = true
      } catch {
        this.markArchiveUnavailable()
      }
    }
    return prepared
  }

  private markArchiveUnavailable(): void {
    this.archiveAvailable = false
    this.archive.close()
  }

  private latestWindow(messages: readonly TimelineMessage[]): TimelineMessage[] {
    return sortMessages(messages).slice(-MAX_TIMELINE_MESSAGES)
  }

  private mergeOlder(
    current: readonly TimelineMessage[],
    incoming: readonly TimelineMessage[],
    hasMore: boolean,
    alreadyHasNewer: boolean,
  ): ConversationHistoryWindow {
    const merged = mergeById(current, incoming)
    if (merged.length > MAX_TIMELINE_MESSAGES) {
      return {
        messages: merged.slice(0, MAX_TIMELINE_MESSAGES),
        hasMore,
        hasNewer: true,
      }
    }
    return { messages: merged, hasMore, hasNewer: alreadyHasNewer }
  }
}
