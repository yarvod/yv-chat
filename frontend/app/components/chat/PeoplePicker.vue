<script setup lang="ts">
import { computed, nextTick, ref, useId } from 'vue'

import type { DirectoryUser } from '../../domain/messaging/models'
import AppIcon from '../ui/AppIcon.vue'

/**
 * Search and pick people: one (radio) or several (checkboxes with removable chips).
 * Native inputs stay in the rows, so keyboard and screen readers work as usual.
 */
const props = withDefaults(defineProps<{
  users: readonly DirectoryUser[]
  label: string
  multiple?: boolean
  /** How many people may be selected at once. */
  limit?: number
  disabled?: boolean
}>(), { multiple: false, limit: Number.POSITIVE_INFINITY, disabled: false })
const selectedIds = defineModel<string[]>({ required: true })

const groupName = useId()
const query = ref('')
const searchInput = ref<HTMLInputElement | null>(null)
const field = ref<HTMLElement | null>(null)
const list = ref<HTMLElement | null>(null)

const sortedUsers = computed(() => [...props.users].sort((left, right) => (
  left.displayName.localeCompare(right.displayName, 'ru')
)))
const matches = computed(() => {
  const needle = normalized(query.value).replace(/^@/u, '')
  if (!needle) return sortedUsers.value
  return sortedUsers.value.filter(user => (
    normalized(user.displayName).includes(needle) || normalized(user.username).includes(needle)
  ))
})
const chips = computed(() => (props.multiple
  ? selectedIds.value.flatMap(userId => props.users.find(user => user.userId === userId) ?? [])
  : []))
const limitReached = computed(() => props.multiple && selectedIds.value.length >= props.limit)

function normalized(value: string): string {
  return value.trim().toLocaleLowerCase('ru-RU')
}

function initial(user: DirectoryUser): string {
  return user.displayName.slice(0, 1).toUpperCase()
}

function isSelected(userId: string): boolean {
  return selectedIds.value.includes(userId)
}

function isDisabled(userId: string): boolean {
  return props.disabled || (limitReached.value && !isSelected(userId))
}

function remove(userId: string): void {
  if (!props.disabled) selectedIds.value = selectedIds.value.filter(item => item !== userId)
}

/** A new chip can add a line above the list; keep the rows under the finger in place. */
async function add(userId: string): Promise<void> {
  const heightBefore = field.value?.offsetHeight ?? 0
  selectedIds.value = [...selectedIds.value, userId]
  await nextTick()
  if (field.value && list.value) list.value.scrollTop += field.value.offsetHeight - heightBefore
}

function toggle(userId: string): void {
  if (isDisabled(userId)) return
  if (!props.multiple) {
    selectedIds.value = [userId]
    return
  }
  if (isSelected(userId)) remove(userId)
  else void add(userId)
  query.value = ''
}

/** Enter picks the first match instead of submitting the surrounding form. */
function pickFirstMatch(event: KeyboardEvent): void {
  if (event.isComposing) return
  event.preventDefault()
  const first = matches.value.find(user => !isSelected(user.userId))
  if (query.value.trim() && first) toggle(first.userId)
}

function removeLastChip(): void {
  const last = chips.value.at(-1)
  if (query.value === '' && last) remove(last.userId)
}
</script>

<template>
  <div class="people-picker" role="group" :aria-label="label">
    <div ref="field" class="people-picker__field" @click.self="searchInput?.focus()">
      <AppIcon v-if="chips.length === 0" name="search" />
      <TransitionGroup name="people-chip">
        <button
          v-for="user in chips"
          :key="user.userId"
          class="people-chip"
          type="button"
          :disabled="disabled"
          :aria-label="`Убрать: ${user.displayName}`"
          @click="remove(user.userId)"
        >
          <span class="people-chip__avatar" aria-hidden="true">
            <span>{{ initial(user) }}</span>
            <AppIcon name="close" />
          </span>
          <span class="people-chip__name">{{ user.displayName }}</span>
        </button>
      </TransitionGroup>
      <input
        ref="searchInput"
        v-model="query"
        type="search"
        name="people-search"
        autocomplete="off"
        autocapitalize="none"
        spellcheck="false"
        :placeholder="chips.length === 0 ? 'Поиск людей' : 'Поиск'"
        :aria-label="`${label}: поиск`"
        @keydown.enter="pickFirstMatch"
        @keydown.backspace="removeLastChip"
      >
    </div>
    <p v-if="multiple" class="sr-only" aria-live="polite">Выбрано: {{ selectedIds.length }}</p>

    <div ref="list" class="people-picker__list">
      <label
        v-for="user in matches"
        :key="user.userId"
        class="people-option"
        :class="{ 'people-option--selected': isSelected(user.userId), 'people-option--disabled': isDisabled(user.userId) }"
      >
        <input
          class="people-option__input"
          :type="multiple ? 'checkbox' : 'radio'"
          :name="groupName"
          :value="user.userId"
          :checked="isSelected(user.userId)"
          :disabled="isDisabled(user.userId)"
          @change="toggle(user.userId)"
        >
        <span class="conversation-avatar" aria-hidden="true">{{ initial(user) }}</span>
        <span class="people-option__copy">
          <strong>{{ user.displayName }}</strong>
          <small>@{{ user.username }}</small>
        </span>
        <span class="people-option__mark" aria-hidden="true"><AppIcon name="check" /></span>
      </label>
      <p v-if="matches.length === 0" class="people-picker__empty">
        {{ users.length === 0 ? 'Других пользователей пока нет.' : 'Никого не нашли. Попробуйте другое имя.' }}
      </p>
    </div>
  </div>
</template>
