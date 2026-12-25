<script setup lang="ts">
import { onBeforeUnmount, onMounted } from 'vue'

import RoomRemoteAudio from './stage/RoomRemoteAudio.vue'
import { useRoomCall } from '../../../presentation/composables/useRoomCall'

/** The sound of the room call. Lives in the app root, so changing screens never interrupts it. */
const { call, playRequest, playAudio, markAudio } = useRoomCall()

/** Mobile browsers pause media elements in the background and do not always resume them. */
function pageVisibilityChanged(): void {
  if (document.visibilityState === 'visible') playAudio()
}

onMounted(() => document.addEventListener('visibilitychange', pageVisibilityChanged))
onBeforeUnmount(() => document.removeEventListener('visibilitychange', pageVisibilityChanged))
</script>

<template>
  <RoomRemoteAudio
    v-for="remote in call.remotes"
    :key="remote.participantId"
    :stream="remote.audio"
    :play-request="playRequest"
    @blocked="markAudio(remote.participantId, true)"
    @playing="markAudio(remote.participantId, false)"
  />
</template>
