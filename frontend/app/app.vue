<script setup lang="ts">
import { computed, onBeforeUnmount, provide, ref, watch } from 'vue'

import RoomCallAudio from './components/calls/rooms/RoomCallAudio.vue'
import AppUpdatePrompt from './components/ui/AppUpdatePrompt.vue'
import ExternalLinkMenu from './components/ui/ExternalLinkMenu.vue'
import { createRoomCallController, roomCallKey } from './presentation/composables/useRoomCall'

const nuxtApp = useNuxtApp()
const route = useRoute()
const roomCall = createRoomCallController(nuxtApp.$frontend)
provide(roomCallKey, roomCall)
// Sign-in screens show no call: it must not go on unseen, e.g. after signing out.
watch(() => route.meta.layout, layout => {
  if (layout === 'auth') roomCall.close()
})
onBeforeUnmount(roomCall.dispose)
const activatingUpdate = ref(false)
const updateFailed = ref(false)
const updateAvailable = computed(() => Boolean(nuxtApp.$pwa?.needRefresh))

async function activateUpdate(): Promise<void> {
  if (activatingUpdate.value || !nuxtApp.$pwa) return
  activatingUpdate.value = true
  updateFailed.value = false
  try {
    await nuxtApp.$pwa.updateServiceWorker(true)
  } catch {
    activatingUpdate.value = false
    updateFailed.value = true
  }
}
</script>

<template>
  <div class="app-root">
    <ExternalLinkMenu
      :links="nuxtApp.$frontend.externalLinks"
      :clipboard="nuxtApp.$frontend.clipboard"
    />
    <AppUpdatePrompt
      v-if="updateAvailable"
      :busy="activatingUpdate"
      :failed="updateFailed"
      @activate="activateUpdate"
    />
    <RoomCallAudio />
    <NuxtLayout>
      <NuxtPage />
    </NuxtLayout>
  </div>
</template>
