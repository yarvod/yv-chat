<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'

import CallRoomLinkCard from '../manage/CallRoomLinkCard.vue'
import CallRoomSettingsForm from '../manage/CallRoomSettingsForm.vue'
import AppIcon from '../../../ui/AppIcon.vue'
import type { CallRoomSessionState } from '../../../../application/calls/rooms/call-room-session-service'
import type { RoomRemoteView } from '../../../../application/calls/rooms/room-call-service'
import type { CallRoom, CallWaitingGuest } from '../../../../domain/calls/call-room'
import {
  participantInitial,
  roomParticipantCountText,
  roomPeerStateText,
  waitingGuestStatusText,
  type RoomSettingsLoad,
} from '../../../../presentation/calls/call-room-view'

/**
 * Participants and, for the host, everything needed to run the room without
 * leaving the call: waiting guests, invite link, settings and "end for everyone".
 * Right drawer on wide screens, bottom sheet on narrow ones.
 */
const props = defineProps<{
  session: CallRoomSessionState
  remotes: RoomRemoteView[]
  isHost: boolean
  microphoneOff: boolean
  room: CallRoom | null
  roomLoad: RoomSettingsLoad
  /** Guest ids with an admit/reject request in flight. */
  pending: string[]
  ending: boolean
}>()
const emit = defineEmits<{
  close: []
  admit: [guest: CallWaitingGuest]
  reject: [guest: CallWaitingGuest]
  'end-call': []
  'room-updated': [room: CallRoom]
  'retry-room': []
}>()

const confirmingEnd = ref(false)
const closeButton = ref<HTMLButtonElement | null>(null)
const peers = computed(() => new Map(props.remotes.map(remote => [remote.participantId, remote])))
const others = computed(() => props.session.participants.map(participant => {
  const remote = peers.value.get(participant.participantId)
  return {
    participant,
    status: remote === undefined
      ? (participant.connected ? null : 'переподключается…')
      : roomPeerStateText(remote.peerState, participant.connected),
  }
}))

function endCall(): void {
  confirmingEnd.value = false
  emit('end-call')
}

onMounted(() => closeButton.value?.focus({ preventScroll: true }))
</script>

<template>
  <aside id="room-call-panel" class="room-call__panel" role="dialog" aria-labelledby="room-call-panel-title">
    <span class="room-call-panel__handle" aria-hidden="true" />
    <header class="room-call-panel__header">
      <h2 id="room-call-panel-title">{{ isHost ? 'Участники и настройки' : 'Участники' }}</h2>
      <button ref="closeButton" class="room-call-panel__close" type="button" aria-label="Закрыть панель" @click="emit('close')">
        <AppIcon name="close" />
      </button>
    </header>

    <div class="room-call-panel__body">
      <section v-if="isHost" class="room-call-panel__section" aria-labelledby="room-call-waiting-title">
        <h3 id="room-call-waiting-title" class="room-call-panel__subheading">
          Ждут входа <span>{{ session.waiting.length }}</span>
        </h3>
        <p v-if="session.waiting.length === 0" class="room-call-panel__empty">
          Никто не ждёт. Гости появятся здесь, когда откроют ссылку.
        </p>
        <ul v-else class="room-call-people">
          <li v-for="guest in session.waiting" :key="guest.participantId" class="room-call-person room-call-person--waiting">
            <span class="room-call-person__avatar" aria-hidden="true">{{ participantInitial(guest.displayName) }}</span>
            <span class="room-call-person__copy">
              <strong>{{ guest.displayName }}</strong>
              <small>{{ waitingGuestStatusText(guest.status) }}</small>
            </span>
            <span class="room-call-person__actions">
              <button
                v-if="guest.status === 'waiting_approval'"
                class="button button--primary button--compact"
                type="button"
                :disabled="pending.includes(guest.guestId)"
                @click="emit('admit', guest)"
              >
                Впустить
              </button>
              <button
                class="text-button danger-text"
                type="button"
                :disabled="pending.includes(guest.guestId)"
                :aria-label="`${guest.status === 'waiting_approval' ? 'Отклонить' : 'Закрыть доступ'}: ${guest.displayName}`"
                @click="emit('reject', guest)"
              >
                {{ guest.status === 'waiting_approval' ? 'Отклонить' : 'Закрыть доступ' }}
              </button>
            </span>
          </li>
        </ul>
      </section>

      <section class="room-call-panel__section" aria-labelledby="room-call-joined-title">
        <h3 id="room-call-joined-title" class="room-call-panel__subheading">
          В звонке <span>{{ roomParticipantCountText(session, room?.maxParticipants ?? session.maxParticipants) }}</span>
        </h3>
        <ul class="room-call-people">
          <li v-if="session.you" class="room-call-person room-call-person--you">
            <span class="room-call-person__avatar" aria-hidden="true">{{ participantInitial(session.you.displayName) }}</span>
            <span class="room-call-person__copy">
              <strong>{{ session.you.displayName }} <em>(вы)</em></strong>
              <small v-if="microphoneOff">микрофон выключен</small>
            </span>
            <span v-if="session.you.role === 'host'" class="status-pill active">организатор</span>
          </li>
          <li v-for="item in others" :key="item.participant.participantId" class="room-call-person">
            <span class="room-call-person__avatar" aria-hidden="true">{{ participantInitial(item.participant.displayName) }}</span>
            <span class="room-call-person__copy">
              <strong>{{ item.participant.displayName }}</strong>
              <small v-if="item.status">{{ item.status }}</small>
            </span>
            <span v-if="item.participant.role === 'host'" class="status-pill active">организатор</span>
          </li>
        </ul>
      </section>

      <template v-if="isHost">
        <p v-if="roomLoad === 'loading' || roomLoad === 'idle'" class="room-call-panel__empty">Загружаем настройки комнаты…</p>
        <div v-else-if="roomLoad === 'failed' || room === null" class="room-call-panel__retry" role="alert">
          <p>Не удалось загрузить ссылку и настройки комнаты.</p>
          <button class="button button--compact" type="button" @click="emit('retry-room')">Повторить</button>
        </div>
        <template v-else>
          <CallRoomLinkCard :room="room" @updated="emit('room-updated', $event)" />
          <CallRoomSettingsForm :room="room" @updated="emit('room-updated', $event)" />
        </template>

        <section class="settings-card room-call-panel__end" aria-labelledby="room-call-end-title">
          <h2 id="room-call-end-title">Завершить звонок для всех</h2>
          <p>Все гости выйдут, их доступ закроется. Комната и ссылка останутся.</p>
          <section v-if="confirmingEnd" class="settings-confirm" role="alertdialog" aria-label="Подтвердите завершение звонка">
            <p>Завершить звонок для всех?</p>
            <div class="settings-confirm__actions">
              <button class="button button--compact" type="button" @click="confirmingEnd = false">Отмена</button>
              <button class="button button--danger button--compact" type="button" @click="endCall">Завершить</button>
            </div>
          </section>
          <button v-else class="button button--danger button--compact button--block" type="button" :disabled="ending" @click="confirmingEnd = true">
            <AppIcon name="phone-off" /> {{ ending ? 'Завершаем…' : 'Завершить для всех' }}
          </button>
        </section>
      </template>
    </div>
  </aside>
</template>
