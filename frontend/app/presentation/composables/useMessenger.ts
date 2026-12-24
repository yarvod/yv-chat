import { computed, reactive, readonly } from 'vue'

import { ApplicationError } from '../../application/errors'
import { DeviceCryptoError } from '../../application/device-crypto/errors'
import type { DeviceHistorySyncProgress } from '../../application/device-crypto/synchronize-device-history'
import type { ReconcileConversationCryptoResult } from '../../application/conversation-crypto/reconcile-conversation-crypto'
import {
  ConversationHistory,
  type ConversationHistoryWindow,
} from '../../application/messaging/conversation-history'
import { localMessengerScope } from '../../application/messaging/local-messenger-scope'
import type { ConversationDecryptLock } from '../../application/messaging/conversation-decrypt-lock'
import type { RetentionDrainCursor } from '../../application/ports/retention-drain-cursor'
import type { ListConversationReadStates } from '../../application/messaging/list-conversation-read-states'
import type { DeleteMessageForEveryone } from '../../application/messaging/delete-message-for-everyone'
import type { AddGroupMember } from '../../application/conversations/add-group-member'
import type { LeaveGroup } from '../../application/conversations/leave-group'
import type { RemoveGroupMember } from '../../application/conversations/remove-group-member'
import type { RenameGroup } from '../../application/conversations/rename-group'
import type { ListParticipantDeliveryStates } from '../../application/messaging/list-participant-delivery-states'
import type { MarkConversationDelivered } from '../../application/messaging/mark-conversation-delivered'
import type { MarkConversationRead } from '../../application/messaging/mark-conversation-read'
import type { DismissReadNotifications } from '../../application/notifications/dismiss-read-notifications'
import type { ProtocolMessageProtection } from '../../application/messaging/message-protection'
import {
  conversationProtectionLabel as protectionLabelForConversation,
  conversationUsesEndToEndEncryption,
  outgoingProtocolVersion,
} from '../../application/messaging/conversation-message-policy'
import type { TimelineMessage } from '../../application/messaging/timeline-message'
import type { ConversationMediaItem } from '../../application/messaging/conversation-media'
import type { VoiceCallSummary } from '../../domain/calls/voice-call'
import {
  encodeGroupMessageContent,
} from '../../application/messaging/group-message-content'
import type { MessageInteractionContext } from '../../application/messaging/text-message-content'
import type {
  GroupAttachmentSource,
  UploadGroupAttachment,
} from '../../application/messaging/upload-group-attachment'
import type { DownloadGroupAttachment } from '../../application/messaging/download-group-attachment'
import type { UploadDirectAttachment } from '../../application/messaging/upload-direct-attachment'
import {
  encodeDirectMessageContent,
  type DirectMessageAttachment,
  type DirectAttachmentSecrets,
} from '../../application/messaging/direct-message-content'
import type { MessageArchive } from '../../application/ports/message-archive'
import type {
  ConversationViewportAnchor,
  MessengerSnapshot,
  MessengerSnapshotStore,
} from '../../application/ports/messenger-snapshot-store'
import type { MessagingGateway } from '../../application/ports/messaging-gateway'
import type { PageVisibility } from '../../application/ports/page-visibility'
import type { Clock } from '../../application/ports/clock'
import type {
  Conversation,
  ConversationReadState,
  DirectoryUser,
  MessageAttachment,
  MessageReactionSummary,
  MessagePinSummary,
  OpaqueMessage,
  ParticipantDeliveryState,
  SendMessageReceipt,
} from '../../domain/messaging/models'
import type { OutboxMessage } from '../../domain/messaging/outbox'
import {
  useMessageOutbox,
  type MessageOutboxDependencies,
} from './useMessageOutbox'

type MessengerPhase = 'loading' | 'ready' | 'offline' | 'error'
type ConversationCryptoPhase = 'checking' | 'ready' | 'pending' | 'blocked' | 'unavailable'
const MAX_HOT_CONVERSATION_WINDOWS = 12
const TARGET_CONTEXT_MESSAGES = 8

interface MessengerState {
  phase: MessengerPhase
  conversations: Conversation[]
  directory: DirectoryUser[]
  activeConversationId: string | null
  messages: TimelineMessage[]
  historyHasMore: boolean
  historyHasNewer: boolean
  loadingOlder: boolean
  archiveStatus: 'ready' | 'unavailable'
  readStates: ConversationReadState[]
  deliveryStates: ParticipantDeliveryState[]
  viewportAnchors: ConversationViewportAnchor[]
  syncCursor: number
  creating: boolean
  deletingMessageId: string | null
  pinningMessageId: string | null
  groupMutating: boolean
  uploadingAttachment: boolean
  attachmentUploadCompleted: number
  attachmentUploadTotal: number
  attachmentUploadBytesSent: number
  attachmentUploadBytesTotal: number
  reactionSummaries: MessageReactionSummary[]
  messagePins: MessagePinSummary[]
  mediaItems: ConversationMediaItem[]
  mediaLoading: boolean
  mediaTruncated: boolean
  conversationCryptoPhase: ConversationCryptoPhase
  conversationCryptoBlockReason: string | null
  message: string | null
}

export interface MessengerDependencies extends MessageOutboxDependencies {
  gateway: MessagingGateway
  messageArchive: MessageArchive
  messengerSnapshotStore: MessengerSnapshotStore
  messageProtection: ProtocolMessageProtection
  clock: Clock
  listConversationReadStates: ListConversationReadStates
  markConversationRead: MarkConversationRead
  dismissReadNotifications?: Pick<DismissReadNotifications, 'execute'>
  listParticipantDeliveryStates: ListParticipantDeliveryStates
  markConversationDelivered: MarkConversationDelivered
  deleteMessageForEveryone: DeleteMessageForEveryone
  addGroupMember: AddGroupMember
  removeGroupMember: RemoveGroupMember
  renameGroup: RenameGroup
  leaveGroup: LeaveGroup
  pageVisibility: PageVisibility
  uploadGroupAttachment?: UploadGroupAttachment
  uploadDirectAttachment?: UploadDirectAttachment
  downloadGroupAttachment?: DownloadGroupAttachment
  directAttachmentSecrets?: DirectAttachmentSecrets
  initializeDeviceCrypto?: () => Promise<unknown>
  reconcileConversationCrypto?: (
    conversationId: string,
  ) => Promise<ReconcileConversationCryptoResult>
  configureCryptoEpochDrainer?: (
    drainer: (conversationId: string) => Promise<void>,
  ) => void
  invalidateConversationCrypto?: (conversationId: string) => void
  /** Runtime-wide MLS processing lock shared with the layout epoch drainer. */
  conversationDecryptLock?: ConversationDecryptLock
  /** Non-secret persisted progress of the pre-Commit retention drain. */
  retentionDrainCursor?: RetentionDrainCursor
  subscribeDeviceHistorySync?: (
    listener: (progress: DeviceHistorySyncProgress) => void,
  ) => () => void
}

