<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'

import AppIcon from '../../ui/AppIcon.vue'
import RoomVideoTile from './RoomVideoTile.vue'
import RoomCallControls from './stage/RoomCallControls.vue'
import RoomCallKnocks from './stage/RoomCallKnocks.vue'
import RoomCallPanel from './stage/RoomCallPanel.vue'
import RoomRemoteAudio from './stage/RoomRemoteAudio.vue'
import type { CallRoomSessionState } from '../../../application/calls/rooms/call-room-session-service'
import type { RoomCallState, RoomMediaError } from '../../../application/calls/rooms/room-call-service'
import type { CallRoom, CallWaitingGuest } from '../../../domain/calls/call-room'
import {
  callRoomStatusText,
  guestsAwaitingApproval,
  ROOM_SECURITY_NOTE,
  roomMediaErrorText,
  roomParticipantCountText,
  roomPeerStateText,
  roomStageLayout,
  type RoomCallNotice,
  type RoomSettingsLoad,
} from '../../../presentation/calls/call-room-view'

/** Full-screen in-call UI: top bar, gallery, controls, knocks and the host panel. */
const props = defineProps<{
  call: RoomCallState
  session: CallRoomSessionState
  title: string
  isHost: boolean
  screenShareSupported: boolean
  /** Invite link known to this tab (host only); the server never returns it again. */
  inviteLink: string | null
  room: CallRoom | null
  roomLoad: RoomSettingsLoad
  pendingGuests: string[]
  ending: boolean
  notice: RoomCallNotice | null
}>()
const emit = defineEmits<{
  'toggle-microphone': []
  'toggle-camera': []
  'toggle-screen': []
  leave: []
  admit: [guest: CallWaitingGuest]
  reject: [guest: CallWaitingGuest]
  'end-call': []
  'room-updated': [room: CallRoom]
  'retry-room': []
  'copy-link': []
  'dismiss-notice': []
}>()

const root = ref<HTMLElement | null>(null)
const panelOpen = ref(false)
const playRequest = ref(0)
const blockedAudio = ref<string[]>([])
const dismissedError = ref<RoomMediaError | null>(null)

const you = computed(() => props.session.you)
const tileCount = computed(() => props.call.remotes.length + 1)
const layout = computed(() => roomStageLayout(tileCount.value))
const maxParticipants = computed(() => props.room?.maxParticipants ?? props.session.maxParticipants)
const countText = computed(() => roomParticipantCountText(props.session, maxParticipants.value))
const knocks = computed(() => (props.isHost ? guestsAwaitingApproval(props.session) : []))
const statusText = computed(() => (
  props.call.media === 'starting' ? 'Включаем микрофон…' : callRoomStatusText(props.session)
))
const microphoneOff = computed(() => props.call.media === 'ready' && !props.call.microphoneEnabled)
const errorText = computed(() => {
  const error = props.call.mediaError
  return error === null || error === dismissedError.value ? null : roomMediaErrorText(error)
})
const microphoneInterrupted = computed(() => props.call.microphoneInterrupted)
const audioBlocked = computed(() => blockedAudio.value.some(
  id => props.call.remotes.some(remote => remote.participantId === id),
))

watch(() => props.call.mediaError, () => { dismissedError.value = null })

function markAudio(participantId: string, blocked: boolean): void {
  const others = blockedAudio.value.filter(id => id !== participantId)
  blockedAudio.value = blocked ? [...others, participantId] : others
}

/** Any tap on the stage is a user gesture: retry blocked playback then. */
function resumeAudio(): void {
  if (audioBlocked.value) playRequest.value += 1
}

function peopleButton(): HTMLElement | null {
  return root.value?.querySelector<HTMLElement>('[aria-controls="room-call-panel"]') ?? null
}

function closePanel(): void {
  if (!panelOpen.value) return
  panelOpen.value = false
  void nextTick(() => peopleButton()?.focus({ preventScroll: true }))
}

function togglePanel(): void {
  if (panelOpen.value) closePanel()
  else panelOpen.value = true
}

function keydown(event: KeyboardEvent): void {
  if (event.key === 'Escape' && panelOpen.value) {
    event.preventDefault()
    closePanel()
  }
}

/** Mobile browsers pause media elements in the background and do not always resume them. */
function pageVisibilityChanged(): void {
  if (document.visibilityState === 'visible') playRequest.value += 1
}

onMounted(() => {
  document.addEventListener('keydown', keydown)
  document.addEventListener('visibilitychange', pageVisibilityChanged)
})
onBeforeUnmount(() => {
  document.removeEventListener('keydown', keydown)
  document.removeEventListener('visibilitychange', pageVisibilityChanged)
})
</script>

