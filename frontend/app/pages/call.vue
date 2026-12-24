<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'

import CallRoomStage from '../components/calls/rooms/CallRoomStage.vue'
import RoomCallCard from '../components/calls/rooms/stage/RoomCallCard.vue'
import RoomCallPrejoin from '../components/calls/rooms/stage/RoomCallPrejoin.vue'

import type { CallRoomSessionState } from '../application/calls/rooms/call-room-session-service'
import {
  roomCallReady,
  type RoomCallState,
  type RoomJoinPreferences,
} from '../application/calls/rooms/room-call-service'
import type { CallRoom, CallWaitingGuest } from '../domain/calls/call-room'
import {
  callRoomCanRejoin,
  callRoomEndTextFor,
  callRoomEndTitle,
  callRoomStatusText,
  callRoomTitle,
  participantInitial,
  ROOM_SECURITY_NOTE,
  type RoomCallNotice,
  type RoomSettingsLoad,
} from '../presentation/calls/call-room-view'
import {
  forgetActiveCallRoom,
  rememberActiveCallRoom,
} from '../presentation/composables/useActiveCallRoom'
import { useCallRoomLinks } from '../presentation/composables/useCallRoomLinks'

// No auth middleware: guests have no account. The messenger is never loaded here.
definePageMeta({ layout: 'call' })

type Phase = 'loading' | 'prejoin' | 'session' | 'invalid'
type PrejoinMode = 'guest' | 'host' | 'return'

const NOTICE_MS = 4_000

const route = useRoute()
const { $frontend } = useNuxtApp()
const links = useCallRoomLinks()
const session = $frontend.createCallRoomSession()
const state = ref<CallRoomSessionState>(session.state)
const unsubscribe = session.subscribe(next => { state.value = next })
const roomCall = $frontend.createRoomCall(session)
const callState = ref<RoomCallState>(roomCall.state)
const unsubscribeCall = roomCall.subscribe(next => { callState.value = next })
const wakeLock = $frontend.createScreenWakeLock()
const phase = ref<Phase>('loading')
const prejoinMode = ref<PrejoinMode>('guest')
const roomId = ref<string | null>(null)
const roomTitle = ref<string | null>(null)
const displayName = ref('')
const microphone = ref(true)
const camera = ref(false)
const busy = ref(false)
const message = ref<string | null>(null)
const notice = ref<RoomCallNotice | null>(null)
const pendingGuests = ref<string[]>([])
const ending = ref(false)
const room = ref<CallRoom | null>(null)
const roomLoad = ref<RoomSettingsLoad>('idle')
// The link secret lives only in memory until it is posted once.
let linkSecret: string | null = null
let unmounted = false
let noticeTimer: ReturnType<typeof setTimeout> | null = null

const isHost = computed(() => (state.value.you?.role ?? null) === 'host' || prejoinMode.value === 'host')
const title = computed(() => (room.value === null ? (roomTitle.value ?? 'Звонок') : callRoomTitle(room.value)))
const inviteLink = computed(() => (
  isHost.value && roomId.value !== null ? links.get(roomId.value) ?? null : null
))
const roomsTarget = computed(() => (
  roomId.value === null ? '/rooms' : `/rooms?room=${encodeURIComponent(roomId.value)}`
))
// Once media runs, stay on the stage even if the host drops out, so controls stay reachable.
const inCall = computed(() => (
  phase.value === 'session'
  && state.value.status === 'joined'
  && state.value.ended === null
  && (roomCallReady(state.value) || callState.value.media !== 'idle')
))
const waitingForHost = computed(() => state.value.status === 'joined' && state.value.ended === null)
const waitingInitial = computed(() => participantInitial(state.value.you?.displayName ?? displayName.value))

function preferences(): RoomJoinPreferences {
  return { microphone: microphone.value, camera: camera.value }
}

function showNotice(text: string, error: boolean): void {
  notice.value = { text, error }
  if (noticeTimer !== null) clearTimeout(noticeTimer)
  noticeTimer = error ? null : setTimeout(() => { notice.value = null }, NOTICE_MS)
}

