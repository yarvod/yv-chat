<script setup lang="ts">
import { computed, ref } from 'vue'

import type { RoomCallState } from '../../../application/calls/rooms/room-call-service'
import { roomMediaErrorText, roomPeerStateText } from '../../../presentation/calls/call-room-view'
import RoomVideoTile from './RoomVideoTile.vue'

const props = defineProps<{
  call: RoomCallState
  preview: MediaStream | null
  localName: string
  screenShareSupported: boolean
}>()
const emit = defineEmits<{
  'toggle-microphone': []
  'toggle-camera': []
  'toggle-screen': []
  leave: []
}>()

const audioBlocked = ref(false)
const playRequest = ref(0)
const errorText = computed(() => (
  props.call.mediaError === null ? null : roomMediaErrorText(props.call.mediaError)
))

function unblockAudio(): void {
  audioBlocked.value = false
  playRequest.value += 1
}
</script>

<template>
  <section class="room-stage" aria-label="Звонок">
    <div class="room-stage__grid" :data-count="call.remotes.length + 1">
      <RoomVideoTile :stream="preview" :label="`${localName} (вы)`" local :status="call.microphoneEnabled ? null : 'микрофон выключен'" />
      <RoomVideoTile
        v-for="remote in call.remotes"
        :key="remote.participantId"
        :stream="remote.stream"
        :label="remote.displayName"
        :status="roomPeerStateText(remote.peerState, remote.connected)"
        :play-request="playRequest"
        @blocked="audioBlocked = true"
      />
    </div>
    <p v-if="call.remotes.length === 0" class="muted">Пока вы одни. Остальные появятся здесь, когда подключатся.</p>
    <p v-if="errorText" class="settings-message" role="status">{{ errorText }}</p>
    <button v-if="audioBlocked" class="button button--primary" type="button" @click="unblockAudio">Включить звук</button>
    <div class="room-stage__controls" role="toolbar" aria-label="Управление звонком">
      <button class="button button--compact" type="button" :aria-pressed="call.microphoneEnabled" :disabled="call.media !== 'ready'" @click="emit('toggle-microphone')">
        {{ call.microphoneEnabled ? 'Выключить микрофон' : 'Включить микрофон' }}
      </button>
      <button class="button button--compact" type="button" :aria-pressed="call.cameraEnabled" :disabled="call.media !== 'ready'" @click="emit('toggle-camera')">
        {{ call.cameraEnabled ? 'Выключить камеру' : 'Включить камеру' }}
      </button>
      <button v-if="screenShareSupported" class="button button--compact" type="button" :aria-pressed="call.screenSharing" :disabled="call.media !== 'ready'" @click="emit('toggle-screen')">
        {{ call.screenSharing ? 'Остановить показ' : 'Показать экран' }}
      </button>
      <button class="button button--compact danger-text" type="button" @click="emit('leave')">Выйти</button>
    </div>
  </section>
</template>
