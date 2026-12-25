<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'

import { useMessenger } from '../../composables/useMessenger'
import type { CurrentAccount } from '../../domain/accounts/account'
import type { MessageAttachment } from '../../domain/messaging/models'
import type { TimelineMessage } from '../../application/messaging/timeline-message'
import type { ConversationMediaItem } from '../../application/messaging/conversation-media'
import { conversationMediaItems } from '../../application/messaging/conversation-media'
import {
  conversationAudioTracks,
  isAudioAttachment,
} from '../../application/messaging/conversation-audio'
import type { TypingIndicator } from '../../application/messaging/typing-indicator-service'
import type { PresenceIndicator } from '../../application/messaging/presence-indicator-service'
import type { RealtimeConnectionState } from '../../application/messaging/realtime-sync-service'
import type { VoiceCallState } from '../../domain/calls/voice-call'
import { DEFAULT_SCREEN_SHARE_QUALITY } from '../../domain/calls/voice-call'
import type { ConversationAudioSource } from '../../presentation/composables/useConversationAudioPlayer'
import { useConversationAudioPlayer } from '../../presentation/composables/useConversationAudioPlayer'
import { useIncomingShare } from '../../presentation/composables/useIncomingShare'
import { useRoomCall } from '../../presentation/composables/useRoomCall'
import { useScreenLoading } from '../../presentation/composables/useScreenLoading'
import {
  selectedConversationId,
  selectedMessageId,
} from '../../presentation/chat/conversation-route'
import ConversationSidebar from './ConversationSidebar.vue'
import IncomingShareNotice from './IncomingShareNotice.vue'
import MessagePanel from './MessagePanel.vue'
import VoiceCallOverlay from './VoiceCallOverlay.vue'
import VoiceCallMiniBar from './VoiceCallMiniBar.vue'
import ConversationDetailsPanel from './ConversationDetailsPanel.vue'

const CALL_NOTICE_MS = 5_000

const props = defineProps<{ user: CurrentAccount }>()
const emit = defineEmits<{ sessionExpired: [] }>()
const messenger = useMessenger(
  props.user.userId,
  props.user.deviceId,
  () => emit('sessionExpired'),
)
const { $frontend } = useNuxtApp()
const audioPlayer = useConversationAudioPlayer()
const roomCall = useRoomCall()
const route = useRoute()
const realtime = $frontend.createRealtimeSync()
const calls = $frontend.createVoiceCalls(
  realtime,
  messenger.recordCallSummary,
  props.user.userId,
  props.user.deviceId,
)
const wakeLock = $frontend.createScreenWakeLock()
const typing = $frontend.createTypingIndicators(realtime)
const presence = $frontend.createPresenceIndicators()
const typingIndicators = ref<readonly TypingIndicator[]>([])
const presenceIndicators = ref<readonly PresenceIndicator[]>([])
const connectionState = ref<RealtimeConnectionState>('connecting')
const callState = ref<VoiceCallState>(callsState())
const callMinimized = ref(false)
const callNotice = ref<string | null>(null)
let callNoticeTimer: ReturnType<typeof setTimeout> | null = null
const conversationDetailsOpen = ref(false)
const openingConversationId = ref<string | null>(null)
const startupConversationId = selectedConversationId(route.query.conversation)
const startupMessageId = selectedMessageId(route.query.message)
const routeSelectionReady = ref(false)
const routeConversationId = computed(() => selectedConversationId(route.query.conversation))
const mobilePane = computed<'list' | 'conversation'>(() => (
  routeConversationId.value ? 'conversation' : 'list'
))
// The list is interactive while the startup load still runs in the background, and
// the messenger meanwhile keeps its startup default conversation active. Until the
// tapped (route) conversation becomes active, show a neutral opening state instead
// of that other conversation.
const routeConversationPending = computed(() => (
  !routeSelectionReady.value
  && routeConversationId.value !== null
  && routeConversationId.value !== messenger.state.activeConversationId
))
const sidebarActiveConversationId = computed(() => (
  routeConversationPending.value ? routeConversationId.value : messenger.state.activeConversationId
))
const activeUnreadCount = computed(() => messenger.state.readStates
  .find(item => item.conversationId === messenger.activeConversation.value?.conversationId)?.unreadCount ?? 0)
