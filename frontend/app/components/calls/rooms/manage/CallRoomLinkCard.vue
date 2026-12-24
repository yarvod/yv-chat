<script setup lang="ts">
import { computed, ref, watch } from 'vue'

import AppIcon from '../../../ui/AppIcon.vue'
import type { CallRoom } from '../../../../domain/calls/call-room'
import { useCallRoomLinks } from '../../../../presentation/composables/useCallRoomLinks'

/** Invitation link of one room: copy it, or rotate it (optionally revoking old guests). */
const props = defineProps<{ room: CallRoom }>()
const emit = defineEmits<{ updated: [room: CallRoom], rotated: [] }>()

const COPIED_RESET_MS = 2_000
const { $frontend } = useNuxtApp()
const links = useCallRoomLinks()
const busy = ref(false)
const revokeOnRotate = ref(false)
const copied = ref(false)
const notice = ref<{ text: string, error: boolean } | null>(null)
let copiedTimer: ReturnType<typeof setTimeout> | null = null

const link = computed(() => links.get(props.room.roomId) ?? null)

watch(() => props.room.roomId, () => {
  copied.value = false
  notice.value = null
  revokeOnRotate.value = false
})

async function copyLink(): Promise<void> {
  const value = link.value
  if (value === null) return
  try {
    await $frontend.clipboard.writeText(value)
    copied.value = true
    if (copiedTimer !== null) clearTimeout(copiedTimer)
    copiedTimer = setTimeout(() => { copied.value = false }, COPIED_RESET_MS)
  } catch {
    notice.value = { text: 'Не удалось скопировать ссылку. Выделите её и скопируйте вручную.', error: true }
  }
}

async function shareLink(): Promise<void> {
  const value = link.value
  if (value === null) return
  try {
    await $frontend.shareSheet.shareLink({ title: props.room.title ?? 'Комната для звонка', url: value })
  } catch {
    notice.value = { text: 'Не удалось открыть меню «Поделиться». Скопируйте ссылку.', error: true }
  }
}

function selectLink(event: FocusEvent): void {
  if (event.target instanceof HTMLInputElement) event.target.select()
}

async function rotate(): Promise<void> {
  if (busy.value) return
  busy.value = true
  notice.value = null
  try {
    const result = await $frontend.rotateCallRoomLink.execute(props.room.roomId, revokeOnRotate.value)
    links.set(result.room.roomId, $frontend.buildCallRoomLink.execute(result.linkSecret))
    const revoked = revokeOnRotate.value
    revokeOnRotate.value = false
    emit('updated', result.room)
    emit('rotated')
    notice.value = {
      text: revoked
        ? 'Новая ссылка готова. Старая не работает, доступ прежних гостей закрыт.'
        : 'Новая ссылка готова. Старая больше не работает.',
      error: false,
    }
  } catch {
    notice.value = { text: 'Не удалось перевыпустить ссылку.', error: true }
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <section class="settings-card call-room-form" aria-labelledby="call-room-link-title">
    <div class="settings-card__heading call-room-card-heading">
      <span class="settings-icon"><AppIcon name="send" /></span>
      <div>
        <h2 id="call-room-link-title">Ссылка-приглашение</h2>
        <p>Гость откроет её, представится и подождёт, пока вы его впустите.</p>
      </div>
    </div>
    <div v-if="link" class="call-room-link">
      <input :value="link" readonly aria-label="Ссылка на комнату" @focus="selectLink">
      <button
        class="button button--compact"
        :class="copied ? 'button--secondary call-room-copied' : 'button--primary'"
        type="button"
        @click="copyLink"
      >
        {{ copied ? 'Скопировано' : 'Скопировать' }}
      </button>
      <button
        v-if="$frontend.shareSheet.available()"
        class="button button--secondary button--compact"
        type="button"
        @click="shareLink"
      >
        Поделиться
      </button>
    </div>
    <p v-else class="call-room-hint">
      Ссылка видна только сразу после создания или перевыпуска: сервер хранит лишь её отпечаток.
      Чтобы поделиться ей снова, перевыпустите ссылку.
    </p>
    <label class="switch-row call-room-switch">
      <span>Закрыть доступ всем, кто входил по старой ссылке</span>
      <input v-model="revokeOnRotate" type="checkbox" name="room-revoke-on-rotate"><i />
    </label>
    <div class="call-room-form__actions">
      <button class="button button--compact" type="button" :disabled="busy" @click="rotate">
        <AppIcon name="repeat" /> {{ link ? 'Перевыпустить ссылку' : 'Получить новую ссылку' }}
      </button>
    </div>
    <p
      v-if="notice"
      class="settings-message call-room-notice"
      :class="{ 'call-room-notice--error': notice.error }"
      :role="notice.error ? 'alert' : 'status'"
    >
      {{ notice.text }}
    </p>
  </section>
</template>
