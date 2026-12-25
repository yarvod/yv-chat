<script setup lang="ts">
import { ref, watch } from 'vue'

import CallRoomParticipantsPicker from './CallRoomParticipantsPicker.vue'
import AppIcon from '../../../ui/AppIcon.vue'
import { MIN_CALL_ROOM_PARTICIPANTS, type CallRoom } from '../../../../domain/calls/call-room'

/** Title, size and validity of one room. */
const props = defineProps<{ room: CallRoom }>()
const emit = defineEmits<{ updated: [room: CallRoom] }>()

const DEFAULT_VALIDITY_MS = 7 * 24 * 60 * 60_000

const { $frontend } = useNuxtApp()
const busy = ref(false)
const notice = ref<{ text: string, error: boolean } | null>(null)
const title = ref('')
const maxParticipants = ref(MIN_CALL_ROOM_PARTICIPANTS)
const permanent = ref(true)
const expiresLocal = ref('')
const idPrefix = `room-settings-${props.room.roomId.slice(0, 8)}`

function toLocalInput(value: string): string {
  const date = new Date(value)
  const offset = date.getTimezoneOffset() * 60_000
  return new Date(date.getTime() - offset).toISOString().slice(0, 16)
}

function resetForm(room: CallRoom): void {
  title.value = room.title ?? ''
  maxParticipants.value = room.maxParticipants
  permanent.value = room.expiresAt === null
  expiresLocal.value = room.expiresAt === null ? '' : toLocalInput(room.expiresAt)
}

watch(() => props.room, resetForm, { immediate: true })
watch(() => props.room.roomId, () => { notice.value = null })
// An empty date field is a blank box on phones, so offer a week to adjust.
watch(permanent, (isPermanent) => {
  if (isPermanent || expiresLocal.value) return
  expiresLocal.value = toLocalInput(new Date(Date.now() + DEFAULT_VALIDITY_MS).toISOString())
})

async function save(): Promise<void> {
  if (busy.value) return
  busy.value = true
  notice.value = null
  const expiresAt = permanent.value || !expiresLocal.value
    ? null
    : new Date(expiresLocal.value).toISOString()
  try {
    const updated = await $frontend.updateCallRoomSettings.execute(props.room.roomId, {
      title: title.value.trim() || null,
      maxParticipants: maxParticipants.value,
      expiresAt,
    })
    emit('updated', updated)
    notice.value = { text: 'Настройки сохранены.', error: false }
  } catch {
    notice.value = { text: 'Не удалось сохранить настройки. Проверьте срок: он должен быть в будущем.', error: true }
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <form class="settings-card call-room-form" :aria-labelledby="`${idPrefix}-title`" @submit.prevent="save">
    <div class="settings-card__heading call-room-card-heading">
      <span class="settings-icon"><AppIcon name="settings" /></span>
      <div>
        <h2 :id="`${idPrefix}-title`">Настройки</h2>
        <p>Название, размер комнаты и срок действия.</p>
      </div>
    </div>
    <label>
      <span>Название</span>
      <input v-model="title" name="room-title" maxlength="80" placeholder="Звонок" autocomplete="off">
    </label>
    <div class="field">
      <span :id="`${idPrefix}-participants`">Максимум участников</span>
      <CallRoomParticipantsPicker v-model="maxParticipants" :labelledby="`${idPrefix}-participants`" :disabled="busy" />
    </div>
    <label class="switch-row call-room-switch">
      <span>Бессрочная комната</span>
      <input v-model="permanent" type="checkbox" name="room-permanent"><i />
    </label>
    <label v-if="!permanent">
      <span>Действует до</span>
      <input v-model="expiresLocal" type="datetime-local" name="room-expires-at" required>
    </label>
    <small class="muted">Название видит сервер: не пишите в нём ничего секретного.</small>
    <p
      v-if="notice"
      class="settings-message call-room-notice"
      :class="{ 'call-room-notice--error': notice.error }"
      :role="notice.error ? 'alert' : 'status'"
    >
      {{ notice.text }}
    </p>
    <div class="call-room-form__actions">
      <button class="button button--primary button--compact" type="submit" :disabled="busy">
        {{ busy ? 'Сохраняем…' : 'Сохранить' }}
      </button>
    </div>
  </form>
</template>