// A tap made after hydration opens without waiting for the whole startup load.
// Unknown conversations keep the post-load redirect decision, and a startup that
// targets a message keeps that target until the load settles.
const startupTapReady = computed(() => (
  routeConversationPending.value
  && startupMessageId === null
  && messenger.state.phase !== 'loading'
  && messenger.state.conversations.some(item => item.conversationId === routeConversationId.value)
))
useScreenLoading(() => {
  if (messenger.state.phase === 'loading') return 'Загружаем чаты…'
  return routeConversationPending.value ? 'Открываем чат…' : null
})
const incomingShare = useIncomingShare()
/** Only a chat chosen after the share arrived may receive it, never the open one by itself. */
const shareConversationId = ref<string | null>(null)
const sharedContent = computed(() => (
  incomingShare.state.value.phase === 'ready'
  && shareConversationId.value !== null
  && shareConversationId.value === messenger.state.activeConversationId
  && !routeConversationPending.value
    ? incomingShare.state.value.share
    : null
))
let unsubscribeTyping: (() => void) | null = null
let unsubscribePresence: (() => void) | null = null
let unsubscribeCalls: (() => void) | null = null

function callsState() {
  return {
    phase: 'idle' as const,
    conversationId: null,
    callId: null,
    muted: false,
    startedAt: null,
    notice: null,
    audioOutputSupported: false,
    audioOutputPickerSupported: false,
    audioOutputs: [],
    selectedAudioOutputId: '',
    identityVerified: false,
    verificationCode: null,
    cameraSupported: false,
    cameraEnabled: false,
    cameraBusy: false,
    cameraFacingMode: 'user' as const,
    screenShareSupported: false,
    screenSharing: false,
    screenShareQuality: DEFAULT_SCREEN_SHARE_QUALITY,
    remoteVideoEnabled: false,
  }
}

// One call at a time: two of them would compete for the microphone and the speaker.
const roomCallLive = roomCall.live
const roomCallExpanded = roomCall.expanded
/** A ringing personal call says that the answer costs the room call. */
const shownCallState = computed<VoiceCallState>(() => (
  roomCallLive.value && callState.value.phase === 'incoming'
    ? { ...callState.value, notice: 'Входящий звонок. Ответ завершит текущий созвон' }
    : callState.value
))

function acceptCall(): Promise<void> {
  roomCall.close()
  return calls.accept()
}

function refuseCallDuringRoomCall(): void {
  callNotice.value = 'Вы уже в созвоне. Выйдите из него, чтобы позвонить.'
  if (callNoticeTimer !== null) clearTimeout(callNoticeTimer)
  callNoticeTimer = setTimeout(() => { callNotice.value = null }, CALL_NOTICE_MS)
}

async function startCall(conversationId: string): Promise<void> {
  if (roomCallLive.value) {
    refuseCallDuringRoomCall()
    return
  }
  const conversation = messenger.state.conversations.find(item => (
    item.conversationId === conversationId && item.conversationType === 'direct'
  ))
  const peer = conversation?.members.find(member => member.userId !== props.user.userId)
  if (!peer) return
  await calls.start(conversationId, peer.userId)
}

