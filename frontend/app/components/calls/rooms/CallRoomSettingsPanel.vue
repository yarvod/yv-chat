<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'

import CallRoomGuestsCard from './manage/CallRoomGuestsCard.vue'
import CallRoomLinkCard from './manage/CallRoomLinkCard.vue'
import CallRoomSettingsForm from './manage/CallRoomSettingsForm.vue'
import AppIcon from '../../ui/AppIcon.vue'
import type { CallRoom, CallRoomGuest } from '../../../domain/calls/call-room'
import {
  callRoomTitle,
  formatRoomDate,
  ROOM_SECURITY_NOTE,
} from '../../../presentation/calls/call-room-view'
import { useCallRoomLinks } from '../../../presentation/composables/useCallRoomLinks'

const props = defineProps<{
  room: CallRoom
  /** This room's call goes on in this tab, minimized. */
  inCall?: boolean
}>()
const emit = defineEmits<{
  'updated': [room: CallRoom]
  'deleted': [roomId: string]
  'back': []
  'open-call': []
}>()

type NoticeArea = 'guests' | 'danger'
interface RoomNotice { area: NoticeArea, text: string, error: boolean }

const GUEST_REFRESH_MS = 10_000
const { $frontend } = useNuxtApp()
const links = useCallRoomLinks()
const busy = ref(false)
const notice = ref<RoomNotice | null>(null)
const guests = ref<CallRoomGuest[]>([])
const guestsLoadFailed = ref(false)
const pending = ref<'end' | 'delete' | null>(null)
let refreshTimer: ReturnType<typeof setInterval> | null = null

const guestsNotice = computed(() => (notice.value?.area === 'guests' ? notice.value : null))
const dangerNotice = computed(() => (notice.value?.area === 'danger' ? notice.value : null))
const waitingCount = computed(() => guests.value.filter(item => item.status === 'waiting').length)
const validity = computed(() => {
  const expiresAt = props.room.expiresAt
  if (expiresAt === null) return 'Бессрочная'
  return props.room.status === 'expired'
    ? `Закончилась ${formatRoomDate(expiresAt)}`
    : `До ${formatRoomDate(expiresAt)}`
})

async function run(area: NoticeArea, action: () => Promise<void>, failure: string): Promise<void> {
  if (busy.value) return
  busy.value = true
  notice.value = null
  try {
    await action()
  } catch {
    notice.value = { area, text: failure, error: true }
  } finally {
    busy.value = false
  }
}

async function loadGuests(): Promise<void> {
  try {
    guests.value = await $frontend.listCallRoomGuests.execute(props.room.roomId)
    guestsLoadFailed.value = false
  } catch {
    guestsLoadFailed.value = true
  }
}

async function admit(guest: CallRoomGuest): Promise<void> {
  await run('guests', async () => {
    await $frontend.admitCallRoomGuest.execute(props.room.roomId, guest.guestId)
    await loadGuests()
  }, 'Не удалось впустить гостя.')
}

async function revoke(guest: CallRoomGuest): Promise<void> {
  await run('guests', async () => {
    await $frontend.revokeCallRoomGuest.execute(props.room.roomId, guest.guestId)
    await loadGuests()
  }, 'Не удалось закрыть доступ.')
}

async function confirmPending(): Promise<void> {
  const action = pending.value
  pending.value = null
  if (action === 'end') {
    await run('danger', async () => {
      await $frontend.endCallRoomCall.execute(props.room.roomId)
      await loadGuests()
      notice.value = { area: 'danger', text: 'Звонок завершён, доступ гостей закрыт.', error: false }
    }, 'Не удалось завершить звонок.')
  } else if (action === 'delete') {
    await run('danger', async () => {
      await $frontend.deleteCallRoom.execute(props.room.roomId)
      links.forget(props.room.roomId)
      emit('deleted', props.room.roomId)
    }, 'Не удалось удалить комнату.')
  }
}

watch(() => props.room.roomId, () => {
  guests.value = []
  notice.value = null
  pending.value = null
  void loadGuests()
})

