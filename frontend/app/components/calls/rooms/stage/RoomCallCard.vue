<script setup lang="ts">
import BrandMark from '../../../ui/BrandMark.vue'

/** Centered card for every phase outside the live call: loading, waiting, ended. */
withDefaults(defineProps<{
  title: string
  text?: string | null
  /** `pulse`: calm waiting rings around the initial; `spinner`: short loading. */
  indicator?: 'pulse' | 'spinner' | null
  initial?: string | null
  tone?: 'default' | 'error'
}>(), { text: null, indicator: null, initial: null, tone: 'default' })
</script>

<template>
  <section class="room-call-card" :class="{ 'room-call-card--error': tone === 'error' }" aria-live="polite">
    <div v-if="indicator === 'pulse'" class="room-call-card__pulse" aria-hidden="true">
      <i /><i /><span>{{ initial ?? '' }}</span>
    </div>
    <span v-else-if="indicator === 'spinner'" class="room-call-card__spinner" aria-hidden="true" />
    <BrandMark v-else size="small" />
    <h1 class="room-call-card__title">{{ title }}</h1>
    <p v-if="text" class="room-call-card__text" role="status">{{ text }}</p>
    <div v-if="$slots.default" class="room-call-card__actions"><slot /></div>
    <small v-if="$slots.footer" class="room-call-card__footer"><slot name="footer" /></small>
  </section>
</template>
