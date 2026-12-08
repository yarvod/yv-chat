<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'

import CallRoomSettingsPanel from '../components/calls/rooms/CallRoomSettingsPanel.vue'
import CallRoomSidebar from '../components/calls/rooms/manage/CallRoomSidebar.vue'
import AppIcon from '../components/ui/AppIcon.vue'
import type { CallRoom } from '../domain/calls/call-room'
import { activeCallRoom } from '../presentation/composables/useActiveCallRoom'

definePageMeta({ layout: 'app', middleware: 'auth' })
const { $frontend } = useNuxtApp()
const route = useRoute()
const rooms = ref<CallRoom[]>([])
const selectedId = ref<string | null>(null)
// Same shape as the messenger: on narrow screens the list and the room panel share
// one pane; the panel opens only after an explicit choice (tap, new room or `?room=`).
const detailOpen = ref(false)
const loading = ref(true)
const message = ref<string | null>(null)
const selected = computed(() => rooms.value.find(room => room.roomId === selectedId.value) ?? null)
const activeRoomId = ref<string | null>(null)
const mobilePane = computed<'list' | 'conversation'>(() => (
  detailOpen.value && selected.value !== null ? 'conversation' : 'list'
))

function requestedRoomId(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

function openRequestedRoom(roomId: string | null): void {
  if (roomId === null) return
  if (rooms.value.some(room => room.roomId === roomId)) {
    selectedId.value = roomId
    detailOpen.value = true
  } else {
    message.value = 'Комната из ссылки не найдена. Возможно, её удалили.'
  }
}

async function load(): Promise<void> {
  loading.value = true
  message.value = null
  try {
    rooms.value = await $frontend.listCallRooms.execute()
    openRequestedRoom(requestedRoomId(route.query.room))
    selectedId.value ??= rooms.value[0]?.roomId ?? null
  } catch {
    message.value = 'Не удалось загрузить комнаты.'
  } finally {
    loading.value = false
  }
}

function select(roomId: string): void {
  selectedId.value = roomId
  detailOpen.value = true
}

function created(room: CallRoom): void {
  rooms.value = [room, ...rooms.value]
  select(room.roomId)
}

function updated(room: CallRoom): void {
  rooms.value = rooms.value.map(item => (item.roomId === room.roomId ? room : item))
}

function deleted(roomId: string): void {
  rooms.value = rooms.value.filter(item => item.roomId !== roomId)
  selectedId.value = rooms.value[0]?.roomId ?? null
  detailOpen.value = false
}

watch(() => route.query.room, value => {
  if (!loading.value) openRequestedRoom(requestedRoomId(value))
})

onMounted(() => {
  activeRoomId.value = activeCallRoom()
  void load()
})
</script>

<template>
  <section class="messenger-shell rooms-shell" :class="`messenger-shell--${mobilePane}`">
    <CallRoomSidebar
      :rooms="rooms"
      :selected-id="selectedId"
      :active-room-id="activeRoomId"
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
        @updated="updated"
        @deleted="deleted"
        @back="detailOpen = false"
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
