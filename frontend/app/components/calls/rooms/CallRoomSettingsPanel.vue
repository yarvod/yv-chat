<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'

import {
  MAX_CALL_ROOM_PARTICIPANTS,
  MIN_CALL_ROOM_PARTICIPANTS,
  type CallRoom,
  type CallRoomGuest,
} from '../../../domain/calls/call-room'
import {
  callRoomTitle,
  formatRoomDate,
  ROOM_SECURITY_NOTE,
} from '../../../presentation/calls/call-room-view'
import { useCallRoomLinks } from '../../../presentation/composables/useCallRoomLinks'

const props = defineProps<{ room: CallRoom }>()
const emit = defineEmits<{ updated: [room: CallRoom], deleted: [roomId: string] }>()

const GUEST_REFRESH_MS = 10_000
const { $frontend } = useNuxtApp()
const links = useCallRoomLinks()
const busy = ref(false)
const message = ref<string | null>(null)
const title = ref('')
const maxParticipants = ref(MIN_CALL_ROOM_PARTICIPANTS)
const permanent = ref(true)
const expiresLocal = ref('')
const revokeOnRotate = ref(false)
const guests = ref<CallRoomGuest[]>([])
const pending = ref<'end' | 'delete' | null>(null)
const copied = ref(false)
let refreshTimer: ReturnType<typeof setInterval> | null = null

const participantOptions = Array.from(
  { length: MAX_CALL_ROOM_PARTICIPANTS - MIN_CALL_ROOM_PARTICIPANTS + 1 },
  (_, index) => MIN_CALL_ROOM_PARTICIPANTS + index,
)
const link = computed(() => links.get(props.room.roomId) ?? null)
const waitingGuests = computed(() => guests.value.filter(item => item.status === 'waiting'))
const admittedGuests = computed(() => guests.value.filter(item => item.status === 'admitted'))

function toLocalInput(value: string): string {
  const date = new Date(value)
  const offset = date.getTimezoneOffset() * 60_000
  return new Date(date.getTime() - offset).toISOString().slice(0, 16)
}

function resetForm(room: CallRoom): void {
  title.value = room.title ?? ''
  maxParticipants.value = room.maxParticipants
  permanent.value = room.expiresAt === null
  expiresLocal.value = room.expiresAt === null ? '' : toLocalInput(room.expiresAt)
}

async function run(action: () => Promise<void>, failure: string): Promise<void> {
  if (busy.value) return
  busy.value = true
  message.value = null
  try {
    await action()
  } catch {
    message.value = failure
  } finally {
    busy.value = false
  }
}

async function loadGuests(): Promise<void> {
  try {
    guests.value = await $frontend.listCallRoomGuests.execute(props.room.roomId)
  } catch {
    message.value = 'Не удалось загрузить гостей.'
  }
}

async function save(): Promise<void> {
  const expiresAt = permanent.value || !expiresLocal.value
    ? null
    : new Date(expiresLocal.value).toISOString()
  await run(async () => {
    const updated = await $frontend.updateCallRoomSettings.execute(props.room.roomId, {
      title: title.value.trim() || null,
      maxParticipants: maxParticipants.value,
      expiresAt,
    })
    emit('updated', updated)
    message.value = 'Настройки сохранены.'
  }, 'Не удалось сохранить настройки. Проверьте срок: он должен быть в будущем.')
}

async function rotate(): Promise<void> {
  await run(async () => {
    const result = await $frontend.rotateCallRoomLink.execute(
      props.room.roomId,
      revokeOnRotate.value,
    )
    links.set(result.room.roomId, $frontend.buildCallRoomLink.execute(result.linkSecret))
    revokeOnRotate.value = false
    emit('updated', result.room)
    await loadGuests()
    message.value = 'Новая ссылка готова. Старая больше не работает.'
  }, 'Не удалось перевыпустить ссылку.')
}

async function copyLink(): Promise<void> {
  const value = link.value
  if (value === null) return
  try {
    await $frontend.clipboard.writeText(value)
    copied.value = true
  } catch {
    message.value = 'Не удалось скопировать ссылку.'
  }
}

async function admit(guest: CallRoomGuest): Promise<void> {
  await run(async () => {
    await $frontend.admitCallRoomGuest.execute(props.room.roomId, guest.guestId)
    await loadGuests()
  }, 'Не удалось впустить гостя.')
}

async function revoke(guest: CallRoomGuest): Promise<void> {
  await run(async () => {
    await $frontend.revokeCallRoomGuest.execute(props.room.roomId, guest.guestId)
    await loadGuests()
  }, 'Не удалось закрыть доступ.')
}

async function confirmPending(): Promise<void> {
  const action = pending.value
  pending.value = null
  if (action === 'end') {
    await run(async () => {
      await $frontend.endCallRoomCall.execute(props.room.roomId)
      await loadGuests()
      message.value = 'Звонок завершён, доступ гостей закрыт.'
    }, 'Не удалось завершить звонок.')
  } else if (action === 'delete') {
    await run(async () => {
      await $frontend.deleteCallRoom.execute(props.room.roomId)
      links.forget(props.room.roomId)
      emit('deleted', props.room.roomId)
    }, 'Не удалось удалить комнату.')
  }
}

