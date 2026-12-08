<script setup lang="ts">
import {
  MAX_CALL_ROOM_PARTICIPANTS,
  MIN_CALL_ROOM_PARTICIPANTS,
} from '../../../../domain/calls/call-room'

defineProps<{ modelValue: number, labelledby: string, disabled?: boolean }>()
const emit = defineEmits<{ 'update:modelValue': [value: number] }>()

const options = Array.from(
  { length: MAX_CALL_ROOM_PARTICIPANTS - MIN_CALL_ROOM_PARTICIPANTS + 1 },
  (_, index) => MIN_CALL_ROOM_PARTICIPANTS + index,
)
const columns = `repeat(${options.length}, minmax(0, 1fr))`
</script>

<template>
  <div class="segmented-control" role="group" :aria-labelledby="labelledby" :style="{ gridTemplateColumns: columns }">
    <button
      v-for="value in options"
      :key="value"
      type="button"
      :class="{ active: modelValue === value }"
      :aria-pressed="modelValue === value"
      :aria-label="`до ${value} участников`"
      :disabled="disabled"
      @click="emit('update:modelValue', value)"
    >
      {{ value }}
    </button>
  </div>
</template>
