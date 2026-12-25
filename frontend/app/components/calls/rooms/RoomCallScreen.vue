<script setup lang="ts">
import { computed } from 'vue'

import CallRoomStage from './CallRoomStage.vue'
import RoomCallCard from './stage/RoomCallCard.vue'
import {
  callRoomCanRejoin,
  callRoomEndTextFor,
  callRoomEndTitle,
  callRoomStatusText,
  participantInitial,
  ROOM_SECURITY_NOTE,
} from '../../../presentation/calls/call-room-view'
import { useRoomCall } from '../../../presentation/composables/useRoomCall'

/** The entered room at full size: waiting, the live stage or the end of the call. */
defineProps<{
  /** There is a messenger to go on using next to the call. */
  canMinimize: boolean
}>()
const emit = defineEmits<{ minimize: [], leave: [] }>()

const roomCall = useRoomCall()
const {
  audioBlocked,
  call,
  ending,
  entry,
  inCall,
  inviteLink,
  isHost,
  notice,
  pendingGuests,
  room,
  roomLoad,
  screenShareSupported,
  session,
  title,
} = roomCall

const waitingText = computed(() => (
  session.value.status === 'joined' && session.value.connection === 'open'
    ? 'Организатор ещё не подключился. Звонок начнётся, как только он войдёт.'
    : callRoomStatusText(session.value)
))
const waitingInitial = computed(() => participantInitial(
  session.value.you?.displayName ?? entry.value?.displayName ?? '',
))
</script>

<template>
  <CallRoomStage
    v-if="inCall"
    :call="call"
    :session="session"
    :title="title"
    :is-host="isHost"
    :can-minimize="canMinimize"
    :audio-blocked="audioBlocked"
    :screen-share-supported="screenShareSupported"
    :invite-link="inviteLink"
    :room="room"
    :room-load="roomLoad"
    :pending-guests="pendingGuests"
    :ending="ending"
    :notice="notice"
    @minimize="emit('minimize')"
    @resume-audio="roomCall.playAudio"
    @toggle-microphone="roomCall.toggleMicrophone"
    @toggle-camera="roomCall.toggleCamera"
    @toggle-screen="roomCall.toggleScreenShare"
    @leave="emit('leave')"
    @admit="roomCall.decide($event, true)"
    @reject="roomCall.decide($event, false)"
    @end-call="roomCall.endForEveryone"
    @room-updated="roomCall.roomUpdated"
    @retry-room="roomCall.loadRoom"
    @copy-link="roomCall.copyInviteLink"
    @dismiss-notice="roomCall.dismissNotice"
  />

  <div v-else class="room-call__center">
    <RoomCallCard
      v-if="session.ended !== null"
      :title="callRoomEndTitle(session.ended)"
      :text="session.ended === 'left' ? null : callRoomEndTextFor(session.ended, isHost)"
    >
      <button v-if="callRoomCanRejoin(session.ended)" class="button button--primary button--block" type="button" @click="roomCall.rejoin">
        {{ session.ended === 'replaced' ? 'Открыть звонок здесь' : 'Вернуться в звонок' }}
      </button>
      <slot name="ended" />
    </RoomCallCard>

    <RoomCallCard
      v-else
      :title="title"
      :text="waitingText"
      :indicator="session.status === null ? 'spinner' : 'pulse'"
      :initial="waitingInitial"
    >
      <p v-if="session.status !== null" class="room-call-card__hint">
        Микрофон и камера включатся только в звонке.
      </p>
      <button class="button button--compact room-call-card__leave" type="button" @click="emit('leave')">Выйти</button>
      <template #footer>{{ ROOM_SECURITY_NOTE }}</template>
    </RoomCallCard>
  </div>
</template>
