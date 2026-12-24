<script setup lang="ts">
import { computed } from 'vue'

import type { IncomingShare } from '../../application/messaging/incoming-share'
import { countLabel } from '../../presentation/plural'
import AppIcon from '../ui/AppIcon.vue'

/** Tells what was shared into the app; the next chosen chat receives it as a draft. */
const props = defineProps<{ share: IncomingShare | null }>()
defineEmits<{ dismiss: [] }>()

const summary = computed(() => {
  const share = props.share
  if (share === null) return 'Не удалось получить содержимое. Поделитесь им ещё раз.'
  const files = share.files.length > 0
    ? countLabel(share.files.length, 'файл', 'файла', 'файлов')
    : null
  return [files, share.text || null].filter(Boolean).join(' · ')
})
</script>

<template>
  <div class="incoming-share" :role="share ? 'status' : 'alert'">
    <span class="incoming-share__icon" aria-hidden="true"><AppIcon name="send" /></span>
    <span class="incoming-share__copy">
      <strong>{{ share ? 'Выберите чат для отправки' : 'Нечего отправить' }}</strong>
      <small>{{ summary }}</small>
    </span>
    <button type="button" aria-label="Отменить отправку" @click="$emit('dismiss')"><AppIcon name="close" /></button>
  </div>
</template>