onMounted(() => {
  void loadGuests()
  refreshTimer = setInterval(() => { void loadGuests() }, GUEST_REFRESH_MS)
})
onBeforeUnmount(() => {
  if (refreshTimer !== null) clearInterval(refreshTimer)
})
</script>

<template>
  <section class="room-panel" aria-labelledby="call-room-title">
    <header class="conversation-header room-panel__header">
      <button class="mobile-back" type="button" aria-label="К списку комнат" @click="emit('back')">
        <AppIcon name="back" />
      </button>
      <span class="conversation-header-avatar" aria-hidden="true"><AppIcon name="phone" /></span>
      <span class="conversation-header-copy">
        <h2 id="call-room-title">{{ callRoomTitle(room) }}</h2>
        <span class="conversation-header-status">
          {{ room.status === 'active' ? validity : 'Срок истёк' }} · до {{ room.maxParticipants }} участников
        </span>
      </span>
      <span v-if="waitingCount > 0" class="unread-badge" :aria-label="`Ждут одобрения: ${waitingCount}`">{{ waitingCount }}</span>
      <button
        v-if="inCall"
        class="button button--primary button--compact room-panel__enter"
        type="button"
        @click="emit('open-call')"
      >
        <AppIcon name="expand" /><span>Открыть<span class="room-panel__enter-extra"> звонок</span></span>
      </button>
      <NuxtLink
        v-else-if="room.status === 'active'"
        class="button button--primary button--compact room-panel__enter"
        :to="`/call?room=${room.roomId}`"
      >
        <AppIcon name="phone" /><span>Войти<span class="room-panel__enter-extra"> в звонок</span></span>
      </NuxtLink>
    </header>

    <div class="room-panel__body">
      <div class="room-panel__content">
        <p v-if="room.status === 'expired'" class="room-panel__notice">
          Срок комнаты истёк — гости по ссылке не войдут. Продлите срок или сделайте комнату бессрочной в настройках ниже.
        </p>

        <CallRoomGuestsCard
          :guests="guests"
          :busy="busy"
          :load-failed="guestsLoadFailed"
          :notice="guestsNotice"
          @admit="admit"
          @revoke="revoke"
        />

        <CallRoomLinkCard :room="room" @updated="emit('updated', $event)" @rotated="loadGuests" />

        <CallRoomSettingsForm :room="room" @updated="emit('updated', $event)" />

        <section class="settings-card danger-zone call-room-form" aria-labelledby="call-room-danger-title">
          <div class="settings-card__heading call-room-card-heading">
            <span class="settings-icon settings-icon--danger"><AppIcon name="phone-off" /></span>
            <div>
              <h2 id="call-room-danger-title">Завершение и удаление</h2>
              <p>Завершение выводит всех гостей и закрывает им доступ. Удаление отменить нельзя.</p>
            </div>
          </div>
          <section v-if="pending" class="settings-confirm" role="alertdialog" aria-label="Подтвердите действие">
            <p>{{ pending === 'end' ? 'Завершить звонок? Все гости выйдут, их доступ будет закрыт. Комната и ссылка останутся.' : 'Удалить комнату? Ссылка перестанет работать, это нельзя отменить.' }}</p>
            <div class="settings-confirm__actions">
              <button class="button button--compact" type="button" @click="pending = null">Отмена</button>
              <button class="button button--danger button--compact" type="button" @click="confirmPending">
                {{ pending === 'delete' ? 'Удалить' : 'Завершить' }}
              </button>
            </div>
          </section>
          <div v-else class="call-room-form__actions">
            <button class="button button--compact" type="button" :disabled="busy" @click="pending = 'end'">
              <AppIcon name="phone-off" /> Завершить звонок
            </button>
            <button class="button button--danger button--compact" type="button" :disabled="busy" @click="pending = 'delete'">
              Удалить комнату
            </button>
          </div>
          <p
            v-if="dangerNotice"
            class="settings-message call-room-notice"
            :class="{ 'call-room-notice--error': dangerNotice.error }"
            :role="dangerNotice.error ? 'alert' : 'status'"
          >
            {{ dangerNotice.text }}
          </p>
        </section>

        <small class="call-room-security">{{ ROOM_SECURITY_NOTE }}</small>
      </div>
    </div>
  </section>
</template>
