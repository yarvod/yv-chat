<script setup lang="ts">
import { useAppInstall } from '../../presentation/composables/useAppInstall'

/** `card` sits in the page flow (sign-in); otherwise the suggestion floats like other prompts. */
defineProps<{ card?: boolean }>()
const { state, suggested, install, snooze } = useAppInstall()
</script>

<template>
  <aside
    v-if="suggested"
    :class="card ? 'install-app-card' : 'push-permission-prompt'"
    role="status"
    aria-label="Установка приложения"
  >
    <div>
      <strong>Установите yv-chat</strong>
      <span v-if="state === 'ios'">
        Нажмите «Поделиться» в браузере и выберите «На экран „Домой“».
        {{ card ? 'Лучше до входа: у приложения будет свой вход.' : 'Так придут уведомления о звонках и сообщениях.' }}
      </span>
      <span v-else>Отдельное окно, ярлык и уведомления — без магазина приложений.</span>
    </div>
    <div class="push-permission-prompt__actions">
      <button type="button" class="text-button" @click="snooze">Не сейчас</button>
      <button
        v-if="state === 'available'"
        type="button"
        class="button button--primary button--compact"
        @click="install"
      >
        Установить
      </button>
    </div>
  </aside>
</template>
