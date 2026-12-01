<script setup lang="ts">
import BrandMark from '../components/ui/BrandMark.vue'
</script>

<template>
  <main class="call-layout">
    <header class="call-layout__brand"><BrandMark /><strong>yv-chat</strong></header>
    <section class="call-layout__stage"><slot /></section>
  </main>
</template>