function dismissNotice(): void {
  if (noticeTimer !== null) clearTimeout(noticeTimer)
  noticeTimer = null
  notice.value = null
}

function startSession(id: string, join: RoomJoinPreferences): void {
  // A late HTTP response must not open a socket (and the microphone) after leaving.
  if (unmounted) return
  roomId.value = id
  phase.value = 'session'
  roomCall.start(id, join)
  session.start(id)
}

function leave(): void {
  roomCall.stop()
  session.leave()
  forgetActiveCallRoom()
}

async function loadRoom(): Promise<void> {
  const id = roomId.value
  if (id === null) return
  roomLoad.value = 'loading'
  try {
    const rooms = await $frontend.listCallRooms.execute()
    room.value = rooms.find(item => item.roomId === id) ?? null
    roomLoad.value = room.value === null ? 'failed' : 'ready'
  } catch {
    roomLoad.value = 'failed'
  }
}

watch(() => [state.value.status, state.value.ended] as const, ([status, ended]) => {
  const id = roomId.value
  if (id !== null && status === 'joined' && ended === null) rememberActiveCallRoom(id)
  if (ended !== null) forgetActiveCallRoom()
})

watch(inCall, active => wakeLock.hold(active))
// The interruption itself usually happens while this page is out of sight.
watch(() => callState.value.microphoneInterrupted, (interrupted, before) => {
  if (before && !interrupted && inCall.value && callState.value.microphoneAvailable) {
    showNotice('Микрофон снова работает. До этого вас могли не слышать.', false)
  }
})

onMounted(async () => {
  linkSecret = $frontend.consumeCallRoomLinkFragment.execute()
  const ownerRoom = typeof route.query.room === 'string' ? route.query.room : null
  if (ownerRoom !== null && linkSecret === null) {
    prejoinMode.value = 'host'
    roomId.value = ownerRoom
    phase.value = 'prejoin'
    void loadRoom()
    return
  }
  const access = await $frontend.getCallRoomGuestAccess.execute().catch(() => null)
  if (linkSecret !== null) {
    displayName.value = access?.displayName ?? ''
    prejoinMode.value = 'guest'
    phase.value = 'prejoin'
    return
  }
  if (access !== null) {
    roomTitle.value = access.roomTitle
    roomId.value = access.roomId
    displayName.value = access.displayName
    prejoinMode.value = 'return'
    phase.value = 'prejoin'
    return
  }
  phase.value = 'invalid'
})

onBeforeUnmount(() => {
  unmounted = true
  wakeLock.hold(false)
  if (noticeTimer !== null) clearTimeout(noticeTimer)
  unsubscribeCall()
  unsubscribe()
  roomCall.stop()
  session.stop()
})

/** Pre-join submit and "enter again": the permission prompt rides on this click. */
async function enter(): Promise<void> {
  if (busy.value) return
  const join = preferences()
  // First call of the click handler, before any await: iOS and WebViews may only
  // show the permission prompt inside a user gesture. No track stays live.
  void roomCall.primeMedia(join)
  if (prejoinMode.value === 'guest' && linkSecret !== null) {
    await joinByLink(linkSecret, join)
    return
  }
  const id = roomId.value
  if (id !== null) startSession(id, join)
}

async function joinByLink(secret: string, join: RoomJoinPreferences): Promise<void> {
  const name = displayName.value.trim()
  if (!name) return
  busy.value = true
  message.value = null
  try {
    const access = await $frontend.joinCallRoom.execute(secret, name)
    linkSecret = null
    roomTitle.value = access.roomTitle
    startSession(access.roomId, join)
  } catch {
    message.value = 'Не удалось войти: ссылка недействительна, устарела или в комнате слишком много ожидающих.'
  } finally {
    busy.value = false
  }
}

async function decide(guest: CallWaitingGuest, admit: boolean): Promise<void> {
  const id = roomId.value
  if (id === null || pendingGuests.value.includes(guest.guestId)) return
  pendingGuests.value = [...pendingGuests.value, guest.guestId]
  try {
    if (admit) await $frontend.admitCallRoomGuest.execute(id, guest.guestId)
    else await $frontend.revokeCallRoomGuest.execute(id, guest.guestId)
  } catch {
    showNotice(admit ? `Не удалось впустить «${guest.displayName}».` : `Не удалось отклонить «${guest.displayName}».`, true)
  } finally {
    pendingGuests.value = pendingGuests.value.filter(item => item !== guest.guestId)
  }
}

