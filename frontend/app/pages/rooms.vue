<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'

import CallRoomSettingsPanel from '../components/calls/rooms/CallRoomSettingsPanel.vue'
import {
  MAX_CALL_ROOM_PARTICIPANTS,
  MIN_CALL_ROOM_PARTICIPANTS,
  type CallRoom,
} from '../domain/calls/call-room'
import { callRoomTitle } from '../presentation/calls/call-room-view'
import { activeCallRoom } from '../presentation/composables/useActiveCallRoom'
import { useCallRoomLinks } from '../presentation/composables/useCallRoomLinks'

definePageMeta({ layout: 'app', middleware: 'auth' })
const { $frontend } = useNuxtApp()
const links = useCallRoomLinks()
const rooms = ref<CallRoom[]>([])
const selectedId = ref<string | null>(null)
const loading = ref(true)
const creating = ref(false)
const message = ref<string | null>(null)
const newTitle = ref('')
const newMaxParticipants = ref(MIN_CALL_ROOM_PARTICIPANTS)
const participantOptions = Array.from(
  { length: MAX_CALL_ROOM_PARTICIPANTS - MIN_CALL_ROOM_PARTICIPANTS + 1 },
  (_, index) => MIN_CALL_ROOM_PARTICIPANTS + index,
)
const selected = computed(() => rooms.value.find(room => room.roomId === selectedId.value) ?? null)
const activeRoomId = ref<string | null>(null)
const activeRoom = computed(() => rooms.value.find(room => room.roomId === activeRoomId.value) ?? null)

async function load(): Promise<void> {
  loading.value = true
  message.value = null
  try {
    rooms.value = await $frontend.listCallRooms.execute()
    selectedId.value ??= rooms.value[0]?.roomId ?? null
  } catch {
    message.value = 'Не удалось загрузить комнаты.'
  } finally {
    loading.value = false
  }
}

async function create(): Promise<void> {
  if (creating.value) return
  creating.value = true
  message.value = null
  try {
    const result = await $frontend.createCallRoom.execute({
      title: newTitle.value.trim() || null,
      maxParticipants: newMaxParticipants.value,
      expiresAt: null,
    })
    links.set(result.room.roomId, $frontend.buildCallRoomLink.execute(result.linkSecret))
    rooms.value = [result.room, ...rooms.value]
    selectedId.value = result.room.roomId
    newTitle.value = ''
  } catch {
    message.value = 'Не удалось создать комнату. Возможно, достигнут лимит комнат.'
  } finally {
    creating.value = false
  }
}

function updated(room: CallRoom): void {
  rooms.value = rooms.value.map(item => (item.roomId === room.roomId ? room : item))
}

function deleted(roomId: string): void {
  rooms.value = rooms.value.filter(item => item.roomId !== roomId)
  selectedId.value = rooms.value[0]?.roomId ?? null
}

onMounted(() => {
  activeRoomId.value = activeCallRoom()
  void load()
})
</script>

<template>
  <div class="page-view settings-view">
    <header class="page-header">
      <div><p class="eyebrow">Звонки по ссылке</p><h1>Комнаты</h1></div>
    </header>
    <NuxtLink v-if="activeRoom" class="call-room-return" :to="`/call?room=${activeRoom.roomId}`">
      Вы были в звонке «{{ callRoomTitle(activeRoom) }}». Вернуться в звонок
    </NuxtLink>
    <section class="settings-grid">
      <article class="settings-card">
        <div class="settings-card__heading"><span class="settings-icon">＋</span><div><h2>Новая комната</h2><p>Ссылку можно отправить кому угодно — вы сами решаете, кого впустить.</p></div></div>
        <form class="call-room-create" @submit.prevent="create">
          <input v-model="newTitle" name="new-room-title" maxlength="80" placeholder="Название (необязательно)" aria-label="Название комнаты">
          <select v-model.number="newMaxParticipants" name="new-room-max-participants" aria-label="Участников">
            <option v-for="value in participantOptions" :key="value" :value="value">до {{ value }} участников</option>
          </select>
          <button class="button button--primary button--compact" type="submit" :disabled="creating">Создать</button>
        </form>
        <p v-if="message" class="settings-message" role="status">{{ message }}</p>
        <p v-if="loading" class="muted">Загружаем комнаты…</p>
        <ul v-else class="call-room-list">
          <li v-for="room in rooms" :key="room.roomId">
            <button type="button" class="call-room-list__item" :class="{ active: room.roomId === selectedId }" @click="selectedId = room.roomId">
              <strong>{{ callRoomTitle(room) }}</strong>
              <small>{{ room.status === 'expired' ? 'срок истёк' : `до ${room.maxParticipants} участников` }}</small>
            </button>
          </li>
          <li v-if="rooms.length === 0" class="muted">Комнат пока нет.</li>
        </ul>
      </article>
      <CallRoomSettingsPanel v-if="selected" :key="selected.roomId" :room="selected" @updated="updated" @deleted="deleted" />
    </section>
  </div>
</template>
