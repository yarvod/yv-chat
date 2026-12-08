<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue'

/**
 * Plays one participant's audio on a dedicated element. The stream holds audio
 * tracks only: an element that also holds a frameless video track (camera off)
 * stays at HAVE_NOTHING and would never start, so the remote would be silent.
 */
const props = defineProps<{
  stream: MediaStream | null
  /** Bumped by an explicit user action ("Включить звук") to retry play(). */
  playRequest: number
}>()
const emit = defineEmits<{ blocked: [], playing: [] }>()

const audio = ref<HTMLAudioElement | null>(null)

function play(): void {
  const element = audio.value
  if (element === null || props.stream === null) return
  let playback: Promise<void> | undefined
  try {
    playback = element.play()
  } catch {
    emit('blocked')
    return
  }
  // Autoplay policy may reject play() without a gesture: the stage then offers a button.
  void Promise.resolve(playback).then(() => emit('playing'), () => emit('blocked'))
}

watch([() => props.stream, audio], ([stream, element]) => {
  if (element === null) return
  if (element.srcObject !== stream) element.srcObject = stream
  play()
}, { immediate: true, flush: 'post' })
watch(() => props.playRequest, play)
onBeforeUnmount(() => {
  if (audio.value !== null) audio.value.srcObject = null
})
</script>

<template>
  <audio ref="audio" class="room-call__audio" autoplay />
</template>
