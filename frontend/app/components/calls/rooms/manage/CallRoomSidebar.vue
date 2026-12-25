<script setup lang="ts">
import { computed, ref } from 'vue'

import CallRoomCreateForm from './CallRoomCreateForm.vue'
import ConversationListSkeleton from '../../../chat/ConversationListSkeleton.vue'
import AppIcon from '../../../ui/AppIcon.vue'
import type { CallRoom } from '../../../../domain/calls/call-room'
import { callRoomTitle } from '../../../../presentation/calls/call-room-view'

/** Room list in the same sidebar shape as the conversation list. */
const props = defineProps<{
  rooms: CallRoom[]
  selectedId: string | null
  activeRoomId: string | null
  /** The call this tab lost by a reload; a running one has its own bar. */
  returnRoomId: string | null
  loading: boolean
  error: string | null
}>()
const emit = defineEmits<{ select: [roomId: string], created: [room: CallRoom] }>()

const createOpen = ref(false)
const plural = new Intl.PluralRules('ru-RU')
const shortDate = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short' })
const ROOM_WORDS: Record<string, string> = { one: 'комната', few: 'комнаты', many: 'комнат', other: 'комнаты' }

const summary = computed(() => {
  if (props.loading) return 'Загружаем…'
  if (props.rooms.length === 0) return 'Звонки по ссылке'
  return `${props.rooms.length} ${ROOM_WORDS[plural.select(props.rooms.length)] ?? 'комнат'}`
})
const returnRoom = computed(() => props.rooms.find(room => room.roomId === props.returnRoomId) ?? null)

function roomDetails(room: CallRoom): string {
  const seats = `до ${room.maxParticipants} участников`
  if (room.status === 'expired') return seats
  return room.expiresAt === null ? `${seats} · бессрочная` : `${seats} · до ${shortDate.format(new Date(room.expiresAt))}`
}

function created(room: CallRoom): void {
  createOpen.value = false
  emit('created', room)
}
</script>

<template>
  <aside class="sidebar room-sidebar" aria-labelledby="room-sidebar-title">
    <div class="sidebar-actions room-sidebar__head">
      <div class="room-sidebar__title">
        <h1 id="room-sidebar-title">Комнаты</h1>
        <small>{{ summary }}</small>
      </div>
      <button
        class="new-chat-button"
        type="button"
        :aria-label="createOpen ? 'Скрыть форму новой комнаты' : 'Новая комната'"
        :aria-expanded="createOpen"
        :title="createOpen ? 'Скрыть' : 'Новая комната'"
        @click="createOpen = !createOpen"
      >
        <AppIcon :name="createOpen ? 'close' : 'add'" />
      </button>
    </div>

    <div v-if="createOpen" class="new-conversation room-sidebar__create">
      <CallRoomCreateForm @created="created" @cancel="createOpen = false" />
    </div>

    <NuxtLink v-if="returnRoom" class="room-sidebar__return" :to="`/call?room=${returnRoom.roomId}`">
      <span class="room-sidebar__return-icon" aria-hidden="true"><AppIcon name="phone" /></span>
      <span class="room-sidebar__return-copy">
        <strong>Вернуться в звонок</strong>
        <small>«{{ callRoomTitle(returnRoom) }}»</small>
      </span>
      <AppIcon name="back" class="room-sidebar__return-arrow" />
    </NuxtLink>

    <p v-if="error" class="room-sidebar__error" role="alert">{{ error }}</p>

    <nav class="conversation-list" aria-label="Комнаты">
      <ConversationListSkeleton v-if="loading" />
      <template v-else>
        <button
          v-for="room in rooms"
          :key="room.roomId"
          type="button"
          class="conversation-row call-room-row"
          :class="{ active: room.roomId === selectedId, 'call-room-row--expired': room.status === 'expired' }"
          :aria-current="room.roomId === selectedId ? 'true' : undefined"
          @click="emit('select', room.roomId)"
        >
          <span class="conversation-avatar"><AppIcon name="phone" /></span>
          <span class="conversation-copy">
            <strong>{{ callRoomTitle(room) }}</strong>
            <small>{{ roomDetails(room) }}</small>
          </span>
          <span class="conversation-meta">
            <span v-if="room.roomId === activeRoomId" class="status-pill active">в звонке</span>
            <span v-else-if="room.status === 'expired'" class="status-pill">истекла</span>
          </span>
        </button>
        <div v-if="rooms.length === 0 && !createOpen" class="empty-conversations">
          <span class="empty-icon"><AppIcon name="phone" /></span>
          <h2>Пока нет комнат</h2>
          <p>Создайте комнату и отправьте ссылку — без вашего одобрения никто не войдёт.</p>
          <button class="button button--primary button--compact room-sidebar__empty-action" type="button" @click="createOpen = true">
            <AppIcon name="add" /> Создать комнату
          </button>
        </div>
      </template>
    </nav>
  </aside>
</template>
