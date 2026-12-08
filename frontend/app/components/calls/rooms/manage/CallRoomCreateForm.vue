<script setup lang="ts">
import { ref } from 'vue'

import CallRoomParticipantsPicker from './CallRoomParticipantsPicker.vue'
import { MIN_CALL_ROOM_PARTICIPANTS, type CallRoom } from '../../../../domain/calls/call-room'
import { useCallRoomLinks } from '../../../../presentation/composables/useCallRoomLinks'

const emit = defineEmits<{ created: [room: CallRoom], cancel: [] }>()

const { $frontend } = useNuxtApp()
const links = useCallRoomLinks()
const title = ref('')
const maxParticipants = ref(MIN_CALL_ROOM_PARTICIPANTS)
const creating = ref(false)
const error = ref<string | null>(null)

async function create(): Promise<void> {
  if (creating.value) return
  creating.value = true
  error.value = null
  try {
    const result = await $frontend.createCallRoom.execute({
      title: title.value.trim() || null,
      maxParticipants: maxParticipants.value,
      expiresAt: null,
    })
    links.set(result.room.roomId, $frontend.buildCallRoomLink.execute(result.linkSecret))
    title.value = ''
    emit('created', result.room)
  } catch {
    error.value = 'Не удалось создать комнату. Возможно, достигнут лимит комнат.'
  } finally {
    creating.value = false
  }
}
</script>

<template>
  <form class="call-room-form call-room-create" aria-labelledby="new-room-form-title" @submit.prevent="create">
    <strong id="new-room-form-title" class="call-room-create__title">Новая комната</strong>
    <label>
      <span>Название</span>
      <input v-model="title" name="new-room-title" maxlength="80" placeholder="Необязательно" autocomplete="off">
    </label>
    <div class="field">
      <span id="new-room-participants-label">Максимум участников</span>
      <CallRoomParticipantsPicker v-model="maxParticipants" labelledby="new-room-participants-label" :disabled="creating" />
    </div>
    <small class="muted">Название видит сервер: не пишите в нём ничего секретного.</small>
    <p v-if="error" class="settings-message call-room-notice call-room-notice--error" role="alert">{{ error }}</p>
    <div class="call-room-form__actions">
      <button class="button button--primary button--compact" type="submit" :disabled="creating">
        {{ creating ? 'Создаём…' : 'Создать комнату' }}
      </button>
      <button class="text-button" type="button" :disabled="creating" @click="emit('cancel')">Отмена</button>
    </div>
  </form>
</template>