const callPeerName = computed(() => {
  const conversation = messenger.state.conversations.find(item => (
    item.conversationId === callState.value.conversationId
  ))
  return conversation?.members.find(member => member.userId !== props.user.userId)?.displayName
    ?? 'Собеседник'
})
const callCanMinimize = computed(() => (
  callState.value.phase === 'incoming'
  || callState.value.phase === 'outgoing'
  || callState.value.phase === 'connecting'
  || callState.value.phase === 'active'
))
const audioTracks = computed(() => {
  const conversation = messenger.activeConversation.value
  if (!conversation) return []
  const source = messenger.state.mediaItems.length > 0
    ? messenger.state.mediaItems
    : conversationMediaItems(messenger.state.messages)
  return conversationAudioTracks(source, conversation)
})
const audioConversationTitle = computed(() => {
  const conversation = messenger.activeConversation.value
  if (!conversation) return 'Чат'
  if (conversation.conversationType === 'group') return conversation.title ?? 'Группа'
  return conversation.members.find(member => member.userId !== props.user.userId)?.displayName
    ?? 'Личный чат'
})
const currentAudioSource = computed<ConversationAudioSource | null>(() => {
  const conversation = messenger.activeConversation.value
  if (!conversation) return null
  return {
    conversationId: conversation.conversationId,
    conversationTitle: audioConversationTitle.value,
    tracks: audioTracks.value,
    loadAttachment: messenger.loadAttachment,
  }
})
const activeAudioTrackId = computed(() => (
  audioPlayer.source.value?.conversationId === messenger.state.activeConversationId
    ? audioPlayer.playback.value.activeTrackId
    : null
))
const audioPlaying = computed(() => (
  activeAudioTrackId.value !== null && audioPlayer.playback.value.playing
))

function minimizeCall(): void {
  if (!callCanMinimize.value) return
  callMinimized.value = true
  $frontend.haptics.perform('selection')
}

function expandCall(): void {
  callMinimized.value = false
  $frontend.haptics.perform('selection')
}

function openAudioTrack(messageId: string, attachment: MessageAttachment): void {
  if (!isAudioAttachment(attachment)) return
  const trackId = `${messageId}:${attachment.attachmentId}`
  const source = currentAudioSource.value
  if (!source || !source.tracks.some(track => track.trackId === trackId)) return
  audioPlayer.requestTrack(source, trackId)
  void messenger.loadActiveConversationMedia()
  $frontend.haptics.perform('selection')
}

function playTimelineAudio(message: TimelineMessage, attachment: MessageAttachment): void {
  openAudioTrack(message.messageId, attachment)
}

function playCatalogAudio(item: ConversationMediaItem, attachment: MessageAttachment): void {
  openAudioTrack(item.messageId, attachment)
}

function closeAudioPlayer(): void {
  audioPlayer.close()
}

const activeTypingActorIds = computed(() => typingIndicators.value
  .filter(item => item.conversationId === messenger.state.activeConversationId)
  .map(item => item.actorUserId))
const activeOnlineActorIds = computed(() => presenceIndicators.value
  .filter(item => item.conversationId === messenger.state.activeConversationId)
  .map(item => item.userId))
const workspaceNotice = computed(() => (
  callNotice.value ?? messenger.state.message ?? messenger.outbox.state.notice
))
const targetMessageId = computed(() => (
  selectedConversationId(route.query.conversation) === messenger.state.activeConversationId
    ? selectedMessageId(route.query.message)
    : null
))

async function applyRouteSelection(): Promise<void> {
  const requestedConversation = selectedConversationId(route.query.conversation)
  const requestedMessage = selectedMessageId(route.query.message)
  if (!requestedConversation) {
    if (requestedMessage) await navigateTo('/chat', { replace: true })
    return
  }
  if (!messenger.state.conversations.some(item => item.conversationId === requestedConversation)) {
    await navigateTo('/chat', { replace: true })
    return
  }
  await messenger.selectConversation(requestedConversation, requestedMessage)
}

async function selectConversation(conversationId: string): Promise<void> {
  if (openingConversationId.value !== null) return
  conversationDetailsOpen.value = false
  openingConversationId.value = conversationId
  if (incomingShare.state.value.phase === 'ready') shareConversationId.value = conversationId
  try {
    // Commit history while the outgoing list is still on screen. Native back
    // previews may capture that surface at pushState time.
    await navigateTo(
      { path: '/chat', query: { conversation: conversationId } },
      { replace: selectedConversationId(route.query.conversation) !== null },
    )
  } finally {
    openingConversationId.value = null
  }
}

