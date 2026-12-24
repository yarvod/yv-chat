<script setup lang="ts">
import { computed } from 'vue'

import AppIcon from '../../../ui/AppIcon.vue'
import { participantInitial, ROOM_SECURITY_NOTE } from '../../../../presentation/calls/call-room-view'

/**
 * Pre-join screen. The join click is also where the browser asks for the
 * microphone (and camera), so the later capture needs no user gesture.
 * No device is captured here: the preview shows only the participant's initial.
 */
const props = defineProps<{
  /** guest: first visit by link; host: room owner; return: guest with live access. */
  mode: 'guest' | 'host' | 'return'
  roomTitle: string | null
  busy: boolean
  message: string | null
  /** The host's way back: the room this call belongs to. */
  roomsTarget: string
}>()
const name = defineModel<string>('name', { required: true })
const microphone = defineModel<boolean>('microphone', { required: true })
const camera = defineModel<boolean>('camera', { required: true })
const emit = defineEmits<{ submit: [] }>()

const initial = computed(() => participantInitial(name.value || 'Вы'))
const canSubmit = computed(() => !props.busy && (props.mode !== 'guest' || name.value.trim().length > 0))
const heading = computed(() => {
  if (props.mode === 'guest') return 'Звонок по приглашению'
  return props.roomTitle ?? 'Звонок'
})
const SUBMIT_TEXT = { guest: 'Попросить войти', host: 'Войти в звонок', return: 'Вернуться в звонок' } as const
const lead = computed(() => ({
  guest: 'Как вас представить? Организатор увидит это имя и решит, впустить ли вас.',
  host: 'Проверьте микрофон и камеру — и входите. Гости ждут вашего одобрения.',
  return: `Вы уже представились как «${name.value}».`,
})[props.mode])
const submitText = computed(() => (props.busy ? 'Подключаемся…' : SUBMIT_TEXT[props.mode]))

function submit(): void {
  if (canSubmit.value) emit('submit')
}
</script>

<template>
  <form class="room-call-prejoin" aria-labelledby="room-call-prejoin-title" @submit.prevent="submit">
    <div class="room-call-prejoin__preview" :class="{ 'room-call-prejoin__preview--camera': camera }">
      <span class="room-call-prejoin__avatar" aria-hidden="true">{{ initial }}</span>
      <small class="room-call-prejoin__device-note">
        {{ microphone ? 'Микрофон включён' : 'Микрофон выключен' }} · {{ camera ? 'камера включится при входе' : 'камера выключена' }}
      </small>
      <div class="room-call-prejoin__toggles">
        <button
          class="room-call-control room-call-control--compact"
          :class="{ 'room-call-control--off': !microphone }"
          type="button"
          aria-label="Микрофон при входе"
          :aria-pressed="microphone"
          :title="microphone ? 'Войти с выключенным микрофоном' : 'Войти с включённым микрофоном'"
          @click="microphone = !microphone"
        >
          <span class="room-call-control__icon"><AppIcon :name="microphone ? 'microphone' : 'microphone-off'" /></span>
        </button>
        <button
          class="room-call-control room-call-control--compact"
          :class="{ 'room-call-control--off': !camera }"
          type="button"
          aria-label="Камера при входе"
          :aria-pressed="camera"
          :title="camera ? 'Войти без камеры' : 'Включить камеру при входе'"
          @click="camera = !camera"
        >
          <span class="room-call-control__icon"><AppIcon :name="camera ? 'camera' : 'camera-off'" /></span>
        </button>
      </div>
    </div>

    <div class="room-call-prejoin__form">
      <p class="room-call-prejoin__eyebrow">{{ mode === 'host' ? 'Ваша комната' : 'Звонок по ссылке' }}</p>
      <h1 id="room-call-prejoin-title">{{ heading }}</h1>
      <p class="room-call-prejoin__lead">{{ lead }}</p>
      <label v-if="mode === 'guest'" class="room-call-prejoin__field">
        <span>Ваше имя</span>
        <input
          v-model="name"
          name="guest-name"
          maxlength="40"
          required
          autocomplete="nickname"
          enterkeyhint="go"
          placeholder="Например, Анна"
          aria-label="Ваше имя"
        >
      </label>
      <button class="button button--primary button--block" type="submit" :disabled="!canSubmit">
        <AppIcon name="phone" /> {{ submitText }}
      </button>
      <NuxtLink v-if="mode === 'host'" class="text-button room-call-prejoin__back" :to="roomsTarget">
        <AppIcon name="back" /> К комнатам
      </NuxtLink>
      <p v-if="message" class="room-call-prejoin__message" role="alert">{{ message }}</p>
      <small class="room-call-prejoin__note">{{ ROOM_SECURITY_NOTE }}</small>
    </div>
  </form>
</template>
