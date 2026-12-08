<script setup lang="ts">
import { computed } from 'vue'

import AppIcon from '../../../ui/AppIcon.vue'
import type { RoomCallState } from '../../../../application/calls/rooms/room-call-service'
import { roomMicrophoneControl } from '../../../../presentation/calls/call-room-view'

const props = defineProps<{
  call: RoomCallState
  screenShareSupported: boolean
  panelOpen: boolean
  /** Guests asking to enter; shown as a badge for the host. */
  waitingCount: number
}>()
const emit = defineEmits<{
  'toggle-microphone': []
  'toggle-camera': []
  'toggle-screen': []
  'toggle-panel': []
  leave: []
}>()

const mediaReady = computed(() => props.call.media === 'ready')
const microphone = computed(() => roomMicrophoneControl(props.call))
const peopleLabel = computed(() => (
  props.waitingCount > 0
    ? `Участники и настройки. Ждут входа: ${props.waitingCount}`
    : 'Участники и настройки'
))
</script>

<template>
  <div class="room-call__controls" role="toolbar" aria-label="Управление звонком">
    <button
      class="room-call-control"
      :class="{
        'room-call-control--off': !microphone.pressed && !microphone.unavailable,
        'room-call-control--alert': microphone.unavailable,
      }"
      type="button"
      :aria-label="microphone.label"
      :aria-pressed="microphone.unavailable ? undefined : microphone.pressed"
      :title="microphone.hint"
      :disabled="!mediaReady"
      @click="emit('toggle-microphone')"
    >
      <span class="room-call-control__icon">
        <AppIcon :name="microphone.icon" />
        <i v-if="microphone.unavailable" class="room-call-control__badge room-call-control__badge--alert" aria-hidden="true">!</i>
      </span>
      <span class="room-call-control__label" aria-hidden="true">Микрофон</span>
    </button>
    <button
      class="room-call-control"
      :class="{ 'room-call-control--off': !call.cameraEnabled }"
      type="button"
      aria-label="Камера"
      :aria-pressed="call.cameraEnabled"
      :title="call.cameraEnabled ? 'Выключить камеру' : 'Включить камеру'"
      :disabled="!mediaReady"
      @click="emit('toggle-camera')"
    >
      <span class="room-call-control__icon"><AppIcon :name="call.cameraEnabled ? 'camera' : 'camera-off'" /></span>
      <span class="room-call-control__label" aria-hidden="true">Камера</span>
    </button>
    <button
      v-if="screenShareSupported"
      class="room-call-control"
      :class="{ 'room-call-control--active': call.screenSharing }"
      type="button"
      aria-label="Показ экрана"
      :aria-pressed="call.screenSharing"
      :title="call.screenSharing ? 'Остановить показ экрана' : 'Показать экран'"
      :disabled="!mediaReady"
      @click="emit('toggle-screen')"
    >
      <span class="room-call-control__icon"><AppIcon name="screen-share" /></span>
      <span class="room-call-control__label" aria-hidden="true">{{ call.screenSharing ? 'Стоп' : 'Экран' }}</span>
    </button>
    <button
      class="room-call-control"
      :class="{ 'room-call-control--selected': panelOpen }"
      type="button"
      :aria-label="peopleLabel"
      :aria-expanded="panelOpen"
      aria-controls="room-call-panel"
      @click="emit('toggle-panel')"
    >
      <span class="room-call-control__icon">
        <AppIcon name="users" />
        <i v-if="waitingCount > 0" class="room-call-control__badge" aria-hidden="true">{{ waitingCount }}</i>
      </span>
      <span class="room-call-control__label" aria-hidden="true">Участники</span>
    </button>
    <button class="room-call-control room-call-control--leave" type="button" aria-label="Выйти из звонка" title="Выйти из звонка" @click="emit('leave')">
      <span class="room-call-control__icon"><AppIcon name="phone-off" /></span>
      <span class="room-call-control__label" aria-hidden="true">Выйти</span>
    </button>
  </div>
</template>