const activeConversationOnline = computed(() => {
  const conversation = messenger.activeConversation.value
  if (!conversation || conversation.conversationType !== 'direct') return false
  const peer = conversation.members.find(member => member.userId !== props.user.userId)
  return peer !== undefined && activeOnlineActorIds.value.includes(peer.userId)
})

async function openMessage(messageId: string): Promise<void> {
  const conversationId = messenger.state.activeConversationId
  if (!conversationId) return
  await messenger.selectConversation(conversationId, messageId)
  await navigateTo(
    { path: '/chat', query: { conversation: conversationId, message: messageId } },
    { replace: true },
  )
}

function openConversationDetails(): void {
  conversationDetailsOpen.value = true
  // The panel also offers people to add to a group.
  void messenger.refreshDirectory()
}

async function leaveGroup(): Promise<boolean> {
  const left = await messenger.leaveActiveGroup()
  if (left) await navigateTo('/chat', { replace: true })
  return left
}

async function copyMessageText(value: string): Promise<boolean> {
  try {
    await $frontend.clipboard.writeText(value)
    $frontend.haptics.perform('success')
    return true
  } catch {
    return false
  }
}

async function copyMessageImage(value: Blob | Promise<Blob>): Promise<boolean> {
  try {
    await $frontend.clipboard.writeImage(value)
    $frontend.haptics.perform('success')
    return true
  } catch {
    return false
  }
}

async function createDirect(userId: string): Promise<void> {
  await messenger.createDirect(userId)
  if (messenger.state.activeConversationId) {
    await selectConversation(messenger.state.activeConversationId)
  }
}

async function createGroup(title: string, userIds: string[]): Promise<void> {
  await messenger.createGroup(title, userIds)
  if (messenger.state.activeConversationId) {
    await selectConversation(messenger.state.activeConversationId)
  }
}

function clearIncomingShare(): void {
  shareConversationId.value = null
  incomingShare.clear()
}

async function closeConversation(): Promise<void> {
  shareConversationId.value = null
  await navigateTo('/chat', { replace: true })
}

onMounted(async () => {
  unsubscribeTyping = typing.subscribe(indicators => {
    typingIndicators.value = indicators
  })
  unsubscribePresence = presence.subscribe(indicators => {
    presenceIndicators.value = indicators
  })
  unsubscribeCalls = calls.subscribe(state => { callState.value = state })
  // Realtime opens before the (potentially long) messenger load: a cold start
  // from an incoming-call notification must receive the offer snapshot while
  // the call still rings. Sync catch-up is a no-op during loading and runs once
  // after load below, so no durable event is lost.
  realtime.start(
    messenger.poll,
    () => emit('sessionExpired'),
    frame => {
      if (frame.type === 'typing') typing.apply(frame)
      else presence.apply(frame)
    },
    () => {
      typing.clearRemote()
      presence.clear()
    },
    state => {
      connectionState.value = state
    },
    frame => { void calls.apply(frame).catch(() => calls.hangup()) },
  )
  await messenger.load(startupConversationId, startupMessageId)
  await applyRouteSelection()
  routeSelectionReady.value = true
  await realtime.catchUpNow()
})

watch(
  () => [route.query.conversation, route.query.message] as const,
  () => {
    if (routeSelectionReady.value) void applyRouteSelection()
  },
)

watch(startupTapReady, ready => {
  if (ready) void applyRouteSelection()
})

watch(
  () => callState.value.callId,
  () => { callMinimized.value = false },
)

watch(
  () => callState.value.phase,
  phase => {
    if (phase !== 'idle' && phase !== 'ended' && phase !== 'error') closeAudioPlayer()
    if (phase === 'idle' || phase === 'ended' || phase === 'error') {
      callMinimized.value = false
    }
    wakeLock.hold(phase === 'connecting' || phase === 'active')
  },
)

watch(currentAudioSource, source => {
  if (source) audioPlayer.updateSource(source)
})

