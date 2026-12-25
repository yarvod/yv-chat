<script setup lang="ts">
import { computed } from 'vue'

import AppIcon from '../../ui/AppIcon.vue'
import type { RoomCallState } from '../../../application/calls/rooms/room-call-service'
import type { CallWaitingGuest } from '../../../domain/calls/call-room'
import { knockText, roomMicrophoneControl } from '../../../presentation/calls/call-room-view'

/** The minimized room call; looks like the bar of a personal call (VoiceCallMiniBar). */
const props = defineProps<{
  title: string
  status: string
  call: RoomCallState
  ended: boolean
  /** Guests asking to enter; the host answers without expanding the call. */
  knocks: CallWaitingGuest[]
  pendingGuests: string[]
}>()
const emit = defineEmits<{
  expand: []
  close: []
  'resume-audio': []
  'toggle-microphone': []
  'toggle-camera': []
  'toggle-screen': []
  admit: [guest: CallWaitingGuest]
  reject: [guest: CallWaitingGuest]
}>()

const mediaReady = computed(() => props.call.media === 'ready')
const microphone = computed(() => roomMicrophoneControl(props.call))
const knock = computed(() => props.knocks[0] ?? null)
</script>

<template>
  <aside
    class="voice-call-mini room-call-mini"
    role="region"
    aria-label="Текущий звонок"
    @pointerdown="emit('resume-audio')"
  >
    <button class="voice-call-mini__main" type="button" :aria-label="`Развернуть звонок «${title}»`" @click="emit('expand')">
      <span class="voice-call-mini__avatar" aria-hidden="true"><AppIcon :name="ended ? 'phone-off' : 'users'" /></span>
      <span class="voice-call-mini__copy">
        <strong>{{ title }}</strong>
        <small aria-live="polite">{{ status }}</small>
      </span>
      <AppIcon name="expand" />
    </button>

    <div class="voice-call-mini__actions">
      <button v-if="ended" class="voice-call-mini__action" type="button" aria-label="Закрыть" @click="emit('close')">
        <AppIcon name="close" />
      </button>
      <template v-else>
        <button
          v-if="call.screenSharing"
          class="voice-call-mini__action voice-call-mini__action--sharing"
          type="button"
          aria-label="Остановить показ экрана"
          @click="emit('toggle-screen')"
        >
          <AppIcon name="screen-share" />
        </button>
        <button
          class="voice-call-mini__action"
          :class="{ 'voice-call-mini__action--muted': !call.cameraEnabled }"
          type="button"
          aria-label="Камера"
          :aria-pressed="call.cameraEnabled"
          :title="call.cameraEnabled ? 'Выключить камеру' : 'Включить камеру'"
          :disabled="!mediaReady"
          @click="emit('toggle-camera')"
        >
          <AppIcon :name="call.cameraEnabled ? 'camera' : 'camera-off'" />
        </button>
        <button
          class="voice-call-mini__action"
          :class="{ 'voice-call-mini__action--muted': !microphone.pressed }"
          type="button"
          :aria-label="microphone.label"
          :aria-pressed="microphone.unavailable ? undefined : microphone.pressed"
          :title="microphone.hint"
          :disabled="!mediaReady"
          @click="emit('toggle-microphone')"
        >
          <AppIcon :name="microphone.icon" />
        </button>
        <button
          class="voice-call-mini__action voice-call-mini__action--reject"
          type="button"
          aria-label="Выйти из звонка"
          title="Выйти из звонка"
          @click="emit('close')"
        >
          <AppIcon name="phone-off" />
        </button>
      </template>
    </div>

    <div v-if="knock" class="room-call-mini__knock" role="group" :aria-label="knockText(knock)">
      <p aria-live="polite">
        {{ knockText(knock) }}<span v-if="knocks.length > 1"> · ещё {{ knocks.length - 1 }}</span>
      </p>
      <button class="button button--compact" type="button" :disabled="pendingGuests.includes(knock.guestId)" @click="emit('reject', knock)">
        Отклонить
      </button>
      <button class="button button--primary button--compact" type="button" :disabled="pendingGuests.includes(knock.guestId)" @click="emit('admit', knock)">
        Впустить
      </button>
    </div>
  </aside>
</template>
