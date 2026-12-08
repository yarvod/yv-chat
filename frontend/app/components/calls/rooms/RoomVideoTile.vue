<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'

import AppIcon from '../../ui/AppIcon.vue'
import { participantInitial } from '../../../presentation/calls/call-room-view'

/**
 * One participant tile. Video only: the element is always muted, remote audio
 * plays on its own element (RoomRemoteAudio) so it never waits for video frames.
 */
const props = defineProps<{
  /** Camera or screen stream; audio tracks, if any, are never played here. */
  stream: MediaStream | null
  name: string
  local?: boolean
  /** Mirror the local camera preview (never a screen share). */
  mirrored?: boolean
  /**
   * `auto` letterboxes only when cover would crop too much (remote screens,
   * portrait phones); the local camera is always cropped, a screen never.
   */
  fit?: 'auto' | 'cover' | 'contain'
  microphoneOff?: boolean
  host?: boolean
  status?: string | null
}>()

/** Letterbox instead of cropping when cover would cut off this much (screens, portrait phones). */
const MAX_CROP_RATIO = 1.3

const video = ref<HTMLVideoElement | null>(null)
const hasVideo = ref(false)
const contained = ref(false)
const initial = computed(() => participantInitial(props.name))
let detach: (() => void) | null = null
let resizeObserver: ResizeObserver | null = null

function syncFit(): void {
  const element = video.value
  if (
    element === null
    || !hasVideo.value
    || element.videoWidth <= 0
    || element.videoHeight <= 0
    || element.clientWidth <= 0
    || element.clientHeight <= 0
  ) {
    contained.value = false
    return
  }
  const mediaAspect = element.videoWidth / element.videoHeight
  const boxAspect = element.clientWidth / element.clientHeight
  contained.value = Math.max(mediaAspect / boxAspect, boxAspect / mediaAspect) > MAX_CROP_RATIO
}

function refreshVideo(): void {
  hasVideo.value = props.stream?.getVideoTracks().some(
    track => track.readyState === 'live' && !track.muted,
  ) ?? false
  syncFit()
}

function play(): void {
  const element = video.value
  if (element === null || props.stream === null) return
  element.muted = true
  try {
    void Promise.resolve(element.play()).catch(() => undefined)
  } catch {
    // A muted video that cannot autoplay just shows the avatar; audio is elsewhere.
  }
}

function attach(stream: MediaStream | null): void {
  detach?.()
  detach = null
  const element = video.value
  if (element !== null && element.srcObject !== stream) element.srcObject = stream
  refreshVideo()
  if (stream === null) return
  const tracks = stream.getVideoTracks()
  for (const track of tracks) {
    track.addEventListener('mute', refreshVideo)
    track.addEventListener('unmute', refreshVideo)
    track.addEventListener('ended', refreshVideo)
  }
  detach = () => {
    for (const track of tracks) {
      track.removeEventListener('mute', refreshVideo)
      track.removeEventListener('unmute', refreshVideo)
      track.removeEventListener('ended', refreshVideo)
    }
  }
  play()
}

watch([() => props.stream, video], ([stream]) => attach(stream), { immediate: true })
onMounted(() => {
  if (typeof ResizeObserver === 'undefined' || video.value === null) return
  resizeObserver = new ResizeObserver(syncFit)
  resizeObserver.observe(video.value)
})
onBeforeUnmount(() => {
  detach?.()
  resizeObserver?.disconnect()
})
</script>

<template>
  <figure
    class="room-call-tile"
    :class="{ 'room-call-tile--video': hasVideo, 'room-call-tile--local': local }"
  >
    <video
      ref="video"
      class="room-call-tile__video"
      :class="{
        'room-call-tile__video--contain': fit === 'contain' || ((fit ?? 'auto') === 'auto' && contained),
        'room-call-tile__video--mirrored': mirrored,
      }"
      autoplay
      muted
      playsinline
      aria-hidden="true"
      @loadedmetadata="syncFit"
      @resize="syncFit"
    />
    <div v-if="!hasVideo" class="room-call-tile__placeholder">
      <span class="room-call-tile__avatar" aria-hidden="true">{{ initial }}</span>
      <div v-if="$slots.default" class="room-call-tile__extra"><slot /></div>
    </div>
    <div v-else-if="$slots.default" class="room-call-tile__extra room-call-tile__extra--overlay"><slot /></div>
    <span v-if="status" class="room-call-tile__status">{{ status }}</span>
    <figcaption class="room-call-tile__name">
      <AppIcon v-if="microphoneOff" name="microphone-off" class="room-call-tile__mic-off" />
      <span v-if="microphoneOff" class="sr-only">Микрофон выключен.</span>
      <span class="room-call-tile__label">{{ name }}</span>
      <small v-if="host" class="room-call-tile__role">организатор</small>
    </figcaption>
  </figure>
</template>
