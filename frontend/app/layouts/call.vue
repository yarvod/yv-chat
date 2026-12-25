<script setup lang="ts">
import { useDarkSystemBars } from '../presentation/composables/useDarkSystemBars'

useDarkSystemBars()
</script>

<template>
  <main class="room-call">
    <!-- Always-dark full-viewport surface for the room call; no messenger chrome. -->
    <slot />
  </main>
</template>
