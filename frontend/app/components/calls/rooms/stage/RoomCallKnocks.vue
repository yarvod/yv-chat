<script setup lang="ts">
import { computed } from 'vue'

import type { CallWaitingGuest } from '../../../../domain/calls/call-room'
import { knockText, participantInitial } from '../../../../presentation/calls/call-room-view'

/** Host-only "knock" toasts for guests asking to enter, newest last. */
const props = defineProps<{
  guests: CallWaitingGuest[]
  /** Guest ids with an admit/reject request in flight. */
  pending: string[]
}>()
const emit = defineEmits<{
  admit: [guest: CallWaitingGuest]
  reject: [guest: CallWaitingGuest]
  'open-panel': []
}>()

const VISIBLE = 3
const visible = computed(() => props.guests.slice(0, VISIBLE))
const hidden = computed(() => Math.max(0, props.guests.length - VISIBLE))
</script>

<template>
  <section class="room-call-knocks" aria-label="Просят войти" aria-live="polite">
    <article
      v-for="guest in visible"
      :key="guest.participantId"
      class="room-call-knock"
      :aria-label="knockText(guest)"
    >
      <span class="room-call-knock__avatar" aria-hidden="true">{{ participantInitial(guest.displayName) }}</span>
      <p class="room-call-knock__text">{{ knockText(guest) }}</p>
      <div class="room-call-knock__actions">
        <button
          class="room-call-knock__button room-call-knock__button--admit"
          type="button"
          :disabled="pending.includes(guest.guestId)"
          @click="emit('admit', guest)"
        >
          Впустить
        </button>
        <button
          class="room-call-knock__button"
          type="button"
          :disabled="pending.includes(guest.guestId)"
          :aria-label="`Отклонить: ${guest.displayName}`"
          @click="emit('reject', guest)"
        >
          Отклонить
        </button>
      </div>
    </article>
    <button v-if="hidden > 0" class="room-call-knocks__more" type="button" @click="emit('open-panel')">
      Ещё {{ hidden }} ждут входа
    </button>
  </section>
</template>
