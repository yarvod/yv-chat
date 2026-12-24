<script setup lang="ts">
import { computed } from 'vue'

import { useAppInstall } from '../../presentation/composables/useAppInstall'
import AppIcon from '../ui/AppIcon.vue'

const { state, install } = useAppInstall()
const hint = computed(() => {
  switch (state.value) {
    case 'installed': return 'Установлено на этом устройстве.'
    case 'available': return 'Отдельное окно, ярлык и уведомления — без магазина приложений.'
    case 'ios': return 'Нажмите «Поделиться» в браузере и выберите «На экран „Домой“». У приложения будет свой вход.'
    default: return 'Этот браузер не предлагает установку, либо приложение уже установлено. На компьютере откройте сайт в Chrome или Edge.'
  }
})
</script>

<template>
  <article class="settings-card settings-card--wide">
    <div class="settings-card__heading">
      <span class="settings-icon"><AppIcon name="devices" /></span>
      <div><h2>Приложение</h2><p>{{ hint }}</p></div>
    </div>
    <div v-if="state === 'available'" class="settings-inline-actions">
      <button type="button" class="button button--primary button--compact" @click="install">Установить</button>
    </div>
  </article>
</template>
