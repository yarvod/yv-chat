<script setup lang="ts">
import { computed } from 'vue'

import AppIcon from '../../../ui/AppIcon.vue'
import type { CallRoomGuest } from '../../../../domain/calls/call-room'
import { formatRoomDate } from '../../../../presentation/calls/call-room-view'

const props = defineProps<{
  guests: CallRoomGuest[]
  busy: boolean
  loadFailed: boolean
  notice: { text: string, error: boolean } | null
}>()
const emit = defineEmits<{ admit: [guest: CallRoomGuest], revoke: [guest: CallRoomGuest] }>()

const waiting = computed(() => props.guests.filter(item => item.status === 'waiting'))
const admitted = computed(() => props.guests.filter(item => item.status === 'admitted'))

function initial(guest: CallRoomGuest): string {
  return guest.displayName.trim().slice(0, 1).toUpperCase() || '?'
}
</script>

<template>
  <section class="settings-card call-room-guests" aria-labelledby="call-room-guests-title">
    <div class="settings-card__heading call-room-card-heading">
      <span class="settings-icon"><AppIcon name="users" /></span>
      <div>
        <h2 id="call-room-guests-title">Гости</h2>
        <p>Список обновляется автоматически.</p>
      </div>
      <span v-if="waiting.length > 0" class="status-pill">ждут: {{ waiting.length }}</span>
    </div>
    <p v-if="loadFailed" class="settings-message call-room-notice call-room-notice--error" role="alert">Не удалось загрузить гостей.</p>
    <p v-if="notice" class="settings-message call-room-notice" :class="{ 'call-room-notice--error': notice.error }" role="status">{{ notice.text }}</p>

    <p v-if="guests.length === 0 && !loadFailed" class="call-room-hint">
      Пока никто не просился войти. Отправьте ссылку — гости появятся здесь, и вы решите, кого впустить.
    </p>

    <template v-if="waiting.length > 0 || admitted.length > 0">
      <div class="call-room-subheading">
        <h3>Ждут одобрения</h3>
        <span>{{ waiting.length }}</span>
      </div>
      <div v-if="waiting.length > 0" class="device-session-list">
        <article v-for="guest in waiting" :key="guest.guestId" class="device-session-row call-room-guest-row--waiting">
          <span class="call-room-guest-avatar" aria-hidden="true">{{ initial(guest) }}</span>
          <div class="device-session-main">
            <strong>{{ guest.displayName }}</strong>
            <small>Попросился {{ formatRoomDate(guest.createdAt) }}</small>
          </div>
          <div class="device-session-actions">
            <button class="button button--primary button--compact" type="button" :disabled="busy" @click="emit('admit', guest)">Впустить</button>
            <button class="button button--compact" type="button" :disabled="busy" @click="emit('revoke', guest)">Отклонить</button>
          </div>
        </article>
      </div>
      <p v-else class="call-room-empty-note">Никто не ждёт.</p>
    </template>

    <div v-if="admitted.length > 0" class="call-room-subheading">
      <h3>Имеют доступ</h3>
      <span>{{ admitted.length }}</span>
    </div>
    <div v-if="admitted.length > 0" class="device-session-list">
      <article v-for="guest in admitted" :key="guest.guestId" class="device-session-row current">
        <span class="call-room-guest-avatar" aria-hidden="true">{{ initial(guest) }}</span>
        <div class="device-session-main">
          <strong>{{ guest.displayName }}</strong>
          <small>Доступ до {{ formatRoomDate(guest.expiresAt) }}</small>
        </div>
        <div class="device-session-actions">
          <button class="text-button danger-text" type="button" :disabled="busy" @click="emit('revoke', guest)">Закрыть доступ</button>
        </div>
      </article>
    </div>
  </section>
</template>
