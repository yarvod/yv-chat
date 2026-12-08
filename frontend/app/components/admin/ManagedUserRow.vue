<script setup lang="ts">
import { computed } from 'vue'

import type { ManagedUser } from '../../domain/accounts/managed-user'

const props = defineProps<{
  item: ManagedUser
  currentUserId: string | null
  busy: boolean
}>()
defineEmits<{ toggle: [item: ManagedUser], reissue: [item: ManagedUser], reset: [item: ManagedUser] }>()

const isSelf = computed(() => props.item.userId === props.currentUserId)
const sessionPlural = new Intl.PluralRules('ru')
const activeSessionsLabel = computed(() => {
  const count = props.item.activeSessions
  const form = sessionPlural.select(count)
  if (form === 'one') return `${count} активный сеанс`
  if (form === 'few') return `${count} активных сеанса`
  return `${count} активных сеансов`
})
</script>

<template>
  <article class="managed-user-row">
    <span class="managed-user-avatar" aria-hidden="true">{{ item.displayName.slice(0, 1).toUpperCase() }}</span>
    <span class="managed-user-identity">
      <strong>{{ item.displayName }}</strong>
      <small>@{{ item.username }}</small>
      <small>{{ activeSessionsLabel }}</small>
    </span>
    <span class="status-pill" :class="{ active: item.isActive }">
      {{ item.isAdmin ? 'admin' : item.isActive ? 'active' : item.activationPending ? 'invited' : 'disabled' }}
    </span>
    <div class="managed-user-actions">
      <button v-if="item.activationPending" class="text-button" type="button" :disabled="busy" @click="$emit('reissue', item)">Новая ссылка</button>
      <button v-else-if="!isSelf" class="text-button" type="button" :disabled="busy" @click="$emit('reset', item)">Сбросить пароль</button>
      <button v-if="!isSelf && !item.activationPending" class="button button--secondary button--compact" type="button" :disabled="busy" @click="$emit('toggle', item)">
        {{ item.isActive ? 'Заблокировать' : 'Разблокировать' }}
      </button>
      <small v-if="isSelf" class="muted">Текущий аккаунт</small>
    </div>
  </article>
</template>