<template>
  <section
    ref="root"
    class="room-call__stage"
    :class="{ 'room-call__stage--panel': panelOpen }"
    aria-label="Звонок"
    @pointerdown="resumeAudio"
  >
    <header class="room-call__topbar">
      <div class="room-call__heading">
        <h1 class="room-call__title">{{ title }}</h1>
        <p class="room-call__status" role="status" aria-live="polite">{{ statusText }}</p>
      </div>
      <span class="room-call__count" :title="`Участников: ${countText}`">
        <AppIcon name="users" /><span class="sr-only">Участников:</span> {{ countText }}
      </span>
      <p class="room-call__security">{{ ROOM_SECURITY_NOTE }}</p>
    </header>

    <div class="room-call__main">
      <div class="room-call__gallery" :data-layout="layout" :data-count="tileCount">
        <RoomVideoTile
          class="room-call__tile room-call__tile--self"
          :stream="call.localPreview"
          :name="`${you?.displayName ?? 'Вы'} (вы)`"
          local
          :mirrored="call.cameraEnabled && !call.screenSharing"
          :fit="call.screenSharing ? 'contain' : 'cover'"
          :microphone-off="microphoneOff"
          :host="isHost"
          :status="call.screenSharing ? 'вы показываете экран' : null"
        >
          <template v-if="layout === 'solo'" #default>
            <p class="room-call__alone"><strong>Пока вы одни</strong>
              <span>{{ isHost ? 'Пригласите гостей по ссылке — они появятся здесь, когда вы их впустите.' : 'Остальные появятся здесь, когда подключатся.' }}</span>
            </p>
            <button v-if="isHost && inviteLink" class="button button--primary button--compact" type="button" @click="emit('copy-link')">
              <AppIcon name="send" /> Скопировать ссылку
            </button>
            <button v-else-if="isHost" class="button button--compact room-call__invite" type="button" @click="panelOpen = true">
              <AppIcon name="add" /> Пригласить
            </button>
          </template>
        </RoomVideoTile>
        <RoomVideoTile
          v-for="remote in call.remotes"
          :key="remote.participantId"
          class="room-call__tile"
          :stream="remote.video"
          :name="remote.displayName"
          :host="remote.role === 'host'"
          :status="roomPeerStateText(remote.peerState, remote.connected)"
        />
      </div>

      <div class="room-call__overlay">
        <RoomCallKnocks
          v-if="knocks.length > 0 && !panelOpen"
          :guests="knocks"
          :pending="pendingGuests"
          @admit="emit('admit', $event)"
          @reject="emit('reject', $event)"
          @open-panel="panelOpen = true"
        />
        <p v-if="microphoneInterrupted" class="room-call-notice room-call-notice--error" role="alert">
          <span>Система отключила микрофон — вас не слышно. Проверьте, не занят ли он звонком или другим приложением.</span>
        </p>
        <p v-if="errorText" class="room-call-notice room-call-notice--error" role="alert">
          <span>{{ errorText }}</span>
          <button type="button" aria-label="Скрыть сообщение" @click="dismissedError = call.mediaError"><AppIcon name="close" /></button>
        </p>
        <p v-if="notice" class="room-call-notice" :class="{ 'room-call-notice--error': notice.error }" :role="notice.error ? 'alert' : 'status'">
          <span>{{ notice.text }}</span>
          <button type="button" aria-label="Скрыть сообщение" @click="emit('dismiss-notice')"><AppIcon name="close" /></button>
        </p>
        <button v-if="audioBlocked" class="room-call-notice room-call-notice--action" type="button" @click="playRequest += 1">
          <AppIcon name="speaker" /> Включить звук
        </button>
      </div>
    </div>

    <RoomCallControls
      :call="call"
      :screen-share-supported="screenShareSupported"
      :panel-open="panelOpen"
      :waiting-count="knocks.length"
      @toggle-microphone="emit('toggle-microphone')"
      @toggle-camera="emit('toggle-camera')"
      @toggle-screen="emit('toggle-screen')"
      @toggle-panel="togglePanel"
      @leave="emit('leave')"
    />

    <div v-if="panelOpen" class="room-call__scrim" aria-hidden="true" @click="closePanel" />
    <RoomCallPanel
      v-if="panelOpen"
      :session="session"
      :remotes="call.remotes"
      :is-host="isHost"
      :microphone-off="microphoneOff"
      :room="room"
      :room-load="roomLoad"
      :pending="pendingGuests"
      :ending="ending"
      @close="closePanel"
      @admit="emit('admit', $event)"
      @reject="emit('reject', $event)"
      @end-call="emit('end-call')"
      @room-updated="emit('room-updated', $event)"
      @retry-room="emit('retry-room')"
    />

    <RoomRemoteAudio
      v-for="remote in call.remotes"
      :key="remote.participantId"
      :stream="remote.audio"
      :play-request="playRequest"
      @blocked="markAudio(remote.participantId, true)"
      @playing="markAudio(remote.participantId, false)"
    />
  </section>
</template>