export function useMessenger(
  actorUserId: string,
  actorDeviceId: string,
  onUnauthorized: () => void,
  suppliedDependencies?: MessengerDependencies,
) {
  const storageScope = localMessengerScope(actorUserId, actorDeviceId)
  const dependencies = suppliedDependencies ?? (() => {
    const { $frontend } = useNuxtApp()
    return {
      gateway: $frontend.messagingGateway,
      messageArchive: $frontend.messageArchive,
      messengerSnapshotStore: $frontend.messengerSnapshotStore,
      messageProtection: $frontend.messageProtection,
      clock: $frontend.clock,
      haptics: $frontend.haptics,
      listOutboxMessages: $frontend.listOutboxMessages,
      queueOutgoingMessage: $frontend.queueOutgoingMessage,
      deliverOutboxMessage: $frontend.deliverOutboxMessage,
      acknowledgeOutboxMessage: $frontend.acknowledgeOutboxMessage,
      retryOutboxMessage: $frontend.retryOutboxMessage,
      reprotectOutboxMessage: $frontend.reprotectOutboxMessage,
      conversationDecryptLock: $frontend.conversationDecryptLock,
      retentionDrainCursor: $frontend.retentionDrainCursor,
      listConversationReadStates: $frontend.listConversationReadStates,
      markConversationRead: $frontend.markConversationRead,
      dismissReadNotifications: $frontend.dismissReadNotifications,
      listParticipantDeliveryStates: $frontend.listParticipantDeliveryStates,
      markConversationDelivered: $frontend.markConversationDelivered,
      deleteMessageForEveryone: $frontend.deleteMessageForEveryone,
      addGroupMember: $frontend.addGroupMember,
      removeGroupMember: $frontend.removeGroupMember,
      renameGroup: $frontend.renameGroup,
      leaveGroup: $frontend.leaveGroup,
      pageVisibility: $frontend.pageVisibility,
      uploadGroupAttachment: $frontend.uploadGroupAttachment,
      uploadDirectAttachment: $frontend.uploadDirectAttachment,
      downloadGroupAttachment: $frontend.downloadGroupAttachment,
      directAttachmentSecrets: $frontend.directAttachmentSecrets,
      initializeDeviceCrypto: () => $frontend.deviceCryptoSession.initialize({
        userId: actorUserId,
        deviceId: actorDeviceId,
      }),
      reconcileConversationCrypto: conversationId => (
        $frontend.deviceCryptoSession.reconcileConversation(conversationId)
      ),
      configureCryptoEpochDrainer: drainer => (
        $frontend.deviceCryptoSession.setBeforeEpochAdvance(storageScope, drainer)
      ),
      invalidateConversationCrypto: conversationId => (
        $frontend.deviceCryptoSession.invalidateConversation(conversationId)
      ),
      subscribeDeviceHistorySync: listener => $frontend.deviceHistorySync.subscribe(listener),
    }
  })()
  const {
    gateway,
    messageArchive,
    messengerSnapshotStore,
    messageProtection,
    clock,
    listConversationReadStates,
    markConversationRead,
    listParticipantDeliveryStates,
    markConversationDelivered,
    deleteMessageForEveryone,
    addGroupMember,
    removeGroupMember,
    renameGroup,
    leaveGroup,
    pageVisibility,
    uploadGroupAttachment,
    uploadDirectAttachment,
    downloadGroupAttachment,
    directAttachmentSecrets,
  } = dependencies
  const state = reactive<MessengerState>({
    phase: 'loading',
    conversations: [],
    directory: [],
    activeConversationId: null,
    messages: [],
    historyHasMore: false,
    historyHasNewer: false,
    loadingOlder: false,
    archiveStatus: 'ready',
    readStates: [],
    deliveryStates: [],
    viewportAnchors: [],
    syncCursor: 0,
    creating: false,
    deletingMessageId: null,
    pinningMessageId: null,
    groupMutating: false,
    uploadingAttachment: false,
    attachmentUploadCompleted: 0,
    attachmentUploadTotal: 0,
    attachmentUploadBytesSent: 0,
    attachmentUploadBytesTotal: 0,
    reactionSummaries: [],
    messagePins: [],
    mediaItems: [],
    mediaLoading: false,
    mediaTruncated: false,
    conversationCryptoPhase: 'checking',
    conversationCryptoBlockReason: null,
    message: null,
  })
  const history = new ConversationHistory(
    storageScope,
    gateway,
    messageArchive,
    messageProtection,
    directAttachmentSecrets,
    actorUserId,
    {
      decryptLock: dependencies.conversationDecryptLock,
      drainCursor: dependencies.retentionDrainCursor,
    },
  )
  dependencies.configureCryptoEpochDrainer?.(
    conversationId => history.cacheRetainedBeforeEpochAdvance(conversationId),
  )
  let polling = false
  let mediaLoadRevision = 0
  let snapshotPersistQueue = Promise.resolve()
  const readAdvances = new Map<string, number>()
  const deliveryAdvances = new Map<string, number>()
  const hotHistoryWindows = new Map<string, ConversationHistoryWindow>()
  const importedRevisions = new Map<string, number>()
  let historyImportRefresh = Promise.resolve()

  const unsubscribeDeviceHistorySync = dependencies.subscribeDeviceHistorySync?.(progress => {
    if (
      progress.ownerUserId !== actorUserId
      || progress.currentDeviceId !== actorDeviceId
      || progress.importRevision <= (importedRevisions.get(progress.pairingId) ?? 0)
    ) return
    importedRevisions.set(progress.pairingId, progress.importRevision)
    const active = state.activeConversationId
    if (
      !active
      || state.historyHasNewer
      || !progress.importedConversationIds.includes(active)
    ) return
    historyImportRefresh = historyImportRefresh.then(async () => {
      const cached = await history.loadCachedLatest(active)
      if (cached && state.activeConversationId === active) applyHistoryWindow(cached)
    }).catch(() => undefined)
  }) ?? null

  const activeConversation = computed(() => (
    state.conversations.find(item => item.conversationId === state.activeConversationId) ?? null
  ))
  const outbox = useMessageOutbox(actorUserId, actorDeviceId, dependencies, {
    reconcile: reconcileSent,
    unauthorized: onUnauthorized,
    failed: fail,
  })
  const activeOutgoingMessages = computed(() => outbox.state.messages.filter(message => (
    message.conversationId === state.activeConversationId
  )))
  const activeViewportAnchor = computed(() => state.viewportAnchors.find(anchor => (
    anchor.conversationId === state.activeConversationId
  )) ?? null)
  const conversationProtectionSecure = computed(() => (
    activeConversation.value !== null
    && conversationUsesEndToEndEncryption(activeConversation.value.conversationType)
    && messageProtection.isSecure(outgoingProtocolVersion(activeConversation.value.conversationType))
    && state.conversationCryptoPhase === 'ready'
  ))
  const conversationProtectionLabel = computed(() => {
    const conversation = activeConversation.value
    if (!conversation) return 'Выберите диалог'
    if (!conversationUsesEndToEndEncryption(conversation.conversationType)) {
      return protectionLabelForConversation(conversation.conversationType)
    }
    if (state.conversationCryptoPhase === 'ready') return 'MLS E2EE готово'
    if (state.conversationCryptoPhase === 'pending') return 'Шифрование личного чата обновляется'
    if (state.conversationCryptoPhase === 'blocked') {
      if (state.conversationCryptoBlockReason === 'local_state_lost') {
        return 'Локальные ключи этого личного чата потеряны на устройстве'
      }
      return state.conversationCryptoBlockReason === 'missing_key_package'
        ? 'Не хватает одноразового ключа одного из устройств'
        : state.conversationCryptoBlockReason === 'missing_identity'
          ? 'Одно из устройств ещё не подготовило криптомодуль'
          : state.conversationCryptoBlockReason === 'device_roster_changed'
            ? 'Ожидаем подтверждение от уже подключённого устройства'
          : 'Шифрование личного чата требует восстановления'
    }
    if (state.conversationCryptoPhase === 'checking') return 'Проверяем E2EE личного чата'
    return 'E2EE личного чата недоступно на этом устройстве'
  })

  async function refreshConversationCrypto(conversationId: string): Promise<void> {
    if (state.activeConversationId !== conversationId) return
    const conversation = state.conversations.find(item => item.conversationId === conversationId)
    if (!conversation || !conversationUsesEndToEndEncryption(conversation.conversationType)) {
      state.conversationCryptoPhase = 'unavailable'
      state.conversationCryptoBlockReason = null
      return
    }
    const reconcile = dependencies.reconcileConversationCrypto
    if (!messageProtection.isSecure(outgoingProtocolVersion(conversation.conversationType)) || !reconcile) {
      state.conversationCryptoPhase = 'unavailable'
      state.conversationCryptoBlockReason = null
      return
    }
    state.conversationCryptoPhase = 'checking'
    state.conversationCryptoBlockReason = null
    try {
      const result = await reconcile(conversationId)
      if (state.activeConversationId !== conversationId) return
      state.conversationCryptoPhase = result.status
      state.conversationCryptoBlockReason = result.blockReason
      if (result.status === 'ready' && state.messages.some(item => item.contentState === 'unavailable')) {
        const unresolved = [...state.messages]
        const recovered = new Map((await history.retryUnavailable(unresolved))
          .filter(item => item.contentState === 'available')
          .map(item => [item.messageId, item]))
        if (state.activeConversationId === conversationId && recovered.size > 0) {
          state.messages = state.messages.map(item => (
            item.contentState === 'unavailable' ? recovered.get(item.messageId) ?? item : item
          ))
          syncArchiveStatus()
          rememberActiveHistoryWindow()
        }
      }
    } catch (error) {
      if (state.activeConversationId !== conversationId) return
      if (error instanceof DeviceCryptoError && error.code === 'local-state-lost') {
        state.conversationCryptoPhase = 'blocked'
        state.conversationCryptoBlockReason = 'local_state_lost'
      } else {
        state.conversationCryptoPhase = 'unavailable'
        state.conversationCryptoBlockReason = null
      }
    }
  }

  async function reconcileDirectConversations(
    conversationIds: Iterable<string>,
  ): Promise<void> {
    const reconcile = dependencies.reconcileConversationCrypto
    if (!reconcile) return
    const requested = new Set(conversationIds)
    const directIds = state.conversations
      .filter(item => (
        item.conversationType === 'direct'
        && requested.has(item.conversationId)
      ))
      .map(item => item.conversationId)
    const activeId = state.activeConversationId
    directIds.sort((left, right) => (
      left === activeId ? -1 : right === activeId ? 1 : left.localeCompare(right)
    ))
    for (const conversationId of directIds) {
      if (conversationId === activeId) {
        await refreshConversationCrypto(conversationId)
        continue
      }
      try {
        await reconcile(conversationId)
      } catch {
        // An inactive conversation remains fail-closed. Its next durable sync
        // event or foreground selection retries reconciliation without making
        // an unrelated chat unavailable.
      }
    }
  }

  async function reconcileAllDirectConversations(): Promise<void> {
    await reconcileDirectConversations(
      state.conversations.map(item => item.conversationId),
    )
  }

  function fail(error: unknown): void {
    if (error instanceof ApplicationError && error.status === 401) {
      onUnauthorized()
      return
    }
    state.phase = error instanceof ApplicationError && error.kind === 'network' ? 'offline' : 'error'
    state.message = state.phase === 'offline'
      ? outbox.state.status === 'ready'
        ? 'Соединение потеряно. Новые сообщения сохраняются в локальной очереди.'
        : 'Соединение потеряно, локальная очередь отправки недоступна.'
      : 'Не удалось обновить данные мессенджера.'
  }

  function replaceReadState(next: ConversationReadState): void {
    state.readStates = [
      ...state.readStates.filter(item => item.conversationId !== next.conversationId),
      next,
    ]
  }

  async function reloadReadStates(): Promise<void> {
    const received = await listConversationReadStates.execute()
    state.readStates = received.map(item => {
      const current = state.readStates.find(state => state.conversationId === item.conversationId)
      return current && current.lastReadSequence > item.lastReadSequence ? current : item
    })
    void dependencies.dismissReadNotifications?.execute(state.readStates, [...state.messages])
  }

  async function reloadDeliveryStates(): Promise<void> {
    state.deliveryStates = await listParticipantDeliveryStates.execute()
  }

  function replaceDeliveryState(next: ParticipantDeliveryState): void {
    state.deliveryStates = [
      ...state.deliveryStates.filter(item => (
        item.conversationId !== next.conversationId || item.userId !== next.userId
      )),
      next,
    ]
  }

  async function advanceDelivery(conversationId: string): Promise<void> {
    const sequence = state.messages.at(-1)?.sequence ?? 0
    if (sequence <= 0) return
    const persisted = state.deliveryStates.find(item => (
      item.conversationId === conversationId && item.userId === actorUserId
    ))?.deliveredSequence ?? 0
    const submitted = deliveryAdvances.get(conversationId) ?? 0
    if (sequence <= Math.max(persisted, submitted)) return
    deliveryAdvances.set(conversationId, sequence)
    try {
      const result = await markConversationDelivered.execute(conversationId, sequence)
      replaceDeliveryState({
        conversationId,
        userId: actorUserId,
        deliveredSequence: result.lastDeliveredSequence,
      })
    } catch (error) {
      deliveryAdvances.delete(conversationId)
      throw error
    }
  }

  async function advanceVisibleRead(conversationId: string, sequence: number): Promise<void> {
    if (
      conversationId !== state.activeConversationId
      || !pageVisibility.isVisible()
      || !state.messages.some(message => message.sequence === sequence
        && message.conversationId === conversationId && message.contentState === 'available')
    ) return
    const persisted = state.readStates.find(item => item.conversationId === conversationId)
      ?.lastReadSequence ?? 0
    const submitted = readAdvances.get(conversationId) ?? 0
    if (sequence <= Math.max(persisted, submitted)) return
    readAdvances.set(conversationId, sequence)
    try {
      const result = await markConversationRead.execute(conversationId, sequence)
      const current = state.readStates.find(item => item.conversationId === conversationId)
      replaceReadState({
        conversationId,
        lastReadSequence: Math.max(current?.lastReadSequence ?? 0, result.lastReadSequence),
        latestSequence: Math.max(current?.latestSequence ?? 0, sequence),
        unreadCount: result.lastReadSequence >= (current?.latestSequence ?? 0)
          ? 0
          : current?.unreadCount ?? 0,
      })
      void dependencies.dismissReadNotifications?.execute([
        { conversationId, lastReadSequence: result.lastReadSequence },
      ], [...state.messages])
    } catch (error) {
      if (readAdvances.get(conversationId) === sequence) readAdvances.delete(conversationId)
      throw error
    }
    // Counts exclude own messages and tombstones; only the server can count a
    // partially read conversation correctly. Never derive it by subtracting cursors.
    await reloadReadStates()
  }

  function rememberHotHistoryWindow(
    conversationId: string,
    window: ConversationHistoryWindow,
  ): ConversationHistoryWindow {
    const remembered = {
      messages: [...window.messages],
      hasMore: window.hasMore,
      hasNewer: window.hasNewer,
    }
    hotHistoryWindows.delete(conversationId)
    hotHistoryWindows.set(conversationId, remembered)
    while (hotHistoryWindows.size > MAX_HOT_CONVERSATION_WINDOWS) {
      const oldestConversationId = hotHistoryWindows.keys().next().value
      if (typeof oldestConversationId !== 'string') break
      hotHistoryWindows.delete(oldestConversationId)
    }
    return remembered
  }

  function hotHistoryWindow(conversationId: string): ConversationHistoryWindow | null {
    const window = hotHistoryWindows.get(conversationId)
    if (!window) return null
    return rememberHotHistoryWindow(conversationId, window)
  }

  function rememberActiveHistoryWindow(): void {
    const conversationId = state.activeConversationId
    if (!conversationId || state.messages.length === 0) return
    rememberHotHistoryWindow(conversationId, {
      messages: state.messages,
      hasMore: state.historyHasMore,
      hasNewer: state.historyHasNewer,
    })
  }

  function applyHistoryWindow(
    window: ConversationHistoryWindow,
    conversationId: string | null = state.activeConversationId,
  ): void {
    if (!conversationId) return
    const remembered = rememberHotHistoryWindow(conversationId, window)
    if (state.activeConversationId !== conversationId) return
    state.messages = remembered.messages
    state.historyHasMore = remembered.hasMore
    state.historyHasNewer = remembered.hasNewer
    void reloadActiveReactions()
  }

  async function reloadActiveReactions(): Promise<void> {
    const conversationId = state.activeConversationId
    const listReactions = gateway.listMessageReactions
    if (!conversationId || !listReactions) {
      state.reactionSummaries = []
      return
    }
    const messageIds = state.messages
      .filter(message => message.deletedAt === null)
      .slice(-100)
      .map(message => message.messageId)
    if (messageIds.length === 0) {
      state.reactionSummaries = []
      return
    }
    try {
      const summaries = await listReactions.call(gateway, conversationId, messageIds)
      if (state.activeConversationId === conversationId) state.reactionSummaries = summaries
    } catch (error) {
      if (error instanceof ApplicationError && error.status === 401) onUnauthorized()
    }
  }

  async function toggleReaction(
    messageId: string,
    reaction: string,
    active: boolean,
  ): Promise<boolean> {
    const conversationId = state.activeConversationId
    const setReaction = gateway.setMessageReaction
    if (!conversationId || !setReaction) return false
    try {
      const updated = await setReaction.call(
        gateway,
        conversationId,
        messageId,
        reaction,
        active,
      )
      state.reactionSummaries = [
        ...state.reactionSummaries.filter(item => item.messageId !== messageId),
        ...updated,
      ]
      return true
    } catch (error) {
      fail(error)
      return false
    }
  }

  async function reloadActivePins(): Promise<void> {
    const conversationId = state.activeConversationId
    const listPins = gateway.listMessagePins
    if (!conversationId || !listPins) {
      state.messagePins = []
      return
    }
    try {
      const pins = await listPins.call(gateway, conversationId)
      if (state.activeConversationId === conversationId) state.messagePins = pins
    } catch (error) {
      if (error instanceof ApplicationError && error.status === 401) onUnauthorized()
    }
  }

  async function togglePin(messageId: string, active: boolean): Promise<boolean> {
    const conversationId = state.activeConversationId
    const setPin = gateway.setMessagePin
    if (!conversationId || !setPin || state.pinningMessageId !== null) return false
    state.pinningMessageId = messageId
    try {
      state.messagePins = await setPin.call(gateway, conversationId, messageId, active)
      return true
    } catch (error) {
      fail(error)
      return false
    } finally {
      state.pinningMessageId = null
    }
  }

  function syncArchiveStatus(): void {
    state.archiveStatus = history.archiveStatus
  }

  function bumpConversationActivity(conversationId: string, activityAt: string): void {
    const activityTime = Date.parse(activityAt)
    if (Number.isNaN(activityTime)) return
    state.conversations = state.conversations.map(conversation => (
      conversation.conversationId === conversationId
      && activityTime > Date.parse(conversation.updatedAt)
        ? { ...conversation, updatedAt: activityAt }
        : conversation
    )).sort((left, right) => (
      Date.parse(right.updatedAt) - Date.parse(left.updatedAt)
      || left.conversationId.localeCompare(right.conversationId)
    ))
  }

  async function reconcileSent(
    message: OutboxMessage,
    receipt: SendMessageReceipt,
  ): Promise<void> {
    bumpConversationActivity(message.conversationId, receipt.createdAt)
    const authoritative: OpaqueMessage = {
      ...receipt,
      ciphertextBase64: message.ciphertextBase64,
      deletionReason: null,
      deletedAt: null,
    }
    if (message.conversationId === state.activeConversationId) {
      const window = await history.acceptAuthoritativeOutgoing(
        authoritative,
        message.localPlaintext,
        state.messages,
        state.historyHasMore,
        state.historyHasNewer,
      )
      syncArchiveStatus()
      applyHistoryWindow(window)
      await advanceDelivery(message.conversationId)
    } else {
      await history.persist(message.conversationId, [{
        ...authoritative,
        ...(message.localPlaintext ? { localPlaintext: message.localPlaintext } : {}),
      }])
    }
  }

  async function persistSnapshot(): Promise<void> {
    // Never persist an advanced sync cursor when the encrypted message archive is
    // unavailable. Otherwise a later startup could trust that cursor while the
    // corresponding message envelopes were never stored locally.
    if (history.archiveStatus !== 'ready') return
    const snapshot: MessengerSnapshot = {
      ownerUserId: storageScope,
      directory: [...state.directory],
      conversations: [...state.conversations],
      readStates: [...state.readStates],
      deliveryStates: [...state.deliveryStates],
      viewportAnchors: [...state.viewportAnchors],
      syncCursor: state.syncCursor,
      savedAt: new Date(clock.nowMilliseconds()).toISOString(),
    }
    try {
      const save = () => messengerSnapshotStore.save(snapshot)
      snapshotPersistQueue = snapshotPersistQueue.then(save, save)
      await snapshotPersistQueue
    } catch {
      messengerSnapshotStore.close()
    }
  }

  async function hydrateSnapshot(preferredConversationId: string | null = null): Promise<boolean> {
    let snapshot: MessengerSnapshot | null
    try {
      snapshot = await messengerSnapshotStore.load(storageScope)
    } catch {
      messengerSnapshotStore.close()
      return false
    }
    if (!snapshot) return false
    state.directory = [...snapshot.directory]
    state.conversations = [...snapshot.conversations]
    state.readStates = [...snapshot.readStates]
    state.deliveryStates = [...snapshot.deliveryStates]
    const conversationIds = new Set(snapshot.conversations.map(item => item.conversationId))
    state.viewportAnchors = (snapshot.viewportAnchors ?? []).filter(anchor => (
      conversationIds.has(anchor.conversationId)
    ))
    state.syncCursor = snapshot.syncCursor
    state.activeConversationId = state.conversations.some(item => (
      item.conversationId === preferredConversationId
    ))
      ? preferredConversationId
      : state.conversations[0]?.conversationId ?? null
    resetHistoryWindow()
    if (state.activeConversationId) {
      const anchor = state.viewportAnchors.find(item => (
        item.conversationId === state.activeConversationId
      ))
      const cached = anchor && !anchor.atLatest
        ? await history.loadCachedEndingAtSequence(state.activeConversationId, anchor.sequence)
        : await history.loadCachedLatest(state.activeConversationId)
      syncArchiveStatus()
      if (cached) applyHistoryWindow(cached)
    }
    state.phase = 'ready'
    return true
  }

  async function loadLatestHistory(conversationId: string): Promise<void> {
    let window: ConversationHistoryWindow
    try {
      window = await history.loadLatest(conversationId, cached => {
        syncArchiveStatus()
        if (state.activeConversationId !== conversationId) return
        applyHistoryWindow(cached)
        state.phase = 'ready'
      })
    } finally {
      syncArchiveStatus()
    }
    if (state.activeConversationId !== conversationId) return
    applyHistoryWindow(window)
    await advanceDelivery(conversationId)
  }

  async function reconcileHydratedActiveHistory(
    targetMessageId: string | null,
  ): Promise<void> {
    const conversationId = state.activeConversationId
    if (!conversationId) return
    try {
      if (targetMessageId) {
        applyHistoryWindow(
          await history.loadMessageWindow(conversationId, targetMessageId),
          conversationId,
        )
        return
      }
      const anchor = state.viewportAnchors.find(item => item.conversationId === conversationId)
      if (anchor && !anchor.atLatest) {
        applyHistoryWindow(await history.loadEndingAtSequence(
          conversationId,
          anchor.sequence,
          cached => {
            if (state.activeConversationId === conversationId) {
              applyHistoryWindow(cached, conversationId)
            }
          },
        ), conversationId)
        return
      }
      await loadLatestHistory(conversationId)
    } catch (error) {
      syncArchiveStatus()
      // A cache-first paint remains useful while offline. The next realtime or
      // fallback poll retries the authoritative reconciliation.
      if (state.messages.length === 0) throw error
    } finally {
      syncArchiveStatus()
    }
  }

  async function loadForwardMessages(conversationId: string): Promise<void> {
    let window: ConversationHistoryWindow
    try {
      window = await history.loadForward(
        conversationId,
        state.messages,
        state.historyHasMore,
      )
    } finally {
      syncArchiveStatus()
    }
    if (state.activeConversationId !== conversationId) return
    applyHistoryWindow(window)
    await advanceDelivery(conversationId)
  }

  async function loadOlder(): Promise<void> {
    const conversationId = state.activeConversationId
    const beforeSequence = state.messages[0]?.sequence
    if (
      !conversationId
      || beforeSequence === undefined
      || !state.historyHasMore
      || state.loadingOlder
    ) return
    state.loadingOlder = true
    try {
      const window = await history.loadBefore(
        conversationId,
        beforeSequence,
        state.messages,
        state.historyHasNewer,
        cached => {
          if (state.activeConversationId === conversationId) applyHistoryWindow(cached)
        },
      )
      if (state.activeConversationId !== conversationId) return
      applyHistoryWindow(window)
      state.phase = 'ready'
      state.message = null
    } catch (error) {
      fail(error)
    } finally {
      syncArchiveStatus()
      state.loadingOlder = false
    }
  }

  async function returnToLatest(): Promise<void> {
    const conversationId = state.activeConversationId
    if (!conversationId) return
    state.message = null
    try {
      await loadLatestHistory(conversationId)
      state.phase = 'ready'
    } catch (error) {
      fail(error)
    }
  }

  function resetHistoryWindow(): void {
    state.messages = []
    state.historyHasMore = false
    state.historyHasNewer = false
    state.loadingOlder = false
  }

  async function reloadConversations(): Promise<void> {
    const [directory, conversations] = await Promise.all([
      gateway.listDirectory(),
      gateway.listConversations(),
    ])
    state.directory = directory
    state.conversations = conversations
    const conversationIds = new Set(conversations.map(item => item.conversationId))
    for (const conversationId of hotHistoryWindows.keys()) {
      if (!conversationIds.has(conversationId)) hotHistoryWindows.delete(conversationId)
    }
    state.viewportAnchors = state.viewportAnchors.filter(anchor => (
      conversationIds.has(anchor.conversationId)
    ))
    if (!state.conversations.some(item => item.conversationId === state.activeConversationId)) {
      state.activeConversationId = state.conversations[0]?.conversationId ?? null
      resetHistoryWindow()
      if (state.activeConversationId) {
        await loadLatestHistory(state.activeConversationId)
        await reloadActivePins()
      }
    }
  }

  /** Registrations create no sync event, so whoever lists people asks for them. */
  async function refreshDirectory(): Promise<void> {
    try {
      state.directory = await gateway.listDirectory()
    } catch {
      // The known people stay listed; the next opening tries again.
    }
  }

  async function load(
    preferredConversationId: string | null = null,
    targetMessageId: string | null = null,
  ): Promise<void> {
    state.phase = 'loading'
    state.message = null
    try {
      try {
        await dependencies.initializeDeviceCrypto?.()
      } catch {
        // Group v1 does not depend on OpenMLS. Direct conversations remain
        // fail-closed because their reconciliation/send paths still require v2.
      }
      await outbox.load()
      if (await hydrateSnapshot(preferredConversationId)) {
        await reconcileAllDirectConversations()
        await reconcileHydratedActiveHistory(targetMessageId)
        await poll()
        if (state.activeConversationId) {
          await selectConversation(state.activeConversationId, targetMessageId)
        }
        void dependencies.dismissReadNotifications?.execute(state.readStates, [...state.messages])
        return
      }
      const syncBaseline = await gateway.listSync(0)
      const [directory, conversations, readStates, deliveryStates] = await Promise.all([
        gateway.listDirectory(),
        gateway.listConversations(),
        listConversationReadStates.execute(),
        listParticipantDeliveryStates.execute(),
      ])
      state.directory = directory
      state.conversations = conversations
      state.readStates = readStates
      state.deliveryStates = deliveryStates
      state.activeConversationId = conversations.some(item => (
        item.conversationId === preferredConversationId
      ))
        ? preferredConversationId
        : conversations[0]?.conversationId ?? null
      resetHistoryWindow()
      await reconcileAllDirectConversations()
      if (state.activeConversationId) {
        await loadLatestHistory(state.activeConversationId)
        await reloadActivePins()
      }
      if (state.activeConversationId && targetMessageId) {
        await selectConversation(state.activeConversationId, targetMessageId)
      }
      state.syncCursor = syncBaseline.streamCursor
      state.phase = 'ready'
      void dependencies.dismissReadNotifications?.execute(state.readStates, [...state.messages])
      await persistSnapshot()
      await outbox.flush()
    } catch (error) {
      fail(error)
    }
  }

  async function selectConversation(
    conversationId: string,
    targetMessageId: string | null = null,
  ): Promise<void> {
    const changed = conversationId !== state.activeConversationId
    let hotWindow: ConversationHistoryWindow | null = null
    if (changed) {
      mediaLoadRevision += 1
      rememberActiveHistoryWindow()
      state.activeConversationId = conversationId
      state.messagePins = []
      state.mediaItems = []
      state.mediaLoading = false
      state.mediaTruncated = false
      hotWindow = hotHistoryWindow(conversationId)
      if (hotWindow) applyHistoryWindow(hotWindow, conversationId)
      else resetHistoryWindow()
    }
    state.message = null
    try {
      const pinsReload = reloadActivePins()
      const targetIndex = targetMessageId === null
        ? -1
        : state.messages.findIndex(message => message.messageId === targetMessageId)
      const target = targetIndex < 0 ? null : state.messages[targetIndex] ?? null
      const targetLoaded = target !== null
        && targetIndex >= Math.min(TARGET_CONTEXT_MESSAGES, target.sequence - 1)
        && (
          state.messages.length - targetIndex - 1 >= TARGET_CONTEXT_MESSAGES
          || !state.historyHasNewer
        )
      const anchor = state.viewportAnchors.find(item => item.conversationId === conversationId)
      const anchorLoaded = anchor !== undefined
        && state.messages.some(message => message.messageId === anchor.messageId)
      if (targetMessageId && !targetLoaded) {
        applyHistoryWindow(
          await history.loadMessageWindow(conversationId, targetMessageId),
          conversationId,
        )
      } else if (!targetMessageId && anchor && !anchor.atLatest && !anchorLoaded) {
        applyHistoryWindow(await history.loadEndingAtSequence(
          conversationId,
          anchor.sequence,
          cached => {
            if (state.activeConversationId !== conversationId) return
            applyHistoryWindow(cached, conversationId)
            state.phase = 'ready'
          },
        ), conversationId)
      } else if (changed && hotWindow) {
        state.phase = 'ready'
        if (!hotWindow.hasNewer) await loadForwardMessages(conversationId)
      } else if (changed) {
        const cached = await history.loadCachedLatest(conversationId)
        syncArchiveStatus()
        if (cached) {
          applyHistoryWindow(cached, conversationId)
          state.phase = 'ready'
          await loadForwardMessages(conversationId)
        } else {
          await loadLatestHistory(conversationId)
        }
      } else {
        await pinsReload
        await refreshConversationCrypto(conversationId)
        return
      }
      await pinsReload
      syncArchiveStatus()
      await refreshConversationCrypto(conversationId)
      state.phase = 'ready'
    } catch (error) {
      if (state.activeConversationId === conversationId) fail(error)
    }
  }

  async function rememberViewport(anchor: ConversationViewportAnchor): Promise<void> {
    if (anchor.conversationId !== state.activeConversationId) return
    const message = state.messages.find(item => item.messageId === anchor.messageId)
    if (
      !message
      || message.sequence !== anchor.sequence
      || !Number.isFinite(anchor.offset)
      || Math.abs(anchor.offset) > 100_000
      || Number.isNaN(Date.parse(anchor.savedAt))
    ) return
    state.viewportAnchors = [
      ...state.viewportAnchors.filter(item => item.conversationId !== anchor.conversationId),
      anchor,
    ].slice(-1_000)
    await persistSnapshot()
  }

  async function createDirect(otherUserId: string): Promise<void> {
    state.creating = true
    state.message = null
    try {
      const conversation = await gateway.createDirect(otherUserId)
      await reloadConversations()
      await selectConversation(conversation.conversationId)
      await persistSnapshot()
    } catch (error) {
      if (error instanceof ApplicationError && error.status === 409) {
        state.message = 'Прямой диалог с этим участником уже существует.'
      } else {
        fail(error)
      }
    } finally {
      state.creating = false
    }
  }

  async function createGroup(title: string, memberUserIds: string[]): Promise<void> {
    state.creating = true
    state.message = null
    try {
      const conversation = await gateway.createGroup(title, memberUserIds)
      await reloadConversations()
      await selectConversation(conversation.conversationId)
      await persistSnapshot()
    } catch (error) {
      fail(error)
    } finally {
      state.creating = false
    }
  }

  async function mutateGroup(operation: () => Promise<Conversation>): Promise<boolean> {
    if (state.groupMutating) return false
    state.groupMutating = true
    state.message = null
    try {
      const conversation = await operation()
      state.conversations = state.conversations.map(item => (
        item.conversationId === conversation.conversationId ? conversation : item
      ))
      await persistSnapshot()
      if (state.activeConversationId === conversation.conversationId) {
        await refreshConversationCrypto(conversation.conversationId)
      }
      state.phase = 'ready'
      return true
    } catch (error) {
      fail(error)
      return false
    } finally {
      state.groupMutating = false
    }
  }

  function renameActiveGroup(title: string): Promise<boolean> {
    const conversationId = state.activeConversationId
    if (!conversationId) return Promise.resolve(false)
    return mutateGroup(() => renameGroup.execute(conversationId, title))
  }

  function addActiveGroupMember(userId: string): Promise<boolean> {
    const conversationId = state.activeConversationId
    if (!conversationId) return Promise.resolve(false)
    return mutateGroup(() => addGroupMember.execute(conversationId, userId))
  }

  function removeActiveGroupMember(userId: string): Promise<boolean> {
    const conversationId = state.activeConversationId
    if (!conversationId) return Promise.resolve(false)
    return mutateGroup(() => removeGroupMember.execute(conversationId, userId))
  }

  async function leaveActiveGroup(): Promise<boolean> {
    const conversationId = state.activeConversationId
    if (!conversationId || state.groupMutating) return false
    state.groupMutating = true
    state.message = null
    try {
      await leaveGroup.execute(conversationId)
      await reloadConversations()
      await persistSnapshot()
      state.phase = 'ready'
      return true
    } catch (error) {
      fail(error)
      return false
    } finally {
      state.groupMutating = false
    }
  }

  async function send(
    plaintext: string,
    attachments: readonly GroupAttachmentSource[] = [],
    interaction: MessageInteractionContext = {},
  ): Promise<boolean> {
    const conversationId = state.activeConversationId
    const conversation = activeConversation.value
    const normalized = plaintext.trim()
    if (
      !conversationId
      || !conversation
      || (!normalized && attachments.length === 0)
      || normalized.length > 4000
      || attachments.length > 10
    ) {
      return false
    }
    if (
      conversationUsesEndToEndEncryption(conversation.conversationType)
      && state.conversationCryptoPhase !== 'ready'
    ) {
      state.message = 'Личный диалог недоступен до восстановления MLS E2EE.'
      return false
    }
    state.message = null
    state.uploadingAttachment = attachments.length > 0
    state.attachmentUploadCompleted = 0
    state.attachmentUploadTotal = attachments.length
    state.attachmentUploadBytesSent = 0
    state.attachmentUploadBytesTotal = attachments.reduce(
      (total, attachment) => total + attachment.size,
      0,
    )
    try {
      const uploaded: MessageAttachment[] = []
      const directUploaded: DirectMessageAttachment[] = []
      if (
        attachments.length > 0
        && ((conversation.conversationType === 'group' && !uploadGroupAttachment)
          || (conversation.conversationType === 'direct' && !uploadDirectAttachment))
      ) {
        state.message = 'Загрузка файлов на этом устройстве недоступна.'
        return false
      }
      let completedBytes = 0
      for (const attachment of attachments) {
        let currentUploadedBytes = 0
        const onProgress = (progress: { uploadedBytes: number }) => {
            currentUploadedBytes = Math.max(
              currentUploadedBytes,
              Math.max(0, Math.min(attachment.size, progress.uploadedBytes)),
            )
            state.attachmentUploadBytesSent = completedBytes + currentUploadedBytes
        }
        if (conversation.conversationType === 'group') {
          uploaded.push(await uploadGroupAttachment!.execute(
            conversationId,
            conversation.conversationType,
            attachment,
            onProgress,
          ))
        } else {
          const result = await uploadDirectAttachment!.execute(
            conversationId,
            attachment,
            onProgress,
          )
          directUploaded.push(result)
          uploaded.push(result.attachment)
        }
        completedBytes += attachment.size
        state.attachmentUploadBytesSent = completedBytes
        state.attachmentUploadCompleted = uploaded.length
      }
      const interactionContent = {
        replyToMessageId: interaction.replyToMessageId ?? null,
        mentionedUserIds: interaction.mentionedUserIds ?? [],
      }
      const content = conversation.conversationType === 'group'
        ? encodeGroupMessageContent({
            text: normalized,
            attachments: uploaded,
            ...interactionContent,
          })
        : encodeDirectMessageContent({
            text: normalized,
            attachments: directUploaded,
            ...interactionContent,
          })
      return await outbox.enqueue(
        conversationId,
        conversation.conversationType,
        content,
        uploaded.map(item => item.attachmentId),
      )
    } catch (error) {
      if (attachments.length > 0) {
        state.message = error instanceof ApplicationError && error.status === 413
          ? 'Один из файлов превышает допустимый размер или доступную квоту.'
          : 'Не удалось загрузить файлы. Проверьте соединение и повторите.'
      } else {
        fail(error)
      }
      return false
    } finally {
      state.uploadingAttachment = false
      state.attachmentUploadCompleted = 0
      state.attachmentUploadTotal = 0
      state.attachmentUploadBytesSent = 0
      state.attachmentUploadBytesTotal = 0
    }
  }

  async function recordCallSummary(
    conversationId: string,
    summary: VoiceCallSummary,
  ): Promise<boolean> {
    const conversation = state.conversations.find(item => (
      item.conversationId === conversationId && item.conversationType === 'direct'
    ))
    if (!conversation) return false
    try {
      return await outbox.enqueue(
        conversationId,
        conversation.conversationType,
        encodeDirectMessageContent({
          text: '',
          attachments: [],
          call: summary,
        }),
      )
    } catch {
      return false
    }
  }

  async function loadAttachment(
    conversationId: string,
    attachment: MessageAttachment,
    expiresAt: string,
  ): Promise<Blob> {
    if (!downloadGroupAttachment) throw new TypeError('attachment download unavailable')
    try {
      return await downloadGroupAttachment.execute(
        actorUserId,
        actorDeviceId,
        conversationId,
        attachment,
        expiresAt,
      )
    } catch (error) {
      if (error instanceof ApplicationError && error.status === 401) onUnauthorized()
      throw error
    }
  }

  async function loadAttachmentPreview(
    conversationId: string,
    attachment: MessageAttachment,
    expiresAt: string,
  ): Promise<Blob> {
    if (!downloadGroupAttachment) throw new TypeError('attachment preview unavailable')
    try {
      return await downloadGroupAttachment.executePreview(
        actorUserId,
        actorDeviceId,
        conversationId,
        attachment,
        expiresAt,
      )
    } catch (error) {
      if (error instanceof ApplicationError && error.status === 401) onUnauthorized()
      throw error
    }
  }

  async function retryOutgoing(clientMessageId: string): Promise<boolean> {
    try {
      return await outbox.retry(clientMessageId)
    } catch (error) {
      fail(error)
      return false
    }
  }

  async function searchActiveConversation(query: string): Promise<readonly TimelineMessage[]> {
    const conversationId = state.activeConversationId
    if (!conversationId) return []
    try {
      const results = await history.search(conversationId, query)
      syncArchiveStatus()
      return results
    } catch (error) {
      fail(error)
      return []
    }
  }

  async function loadActiveConversationMedia(): Promise<void> {
    const conversationId = state.activeConversationId
    if (!conversationId || state.mediaLoading) return
    const revision = ++mediaLoadRevision
    state.mediaLoading = true
    try {
      const index = await history.listMedia(conversationId)
      syncArchiveStatus()
      if (state.activeConversationId !== conversationId || revision !== mediaLoadRevision) return
      state.mediaItems = [...index.items]
      state.mediaTruncated = index.truncated
    } catch (error) {
      if (state.activeConversationId === conversationId) fail(error)
    } finally {
      if (state.activeConversationId === conversationId && revision === mediaLoadRevision) {
        state.mediaLoading = false
      }
    }
  }

  async function deleteMessage(messageId: string): Promise<boolean> {
    const conversationId = state.activeConversationId
    if (!conversationId || !messageId || state.deletingMessageId !== null) return false
    state.deletingMessageId = messageId
    state.message = null
    try {
      const result = await deleteMessageForEveryone.execute(conversationId, messageId)
      state.messagePins = state.messagePins.filter(pin => pin.messageId !== messageId)
      state.mediaItems = state.mediaItems.filter(item => item.messageId !== messageId)
      state.messages = state.messages.map(message => (
        message.messageId === result.messageId
          ? {
              ...message,
              ciphertextBase64: null,
              deletionReason: result.deletionReason,
              deletedAt: result.deletedAt,
              contentState: 'deleted' as const,
              displayBody: null,
              contentSecure: false,
            }
          : message
      ))
      rememberActiveHistoryWindow()
      const tombstone = state.messages.find(message => message.messageId === result.messageId)
      if (tombstone) {
        await history.persist(conversationId, [tombstone])
        syncArchiveStatus()
      }
      state.phase = 'ready'
      return true
    } catch (error) {
      fail(error)
      return false
    } finally {
      state.deletingMessageId = null
    }
  }

  async function poll(): Promise<void> {
    if (polling || state.phase === 'loading') return
    polling = true
    try {
      // Apply crypto invalidations from the sync page before delivering the
      // outbox: otherwise queued v2 messages could be encrypted/sent against a
      // stale cached READY generation and be rejected by the server.
      let pages = 0
      let hasMore = true
      let conversationsChanged = false
      const cryptoChangedConversationIds = new Set<string>()
      let activeMessagesChanged = false
      const deletedMessageEvents = new Map<
        string,
        { conversationId: string, messageId: string }
      >()
      let readStatesChanged = false
      let deliveryStatesChanged = false
      let reactionsChanged = false
      let pinsChanged = false
      while (hasMore && pages < 10) {
        const page = await gateway.listSync(state.syncCursor)
        if (page.resetRequired) {
          await reloadConversations()
          await Promise.all([reloadReadStates(), reloadDeliveryStates()])
          await reconcileAllDirectConversations()
          await outbox.flush()
          if (state.activeConversationId) {
            resetHistoryWindow()
            await loadLatestHistory(state.activeConversationId)
            await reloadActivePins()
          }
          state.syncCursor = page.streamCursor
          await persistSnapshot()
          state.phase = 'ready'
          return
        }
        for (const event of page.events) {
          if (event.eventType === 'message_created') {
            bumpConversationActivity(event.conversationId, event.createdAt)
          }
          if (event.eventType === 'conversation_updated') {
            dependencies.invalidateConversationCrypto?.(event.conversationId)
            cryptoChangedConversationIds.add(event.conversationId)
          }
          conversationsChanged ||= event.eventType === 'conversation_updated'
          activeMessagesChanged ||= (
            event.eventType === 'message_created'
            && event.conversationId === state.activeConversationId
          )
          if (event.eventType === 'message_deleted' && event.messageId !== null) {
            deletedMessageEvents.set(event.messageId, {
              conversationId: event.conversationId,
              messageId: event.messageId,
            })
          }
          readStatesChanged ||= event.eventType === 'message_created'
            || event.eventType === 'message_deleted'
            || event.eventType === 'read_receipt'
          deliveryStatesChanged ||= event.eventType === 'message_created'
            || event.eventType === 'delivery_receipt'
            || event.eventType === 'read_receipt'
          reactionsChanged ||= event.eventType === 'message_reaction_updated'
            && event.conversationId === state.activeConversationId
          pinsChanged ||= (
            (event.eventType === 'message_pin_updated' || event.eventType === 'message_deleted')
            && event.conversationId === state.activeConversationId
          )
        }
        state.syncCursor = page.nextCursor
        hasMore = page.hasMore
        pages += 1
      }
      if (conversationsChanged) await reloadConversations()
      await reconcileDirectConversations(cryptoChangedConversationIds)
      await outbox.flush()
      for (const event of deletedMessageEvents.values()) {
        let tombstone: TimelineMessage
        try {
          tombstone = await history.fetchTombstone(event.conversationId, event.messageId)
        } finally {
          syncArchiveStatus()
        }
        if (
          event.conversationId === state.activeConversationId
          && state.messages.some(message => message.messageId === event.messageId)
        ) {
          state.messages = state.messages.map(message => (
            message.messageId === event.messageId ? tombstone : message
          ))
          state.mediaItems = state.mediaItems.filter(item => item.messageId !== event.messageId)
          rememberActiveHistoryWindow()
        } else {
          const inactiveWindow = hotHistoryWindows.get(event.conversationId)
          if (inactiveWindow?.messages.some(message => message.messageId === event.messageId)) {
            rememberHotHistoryWindow(event.conversationId, {
              ...inactiveWindow,
              messages: inactiveWindow.messages.map(message => (
                message.messageId === event.messageId ? tombstone : message
              )),
            })
          }
        }
      }
      if (activeMessagesChanged && state.activeConversationId) {
        if (!state.historyHasNewer) {
          await loadForwardMessages(state.activeConversationId)
        }
        await refreshConversationCrypto(state.activeConversationId)
      }
      if (readStatesChanged) await reloadReadStates()
      if (deliveryStatesChanged) await reloadDeliveryStates()
      if (reactionsChanged) await reloadActiveReactions()
      if (pinsChanged) await reloadActivePins()
      if (history.archiveStatus === 'unavailable' && state.activeConversationId) {
        await reconcileHydratedActiveHistory(null)
      }
      await persistSnapshot()
      state.phase = 'ready'
      state.message = null
    } catch (error) {
      fail(error)
      // Keep retrying queued messages when only the sync stream failed.
      if (!(error instanceof ApplicationError && error.status === 401)) {
        await outbox.flush().catch(() => undefined)
      }
    } finally {
      polling = false
    }
  }

  async function markVisibleRead(conversationId: string, sequence: number): Promise<boolean> {
    try {
      await advanceVisibleRead(conversationId, sequence)
      return true
    } catch (error) {
      fail(error)
      return false
    }
  }

  function dispose(): void {
    unsubscribeDeviceHistorySync?.()
    downloadGroupAttachment?.clearMemory(actorUserId, actorDeviceId)
    directAttachmentSecrets?.clear()
  }

  return {
    state: readonly(state),
    outbox,
    activeConversation,
    activeOutgoingMessages,
    activeViewportAnchor,
    actorUserId,
    protection: {
      secure: conversationProtectionSecure,
      label: conversationProtectionLabel,
    },
    load,
    refreshDirectory,
    poll,
    selectConversation,
    createDirect,
    createGroup,
    renameActiveGroup,
    addActiveGroupMember,
    removeActiveGroupMember,
    leaveActiveGroup,
    send,
    recordCallSummary,
    loadAttachment,
    loadAttachmentPreview,
    retryOutgoing,
    searchActiveConversation,
    loadActiveConversationMedia,
    toggleReaction,
    togglePin,
    deleteMessage,
    loadOlder,
    returnToLatest,
    rememberViewport,
    markVisibleRead,
    dispose,
  }
}