async function endForEveryone(): Promise<void> {
  const id = roomId.value
  if (id === null || ending.value) return
  ending.value = true
  try {
    // The server then removes everyone, including us, with `ended`.
    await $frontend.endCallRoomCall.execute(id)
  } catch {
    showNotice('Не удалось завершить звонок.', true)
  } finally {
    ending.value = false
  }
}

async function copyInviteLink(): Promise<void> {
  const link = inviteLink.value
  if (link === null) return
  try {
    await $frontend.clipboard.writeText(link)
    showNotice('Ссылка скопирована. Отправьте её гостям.', false)
  } catch {
    showNotice('Не удалось скопировать ссылку. Откройте «Участники» и скопируйте её вручную.', true)
  }
}

function roomUpdated(updated: CallRoom): void {
  room.value = updated
}
</script>

<template>
  <div class="room-call__screen">
    <CallRoomStage
      v-if="inCall"
      :call="callState"
      :session="state"
      :title="title"
      :is-host="isHost"
      :screen-share-supported="roomCall.screenShareSupported"
      :invite-link="inviteLink"
      :room="room"
      :room-load="roomLoad"
      :pending-guests="pendingGuests"
      :ending="ending"
      :notice="notice"
      @toggle-microphone="roomCall.toggleMicrophone()"
      @toggle-camera="roomCall.toggleCamera()"
      @toggle-screen="roomCall.toggleScreenShare()"
      @leave="leave"
      @admit="decide($event, true)"
      @reject="decide($event, false)"
      @end-call="endForEveryone"
      @room-updated="roomUpdated"
      @retry-room="loadRoom"
      @copy-link="copyInviteLink"
      @dismiss-notice="dismissNotice"
    />

    <div v-else class="room-call__center">
      <RoomCallCard v-if="phase === 'loading'" title="Открываем комнату…" indicator="spinner" />

      <RoomCallPrejoin
        v-else-if="phase === 'prejoin'"
        v-model:name="displayName"
        v-model:microphone="microphone"
        v-model:camera="camera"
        :mode="prejoinMode"
        :room-title="prejoinMode === 'guest' ? null : title"
        :busy="busy"
        :message="message"
        :rooms-target="roomsTarget"
        @submit="enter"
      />

      <RoomCallCard
        v-else-if="phase === 'invalid'"
        title="Ссылка не открылась"
        text="Она устарела или скопирована не полностью. Попросите организатора прислать ссылку ещё раз."
        tone="error"
      />

      <RoomCallCard
        v-else-if="state.ended !== null"
        :title="callRoomEndTitle(state.ended)"
        :text="state.ended === 'left' ? null : callRoomEndTextFor(state.ended, isHost)"
      >
        <button v-if="callRoomCanRejoin(state.ended) && roomId !== null" class="button button--primary button--block" type="button" @click="enter">
          {{ state.ended === 'replaced' ? 'Открыть звонок здесь' : 'Вернуться в звонок' }}
        </button>
        <NuxtLink v-if="isHost" class="button button--block" :to="roomsTarget">К комнатам</NuxtLink>
      </RoomCallCard>

      <RoomCallCard
        v-else
        :title="title"
        :text="waitingForHost && state.connection === 'open' ? 'Организатор ещё не подключился. Звонок начнётся, как только он войдёт.' : callRoomStatusText(state)"
        :indicator="state.status === null ? 'spinner' : 'pulse'"
        :initial="waitingInitial"
      >
        <p v-if="state.status !== null" class="room-call-card__hint">
          Микрофон и камера включатся только в звонке.
        </p>
        <button class="button button--compact room-call-card__leave" type="button" @click="leave">Выйти</button>
        <template #footer>{{ ROOM_SECURITY_NOTE }}</template>
      </RoomCallCard>
    </div>
  </div>
</template>
