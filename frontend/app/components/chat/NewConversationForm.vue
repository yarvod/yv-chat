<script setup lang="ts">
import { computed, ref } from 'vue'

import type { DirectoryUser } from '../../domain/messaging/models'
import AppIcon from '../ui/AppIcon.vue'
import PeoplePicker from './PeoplePicker.vue'

/** The creator takes one of the 50 group places. */
const MAX_INVITED_MEMBERS = 49

const props = defineProps<{
  users: readonly DirectoryUser[]
  actorUserId: string
  busy: boolean
}>()
const emit = defineEmits<{
  cancel: []
  direct: [userId: string]
  group: [title: string, userIds: string[]]
}>()

const mode = ref<'direct' | 'group'>('direct')
const directUserIds = ref<string[]>([])
const groupTitle = ref('')
const groupUserIds = ref<string[]>([])
const candidates = computed(() => props.users.filter(user => user.userId !== props.actorUserId))
const groupInitial = computed(() => groupTitle.value.trim().slice(0, 1).toUpperCase())
const canSubmit = computed(() => !props.busy && (
  mode.value === 'direct' ? directUserIds.value.length > 0 : groupTitle.value.trim().length > 0
))
const submitText = computed(() => {
  if (props.busy) return 'Создаём…'
  if (mode.value === 'direct') return 'Открыть чат'
  if (groupUserIds.value.length === 0) return 'Создать группу'
  return groupTitle.value.trim() ? `Создать группу · ${groupUserIds.value.length + 1}` : 'Введите название группы'
})

function submit(): void {
  if (!canSubmit.value) return
  if (mode.value === 'group') {
    emit('group', groupTitle.value.trim(), [...groupUserIds.value])
    return
  }
  const [userId] = directUserIds.value
  if (userId) emit('direct', userId)
}
</script>

<template>
  <form
    class="new-conversation new-conversation--people"
    @submit.prevent="submit"
    @keydown.esc="emit('cancel')"
  >
    <div class="segmented" role="group" aria-label="Тип чата">
      <button type="button" :class="{ active: mode === 'direct' }" :aria-pressed="mode === 'direct'" @click="mode = 'direct'">
        Личный
      </button>
      <button type="button" :class="{ active: mode === 'group' }" :aria-pressed="mode === 'group'" @click="mode = 'group'">
        Группа
      </button>
    </div>

    <PeoplePicker v-if="mode === 'direct'" v-model="directUserIds" :users="candidates" label="Собеседник" :disabled="busy" />
    <template v-else>
      <div class="new-group-title">
        <span class="conversation-avatar" aria-hidden="true">
          <template v-if="groupInitial">{{ groupInitial }}</template>
          <AppIcon v-else name="users" />
        </span>
        <input v-model="groupTitle" name="group-title" autocomplete="off" required maxlength="100" placeholder="Название группы" aria-label="Название группы">
      </div>
      <PeoplePicker
        v-model="groupUserIds"
        multiple
        :limit="MAX_INVITED_MEMBERS"
        :users="candidates"
        label="Участники"
        :disabled="busy"
      />
    </template>

    <button class="button button--primary button--block" type="submit" :disabled="!canSubmit">
      {{ submitText }}
    </button>
  </form>
</template>
