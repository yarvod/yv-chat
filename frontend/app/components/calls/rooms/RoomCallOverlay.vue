<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'

import RoomCallScreen from './RoomCallScreen.vue'
import { useDarkSystemBars } from '../../../presentation/composables/useDarkSystemBars'

/** The expanded call over the messenger, which stays loaded underneath. */
defineProps<{ title: string }>()
const emit = defineEmits<{ minimize: [], close: [] }>()

useDarkSystemBars()

const root = ref<HTMLElement | null>(null)
const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null

onMounted(() => root.value?.focus({ preventScroll: true }))
onUnmounted(() => {
  if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true })
})
</script>

<template>
  <section
    ref="root"
    class="room-call room-call--overlay"
    role="dialog"
    aria-modal="true"
    :aria-label="title"
    tabindex="-1"
  >
    <div class="room-call__screen">
      <RoomCallScreen can-minimize @minimize="emit('minimize')" @leave="emit('close')">
        <template #ended>
          <button class="button button--block" type="button" @click="emit('close')">Закрыть</button>
        </template>
      </RoomCallScreen>
    </div>
  </section>
</template>
