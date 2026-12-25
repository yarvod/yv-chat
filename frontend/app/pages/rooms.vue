<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'

import CallRoomSettingsPanel from '../components/calls/rooms/CallRoomSettingsPanel.vue'
import CallRoomSidebar from '../components/calls/rooms/manage/CallRoomSidebar.vue'
import AppIcon from '../components/ui/AppIcon.vue'
import type { CallRoom } from '../domain/calls/call-room'
import { activeCallRoom } from '../presentation/composables/useActiveCallRoom'
import { useRoomCall } from '../presentation/composables/useRoomCall'

definePageMeta({ layout: 'app', middleware: 'auth' })
const { $frontend } = useNuxtApp()
const route = useRoute()
const roomCall = useRoomCall()
const { liveRoomId } = roomCall
const rooms = ref<CallRoom[]>([])
// Same shape as the messenger: the open room lives in the route (`?room=`), so leaving
// the section, reloading and the system back gesture keep it. On narrow screens the list
// and the room panel share one pane; without `?room=` that pane is the list.
const requestedId = computed(() => requestedRoomId(route.query.room))
const selectedId = ref<string | null>(requestedId.value)
const loading = ref(true)
const message = ref<string | null>(null)
const selected = computed(() => rooms.value.find(room => room.roomId === selectedId.value) ?? null)
/** Joined in this tab before a reload, so it can only be entered again. */
const returnRoomId = ref<string | null>(null)
const mobilePane = computed<'list' | 'conversation'>(() => (
  requestedId.value !== null && (loading.value || selected.value !== null) ? 'conversation' : 'list'
))

function requestedRoomId(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

async function showList(): Promise<void> {
  await navigateTo('/rooms', { replace: true })
}

async function openRequestedRoom(): Promise<void> {
  const roomId = requestedId.value
  if (roomId === null) return
  if (rooms.value.some(room => room.roomId === roomId)) {
    selectedId.value = roomId
    return
  }
  selectedId.value = null
  message.value = 'Эта комната больше не доступна. Возможно, её удалили.'
  await showList()
}

async function load(): Promise<void> {
  loading.value = true
  message.value = null
  try {
    rooms.value = await $frontend.listCallRooms.execute()
    await openRequestedRoom()
    selectedId.value ??= rooms.value[0]?.roomId ?? null
  } catch {
    message.value = 'Не удалось загрузить комнаты.'
  } finally {
    loading.value = false
  }
}

async function select(roomId: string): Promise<void> {
  message.value = null
  selectedId.value = roomId
  await navigateTo(
    { path: '/rooms', query: { room: roomId } },
    { replace: requestedId.value !== null },
  )
}

async function created(room: CallRoom): Promise<void> {
  rooms.value = [room, ...rooms.value]
  await select(room.roomId)
}

function updated(room: CallRoom): void {
  rooms.value = rooms.value.map(item => (item.roomId === room.roomId ? room : item))
  roomCall.roomUpdated(room)
}

async function deleted(roomId: string): Promise<void> {
  // Leave the deleted room first, so no other room flashes in the open pane.
  await showList()
  rooms.value = rooms.value.filter(item => item.roomId !== roomId)
  selectedId.value = rooms.value[0]?.roomId ?? null
}

watch(requestedId, () => {
  if (!loading.value) void openRequestedRoom()
})

watch(liveRoomId, live => {
  returnRoomId.value = live === null ? activeCallRoom() : null
}, { immediate: true })

onMounted(load)
</script>

<template>
  <section class="messenger-shell rooms-shell" :class="`messenger-shell--${mobilePane}`">
    <CallRoomSidebar
      :rooms="rooms"
      :selected-id="selectedId"
      :active-room-id="liveRoomId ?? returnRoomId"
      :return-room-id="returnRoomId"
      :loading="loading"
      :error="message"
      @select="select"
      @created="created"
    />
    <div class="workspace-main">
      <CallRoomSettingsPanel
        v-if="selected"
        :key="selected.roomId"
        :room="selected"
        :in-call="selected.roomId === liveRoomId"
        @updated="updated"
        @deleted="deleted"
        @back="showList"
        @open-call="roomCall.expand"
      />
      <div v-else-if="loading" class="conversation-placeholder" aria-live="polite">
        <span class="loading-orbit" aria-hidden="true" />
        <p>Загружаем комнаты…</p>
      </div>
      <div v-else class="conversation-placeholder room-placeholder">
        <span class="room-placeholder__icon" aria-hidden="true"><AppIcon name="phone" /></span>
        <h2>Звонки по ссылке</h2>
        <p>
          Создайте комнату кнопкой «+» и отправьте ссылку. Гость представится и подождёт —
          войдёт только тот, кого вы впустите.
        </p>
      </div>
    </div>
  </section>
</template>
