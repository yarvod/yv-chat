<script setup lang="ts">
defineProps<{
  busy: boolean
  failed: boolean
}>()

defineEmits<{
  activate: []
}>()
</script>

<template>
  <section class="app-update-prompt" role="status" aria-live="polite">
    <div>
      <strong>{{ failed ? 'Не удалось обновить' : 'Доступна новая версия' }}</strong>
      <span>
        {{ failed
          ? 'Текущая версия продолжает работать. Повторите, когда будет удобно.'
          : 'Приложение перезапустится только после вашего нажатия.' }}
      </span>
    </div>
    <button class="button button--primary button--compact" type="button" :disabled="busy" @click="$emit('activate')">
      {{ busy ? 'Обновляем…' : failed ? 'Повторить' : 'Обновить сейчас' }}
    </button>
  </section>
</template>
