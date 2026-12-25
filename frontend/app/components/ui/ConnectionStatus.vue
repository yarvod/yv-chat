<script setup lang="ts">
import { computed } from 'vue'

import { useConnectionStatus } from '../../presentation/composables/useConnectionStatus'
import { useScreenLoadingLabel } from '../../presentation/composables/useScreenLoading'

const connection = useConnectionStatus()
const loadingLabel = useScreenLoadingLabel()
const status = computed(() => {
  const state = connection.state.value
  // A lost connection explains why loading takes long, so it wins.
  if (state === 'offline') return { kind: state, label: 'Нет соединения' }
  if (state === 'reconnecting') return { kind: state, label: 'Переподключаемся…' }
  if (loadingLabel.value) return { kind: 'loading', label: loadingLabel.value }
  if (state === 'checking') return { kind: state, label: 'Проверяем соединение…' }
  if (state === 'updating') return { kind: state, label: 'Обновляем…' }
  return null
})
</script>

<template>
  <div
    v-if="status"
    class="global-connection"
    :class="`global-connection--${status.kind}`"
    role="status"
    aria-live="polite"
  >
    <i aria-hidden="true" />
    <span>{{ status.label }}</span>
  </div>
</template>
