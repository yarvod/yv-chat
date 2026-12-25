<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'

import RoomCallScreen from '../components/calls/rooms/RoomCallScreen.vue'
import RoomCallCard from '../components/calls/rooms/stage/RoomCallCard.vue'
import RoomCallPrejoin from '../components/calls/rooms/stage/RoomCallPrejoin.vue'
import type { RoomJoinPreferences } from '../application/calls/rooms/room-call-service'
import type { CallRoom } from '../domain/calls/call-room'
import { callRoomTitle } from '../presentation/calls/call-room-view'
import { useRoomCall } from '../presentation/composables/useRoomCall'
import { useSectionTargets } from '../presentation/composables/useSectionTargets'

// No auth middleware: guests have no account. The messenger is never loaded here.
definePageMeta({ layout: 'call' })

/** The way into a room; the call itself belongs to the app (useRoomCall). */
type Phase = 'loading' | 'prejoin' | 'session' | 'invalid'
type PrejoinMode = 'guest' | 'host' | 'return'

const route = useRoute()
const { $frontend } = useNuxtApp()
const sectionTargets = useSectionTargets()
const roomCall = useRoomCall()
const { inCall, isHost } = roomCall
const phase = ref<Phase>('loading')
const prejoinMode = ref<PrejoinMode>('guest')
const roomId = ref<string | null>(null)
const roomTitle = ref<string | null>(null)
const room = ref<CallRoom | null>(null)
const displayName = ref('')
const microphone = ref(true)
const camera = ref(false)
const busy = ref(false)
const message = ref<string | null>(null)
/** A guest may have an account in this browser too, and then a messenger to return to. */
const guestSignedIn = ref(false)
// The link secret lives only in memory until it is posted once.
let linkSecret: string | null = null
let unmounted = false

const title = computed(() => (room.value === null ? roomTitle.value ?? 'Звонок' : callRoomTitle(room.value)))
const canMinimize = computed(() => isHost.value || guestSignedIn.value)
const roomsTarget = computed(() => (
  roomId.value === null ? '/rooms' : `/rooms?room=${encodeURIComponent(roomId.value)}`
))

function showCall(host: boolean): void {
  phase.value = 'session'
  // Only a question to the server: the messenger starts when the call is minimized.
  if (!host) {
    void $frontend.loadCurrentAccount.execute().then(() => { guestSignedIn.value = true }, () => undefined)
  }
}

function startSession(id: string, preferences: RoomJoinPreferences): void {
  // A late HTTP response must not open a socket (and the microphone) after leaving.
  if (unmounted) return
  const host = prejoinMode.value === 'host'
  roomId.value = id
  roomCall.start({
    roomId: id,
    title: roomTitle.value,
    displayName: displayName.value,
    host,
    room: room.value,
    preferences,
  })
  showCall(host)
}

async function loadRoomTitle(id: string): Promise<void> {
  const rooms = await $frontend.listCallRooms.execute().catch(() => [])
  room.value = rooms.find(item => item.roomId === id) ?? null
}

async function minimize(): Promise<void> {
  $frontend.haptics.perform('selection')
  await navigateTo(sectionTargets.chat.value, { replace: true })
}

onMounted(async () => {
  roomCall.collapse()
  linkSecret = $frontend.consumeCallRoomLinkFragment.execute()
  const ownerRoom = typeof route.query.room === 'string' ? route.query.room : null
  const liveRoom = roomCall.liveRoomId.value
  if (liveRoom === null) roomCall.close()
  else if (linkSecret === null && (ownerRoom === null || ownerRoom === liveRoom)) {
    roomId.value = liveRoom
    showCall(isHost.value)
    return
  }
  if (ownerRoom !== null && linkSecret === null) {
    prejoinMode.value = 'host'
    roomId.value = ownerRoom
    phase.value = 'prejoin'
    void loadRoomTitle(ownerRoom)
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
  // A running call goes on in the messenger; waiting for one or its end does not.
  if (phase.value === 'session' && !inCall.value) roomCall.close()
})

/** Pre-join submit: the permission prompt rides on this click. */
async function enter(): Promise<void> {
  if (busy.value) return
  const preferences: RoomJoinPreferences = { microphone: microphone.value, camera: camera.value }
  // First call of the click handler, before any await: iOS and WebViews may only
  // show the permission prompt inside a user gesture. No track stays live.
  roomCall.prime(preferences)
  if (prejoinMode.value === 'guest' && linkSecret !== null) {
    await joinByLink(linkSecret, preferences)
    return
  }
  if (roomId.value !== null) startSession(roomId.value, preferences)
}

async function joinByLink(secret: string, preferences: RoomJoinPreferences): Promise<void> {
  const name = displayName.value.trim()
  if (!name) return
  busy.value = true
  message.value = null
  try {
    const access = await $frontend.joinCallRoom.execute(secret, name)
    linkSecret = null
    roomTitle.value = access.roomTitle
    startSession(access.roomId, preferences)
  } catch {
    message.value = 'Не удалось войти: ссылка недействительна, устарела или в комнате слишком много ожидающих.'
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="room-call__screen">
    <RoomCallScreen
      v-if="phase === 'session'"
      :can-minimize="canMinimize"
      @minimize="minimize"
      @leave="roomCall.leave"
    >
      <template #ended>
        <NuxtLink v-if="isHost" class="button button--block" :to="roomsTarget">К комнатам</NuxtLink>
      </template>
    </RoomCallScreen>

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
        v-else
        title="Ссылка не открылась"
        text="Она устарела или скопирована не полностью. Попросите организатора прислать ссылку ещё раз."
        tone="error"
      />
    </div>
  </div>
</template>
