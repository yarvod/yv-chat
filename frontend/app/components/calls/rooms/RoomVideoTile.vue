<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue'

const props = defineProps<{
  stream: MediaStream | null
  label: string
  local?: boolean
  status?: string | null
  playRequest?: number
}>()
const emit = defineEmits<{ blocked: [] }>()

const video = ref<HTMLVideoElement | null>(null)
const hasVideo = ref(false)
let detach: (() => void) | null = null

function refreshVideo(): void {
  hasVideo.value = props.stream?.getVideoTracks().some(
    track => track.readyState === 'live' && !track.muted,
  ) ?? false
}

function play(): void {
  const element = video.value
  if (element === null || props.stream === null) return
  const blocked = (): void => {
    if (!props.local) emit('blocked')
  }
  try {
    void Promise.resolve(element.play()).catch(blocked)
  } catch {
    blocked()
  }
}

function attach(stream: MediaStream | null): void {
  detach?.()
  detach = null
  const element = video.value
  if (element !== null) element.srcObject = stream
  refreshVideo()
  if (stream === null) return
  const tracked = new Set<MediaStreamTrack>()
  const watchTrack = (track: MediaStreamTrack): void => {
    if (tracked.has(track)) return
    tracked.add(track)
    track.addEventListener('mute', refreshVideo)
    track.addEventListener('unmute', refreshVideo)
    track.addEventListener('ended', refreshVideo)
  }
  const added = (event: MediaStreamTrackEvent): void => {
    watchTrack(event.track)
    refreshVideo()
    play()
  }
  stream.getTracks().forEach(watchTrack)
  stream.addEventListener('addtrack', added)
  stream.addEventListener('removetrack', refreshVideo)
  detach = () => {
    stream.removeEventListener('addtrack', added)
    stream.removeEventListener('removetrack', refreshVideo)
    for (const track of tracked) {
      track.removeEventListener('mute', refreshVideo)
      track.removeEventListener('unmute', refreshVideo)
      track.removeEventListener('ended', refreshVideo)
    }
  }
  play()
}

watch([() => props.stream, video], ([stream]) => attach(stream), { immediate: true })
watch(() => props.playRequest, () => play())
onBeforeUnmount(() => detach?.())
</script>

<template>
  <figure class="room-tile" :class="{ 'room-tile--local': local, 'room-tile--video': hasVideo }">
    <!-- Remote audio plays through this element even while the video is hidden. -->
    <video ref="video" autoplay playsinline :muted="local" />
    <div v-if="!hasVideo" class="room-tile__placeholder" aria-hidden="true">{{ label.slice(0, 1).toUpperCase() }}</div>
    <figcaption>{{ label }}<small v-if="status"> · {{ status }}</small></figcaption>
  </figure>
</template>
