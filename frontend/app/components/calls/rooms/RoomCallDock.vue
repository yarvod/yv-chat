<script setup lang="ts">
import { computed, watch } from 'vue'

import RoomCallMiniBar from './RoomCallMiniBar.vue'
import RoomCallOverlay from './RoomCallOverlay.vue'
import { guestsAwaitingApproval, roomCallBarStatus } from '../../../presentation/calls/call-room-view'
import { useRoomCall } from '../../../presentation/composables/useRoomCall'

/** The room call inside the messenger: a bar above every section, or the full call over it. */
const { $frontend } = useNuxtApp()
const route = useRoute()
const roomCall = useRoomCall()
const { audioBlocked, call, entry, expanded, isHost, notice, pendingGuests, room, session, title } = roomCall

const knocks = computed(() => (
  isHost.value && session.value.ended === null ? guestsAwaitingApproval(session.value) : []
))
const status = computed(() => roomCallBarStatus({
  session: session.value,
  call: call.value,
  audioBlocked: audioBlocked.value,
  notice: notice.value,
  maxParticipants: room.value?.maxParticipants ?? session.value.maxParticipants,
}))

function expand(): void {
  $frontend.haptics.perform('selection')
  roomCall.expand()
}

function minimize(): void {
  $frontend.haptics.perform('selection')
  roomCall.collapse()
}

function resumeAudio(): void {
  if (audioBlocked.value) roomCall.playAudio()
}

// The system back gesture or an opened notification changes the screen under the call: show it.
watch(() => route.fullPath, () => roomCall.collapse())
</script>

<template>
  <RoomCallOverlay v-if="entry && expanded" :title="title" @minimize="minimize" @close="roomCall.close" />
  <!-- The bar keeps its place under the full call, or the page below would jump on every switch. -->
  <RoomCallMiniBar
    v-if="entry"
    :inert="expanded || undefined"
    :title="title"
    :status="status"
    :call="call"
    :ended="session.ended !== null"
    :knocks="knocks"
    :pending-guests="pendingGuests"
    @expand="expand"
    @close="roomCall.close"
    @resume-audio="resumeAudio"
    @toggle-microphone="roomCall.toggleMicrophone"
    @toggle-camera="roomCall.toggleCamera"
    @toggle-screen="roomCall.toggleScreenShare"
    @admit="roomCall.decide($event, true)"
    @reject="roomCall.decide($event, false)"
  />
</template>