onBeforeUnmount(() => {
  wakeLock.hold(false)
  if (callNoticeTimer !== null) clearTimeout(callNoticeTimer)
  clearIncomingShare()
  closeAudioPlayer()
  messenger.dispose()
  typing.clear()
  unsubscribeTyping?.()
  unsubscribePresence?.()
  unsubscribeCalls?.()
  presence.clear()
  // End an ongoing call while the socket is still open so the server receives
  // call_ended/call_rejected instead of keeping a stale call.
  calls.dispose()
  realtime.stop()
})
</script>

<template>
  <section
    class="messenger-shell"
    :class="[
      `messenger-shell--${mobilePane}`,
      { 'messenger-shell--call-minimized': callMinimized },
    ]"
  >
    <VoiceCallMiniBar
      v-if="callState.phase !== 'idle' && callMinimized"
      :state="shownCallState"
      :peer-name="callPeerName"
      :expand="expandCall"
      :accept="acceptCall"
      :reject="calls.reject.bind(calls)"
      :hangup="calls.hangup.bind(calls)"
      :toggle-mute="calls.toggleMute.bind(calls)"
      :toggle-camera="calls.toggleCamera.bind(calls)"
      :toggle-screen-share="calls.toggleScreenShare.bind(calls)"
      :resume-audio="calls.resumeAudio.bind(calls)"
    />
    <VoiceCallOverlay
      v-if="callState.phase !== 'idle' && !callMinimized"
      :state="shownCallState"
      :peer-name="callPeerName"
      :accept="acceptCall"
      :reject="calls.reject.bind(calls)"
      :hangup="calls.hangup.bind(calls)"
      :toggle-mute="calls.toggleMute.bind(calls)"
      :toggle-camera="calls.toggleCamera.bind(calls)"
      :switch-camera="calls.switchCamera.bind(calls)"
      :toggle-screen-share="calls.toggleScreenShare.bind(calls)"
      :attach-video-elements="calls.attachVideoElements.bind(calls)"
      :set-screen-share-quality="calls.setScreenShareQuality.bind(calls)"
      :select-audio-output="calls.selectAudioOutput.bind(calls)"
      :request-audio-output="calls.requestAudioOutput.bind(calls)"
      :resume-audio="calls.resumeAudio.bind(calls)"
      :minimize="minimizeCall"
      :dismiss="calls.reset.bind(calls)"
    />
    <ConversationSidebar
      :user="user"
      :conversations="messenger.state.conversations"
      :directory="messenger.state.directory"
      :active-conversation-id="sidebarActiveConversationId"
      :read-states="messenger.state.readStates"
      :presence-indicators="presenceIndicators"
      :creating="messenger.state.creating"
      :loading="messenger.state.phase === 'loading'"
      :failed="messenger.state.phase === 'offline' || messenger.state.phase === 'error'"
      :haptic="$frontend.haptics.perform.bind($frontend.haptics)"
      @select="selectConversation"
      @direct="createDirect"
      @group="createGroup"
      @refresh-directory="messenger.refreshDirectory"
      @retry="messenger.load(routeConversationId)"
    >
      <template v-if="incomingShare.state.value.phase !== 'none'" #notice>
        <IncomingShareNotice
          :share="incomingShare.state.value.phase === 'ready' ? incomingShare.state.value.share : null"
          @dismiss="clearIncomingShare"
        />
      </template>
    </ConversationSidebar>

    <div
      v-if="messenger.state.phase === 'loading' || routeConversationPending"
      class="conversation-placeholder"
      aria-busy="true"
    />
    <div v-else class="workspace-main">
      <p v-if="workspaceNotice" class="workspace-message" role="alert">
        {{ workspaceNotice }}
        <button v-if="messenger.state.phase === 'offline'" type="button" @click="messenger.poll">Повторить</button>
      </p>
      <MessagePanel
        :conversation="messenger.activeConversation.value"
        :messages="messenger.state.messages"
        :outgoing-messages="messenger.activeOutgoingMessages.value"
        :history-has-more="messenger.state.historyHasMore"
        :history-has-newer="messenger.state.historyHasNewer"
        :loading-older="messenger.state.loadingOlder"
        :archive-status="messenger.state.archiveStatus"
        :outbox-status="messenger.outbox.state.status"
        :actor-user-id="user.userId"
        :sending="messenger.outbox.state.sending || messenger.state.uploadingAttachment"
        :attachment-upload-completed="messenger.state.attachmentUploadCompleted"
        :attachment-upload-total="messenger.state.attachmentUploadTotal"
        :attachment-upload-bytes-sent="messenger.state.attachmentUploadBytesSent"
        :attachment-upload-bytes-total="messenger.state.attachmentUploadBytesTotal"
        :protection-secure="messenger.protection.secure.value"
        :protection-label="messenger.protection.label.value"
        :send-message="messenger.send"
        :search-messages="messenger.searchActiveConversation"
        :open-message="openMessage"
        :load-attachment="messenger.loadAttachment"
        :load-attachment-preview="messenger.loadAttachmentPreview"
        :retry-outgoing="messenger.retryOutgoing"
        :load-older="messenger.loadOlder"
        :return-to-latest="messenger.returnToLatest"
        :delete-message="messenger.deleteMessage"
        :deleting-message-id="messenger.state.deletingMessageId"
        :typing-actor-ids="activeTypingActorIds"
        :online-actor-ids="activeOnlineActorIds"
        :delivery-states="messenger.state.deliveryStates"
        :reaction-summaries="messenger.state.reactionSummaries"
        :toggle-reaction="messenger.toggleReaction"
        :message-pins="messenger.state.messagePins"
        :toggle-pin="messenger.togglePin"
        :pinning-message-id="messenger.state.pinningMessageId"
        :copy-text="copyMessageText"
        :copy-image="copyMessageImage"
        :create-image-thumbnail="$frontend.imageThumbnail.create.bind($frontend.imageThumbnail)"
        :connection-state="connectionState"
        :set-typing="typing.setLocal.bind(typing)"
        :viewport-anchor="messenger.activeViewportAnchor.value"
        :target-message-id="targetMessageId"
        :save-viewport="messenger.rememberViewport"
        :read-enabled="route.path === '/chat' && !conversationDetailsOpen && !roomCallExpanded && (callState.phase === 'idle' || callState.phase === 'ended' || callMinimized)"
        :mark-visible-read="messenger.markVisibleRead"
        :unread-count="activeUnreadCount"
        :video-note-recorder="roomCallLive ? undefined : $frontend.videoNoteRecorder"
        :start-call="startCall"
        :haptic="$frontend.haptics.perform.bind($frontend.haptics)"
        :active-audio-track-id="activeAudioTrackId"
        :audio-playing="audioPlaying"
        :shared-content="sharedContent"
        @shared-content-taken="clearIncomingShare"
        @back="closeConversation"
        @details="openConversationDetails"
        @play-audio="playTimelineAudio"
      />
      <ConversationDetailsPanel
        v-if="conversationDetailsOpen && messenger.activeConversation.value"
        :conversation="messenger.activeConversation.value"
        :directory="messenger.state.directory"
        :actor-user-id="user.userId"
        :online="activeConversationOnline"
        :busy="messenger.state.groupMutating"
        :notice="workspaceNotice"
        :media-items="messenger.state.mediaItems"
        :media-loading="messenger.state.mediaLoading"
        :media-truncated="messenger.state.mediaTruncated"
        :reload-media="messenger.loadActiveConversationMedia"
        :load-attachment="messenger.loadAttachment"
        :load-attachment-preview="messenger.loadAttachmentPreview"
        :open-message="openMessage"
        :rename-group="messenger.renameActiveGroup"
        :add-member="messenger.addActiveGroupMember"
        :remove-member="messenger.removeActiveGroupMember"
        :leave-group="leaveGroup"
        :active-audio-track-id="activeAudioTrackId"
        :audio-playing="audioPlaying"
        @close="conversationDetailsOpen = false"
        @play-audio="playCatalogAudio"
      />
    </div>
  </section>
</template>