watch(() => props.room, room => {
  resetForm(room)
  copied.value = false
}, { immediate: true })
watch(() => props.room.roomId, () => {
  guests.value = []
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
  <article class="settings-card settings-card--wide call-room-panel">
    <div class="settings-card__heading">
      <span class="settings-icon">☎</span>
      <div>
        <h2>{{ callRoomTitle(room) }}</h2>
        <p>
          <span v-if="room.status === 'expired'" class="status-pill">срок истёк</span>
          <template v-else-if="room.expiresAt">Действует до {{ formatRoomDate(room.expiresAt) }}</template>
          <template v-else>Постоянная комната</template>
        </p>
      </div>
      <NuxtLink v-if="room.status === 'active'" class="button button--primary button--compact" :to="`/call?room=${room.roomId}`">Войти</NuxtLink>
    </div>
    <p v-if="message" class="settings-message" role="status">{{ message }}</p>

    <section class="call-room-section" aria-label="Ссылка">
      <h3>Ссылка</h3>
      <div v-if="link" class="call-room-link">
        <input :value="link" readonly aria-label="Ссылка на комнату">
        <button class="button button--compact" type="button" @click="copyLink">{{ copied ? 'Скопировано' : 'Скопировать' }}</button>
      </div>
      <p v-else class="muted">Ссылка показывается один раз — после создания или перевыпуска. Чтобы поделиться ей снова, перевыпустите ссылку.</p>
      <label class="checkbox-row"><input v-model="revokeOnRotate" type="checkbox"> Закрыть доступ всем, кто входил по старой ссылке</label>
      <button class="text-button" type="button" :disabled="busy" @click="rotate">Перевыпустить ссылку</button>
    </section>

    <form class="call-room-section call-room-settings" aria-label="Настройки комнаты" @submit.prevent="save">
      <h3>Настройки</h3>
      <label>Название <input v-model="title" name="room-title" maxlength="80" placeholder="Звонок"></label>
      <label>Участников
        <select v-model.number="maxParticipants" name="room-max-participants">
          <option v-for="value in participantOptions" :key="value" :value="value">до {{ value }}</option>
        </select>
      </label>
      <label class="checkbox-row"><input v-model="permanent" type="checkbox" name="room-permanent"> Бессрочно</label>
      <label v-if="!permanent">Действует до <input v-model="expiresLocal" type="datetime-local" name="room-expires-at" required></label>
      <small class="muted">Название видит сервер: не пишите в нём ничего секретного.</small>
      <button class="button button--primary button--compact" type="submit" :disabled="busy">Сохранить</button>
    </form>

    <section class="call-room-section" aria-label="Гости">
      <h3>Ждут одобрения</h3>
      <div v-for="guest in waitingGuests" :key="guest.guestId" class="device-session-row">
        <div class="device-session-main"><strong>{{ guest.displayName }}</strong><small>Попросился {{ formatRoomDate(guest.createdAt) }}</small></div>
        <div class="device-session-actions">
          <button class="button button--primary button--compact" type="button" :disabled="busy" @click="admit(guest)">Впустить</button>
          <button class="text-button danger-text" type="button" :disabled="busy" @click="revoke(guest)">Отклонить</button>
        </div>
      </div>
      <p v-if="waitingGuests.length === 0" class="muted">Никто не ждёт.</p>
      <h3>Имеют доступ</h3>
      <div v-for="guest in admittedGuests" :key="guest.guestId" class="device-session-row">
        <div class="device-session-main"><strong>{{ guest.displayName }}</strong><small>Доступ до {{ formatRoomDate(guest.expiresAt) }}</small></div>
        <div class="device-session-actions">
          <button class="text-button danger-text" type="button" :disabled="busy" @click="revoke(guest)">Закрыть доступ</button>
        </div>
      </div>
      <p v-if="admittedGuests.length === 0" class="muted">Пока ни у кого.</p>
    </section>

    <div class="inline-actions">
      <button class="text-button" type="button" :disabled="busy" @click="pending = 'end'">Завершить звонок</button>
      <button class="text-button danger-text" type="button" :disabled="busy" @click="pending = 'delete'">Удалить комнату</button>
    </div>
    <section v-if="pending" class="settings-confirm" role="alertdialog" aria-label="Подтвердите действие">
      <p>{{ pending === 'end' ? 'Завершить звонок? Все гости выйдут, их доступ будет закрыт. Комната и ссылка останутся.' : 'Удалить комнату? Ссылка перестанет работать, это нельзя отменить.' }}</p>
      <div class="inline-actions"><button class="text-button" type="button" @click="pending = null">Отмена</button><button class="button button--primary button--compact" type="button" @click="confirmPending">Подтвердить</button></div>
    </section>
    <small class="muted">{{ ROOM_SECURITY_NOTE }}</small>
  </article>
</template>
