<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'

import CallRoomStage from '../components/calls/rooms/CallRoomStage.vue'

import type { CallRoomSessionState } from '../application/calls/rooms/call-room-session-service'
import type { RoomCallState } from '../application/calls/rooms/room-call-service'
import type { CallWaitingGuest } from '../domain/calls/call-room'
import {
  callRoomStatusText,
  ROOM_SECURITY_NOTE,
} from '../presentation/calls/call-room-view'
import {
  forgetActiveCallRoom,
  rememberActiveCallRoom,
} from '../presentation/composables/useActiveCallRoom'

// No auth middleware: guests have no account. The messenger is never loaded here.
definePageMeta({ layout: 'call' })

type Phase = 'loading' | 'name' | 'session' | 'invalid'

const route = useRoute()
const { $frontend } = useNuxtApp()
const session = $frontend.createCallRoomSession()
const state = ref<CallRoomSessionState>(session.state)
const unsubscribe = session.subscribe(next => { state.value = next })
const roomCall = $frontend.createRoomCall(session)
const callState = ref<RoomCallState>(roomCall.state)
const unsubscribeCall = roomCall.subscribe(next => { callState.value = next })
const phase = ref<Phase>('loading')
const roomId = ref<string | null>(null)
const roomTitle = ref<string | null>(null)
const displayName = ref('')
const busy = ref(false)
const message = ref<string | null>(null)
// The link secret lives only in memory until it is posted once.
let linkSecret: string | null = null
let unmounted = false

const isHost = computed(() => state.value.you?.role === 'host')
const statusText = computed(() => callRoomStatusText(state.value))
const waiting = computed(() => state.value.waiting.filter(item => item.status === 'waiting_approval'))

function startSession(id: string): void {
  // A late HTTP response must not open a socket (and the microphone) after leaving.
  if (unmounted) return
  roomId.value = id
  phase.value = 'session'
  roomCall.start(id)
  session.start(id)
}

function leave(): void {
  roomCall.stop()
  session.leave()
  forgetActiveCallRoom()
}

watch(() => [state.value.status, state.value.ended] as const, ([status, ended]) => {
  const id = roomId.value
  if (id !== null && status === 'joined' && ended === null) rememberActiveCallRoom(id)
  if (ended !== null) forgetActiveCallRoom()
})

onMounted(async () => {
  linkSecret = $frontend.consumeCallRoomLinkFragment.execute()
  const ownerRoom = typeof route.query.room === 'string' ? route.query.room : null
  if (ownerRoom !== null && linkSecret === null) {
    startSession(ownerRoom)
    return
  }
  const access = await $frontend.getCallRoomGuestAccess.execute().catch(() => null)
  if (linkSecret !== null) {
    displayName.value = access?.displayName ?? ''
    phase.value = 'name'
    return
  }
  if (access !== null) {
    roomTitle.value = access.roomTitle
    startSession(access.roomId)
    return
  }
  phase.value = 'invalid'
})

onBeforeUnmount(() => {
  unmounted = true
  unsubscribeCall()
  unsubscribe()
  roomCall.stop()
  session.stop()
})

async function join(): Promise<void> {
  const secret = linkSecret
  const name = displayName.value.trim()
  if (secret === null || !name || busy.value) return
  busy.value = true
  message.value = null
  try {
    const access = await $frontend.joinCallRoom.execute(secret, name)
    linkSecret = null
    roomTitle.value = access.roomTitle
    startSession(access.roomId)
  } catch {
    message.value = 'Не удалось войти: ссылка недействительна, устарела или в комнате слишком много ожидающих.'
  } finally {
    busy.value = false
  }
}

async function decide(guest: CallWaitingGuest, admit: boolean): Promise<void> {
  const id = roomId.value
  if (id === null || busy.value) return
  busy.value = true
  message.value = null
  try {
    if (admit) await $frontend.admitCallRoomGuest.execute(id, guest.guestId)
    else await $frontend.revokeCallRoomGuest.execute(id, guest.guestId)
  } catch {
    message.value = admit ? 'Не удалось впустить гостя.' : 'Не удалось отклонить гостя.'
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="call-room-page">
    <p v-if="phase === 'loading'" class="muted">Открываем комнату…</p>

    <form v-else-if="phase === 'name'" class="call-room-join" @submit.prevent="join">
      <h1>Звонок по приглашению</h1>
      <p>Как вас представить? Организатор увидит это имя и решит, впустить ли вас.</p>
      <input v-model="displayName" name="guest-name" maxlength="40" required autocomplete="nickname" placeholder="Ваше имя" aria-label="Ваше имя">
      <button class="button button--primary" type="submit" :disabled="busy || !displayName.trim()">Попросить войти</button>
      <p v-if="message" class="settings-message" role="status">{{ message }}</p>
    </form>

    <section v-else-if="phase === 'invalid'" class="call-room-join">
      <h1>Ссылка не открылась</h1>
      <p>Попросите организатора прислать ссылку ещё раз.</p>
    </section>

    <section v-else class="call-room-session" aria-live="polite">
      <h1>{{ roomTitle ?? 'Звонок' }}</h1>
      <p class="call-room-status" role="status">{{ statusText }}</p>
      <p v-if="message" class="settings-message" role="status">{{ message }}</p>

      <section v-if="isHost && waiting.length > 0" aria-label="Ждут одобрения">
        <h2>Ждут одобрения</h2>
        <div v-for="guest in waiting" :key="guest.participantId" class="device-session-row">
          <div class="device-session-main"><strong>{{ guest.displayName }}</strong></div>
          <div class="device-session-actions">
            <button class="button button--primary button--compact" type="button" :disabled="busy" @click="decide(guest, true)">Впустить</button>
            <button class="text-button danger-text" type="button" :disabled="busy" @click="decide(guest, false)">Отклонить</button>
          </div>
        </div>
      </section>

      <CallRoomStage
        v-if="state.status === 'joined' && state.ended === null"
        :call="callState"
        :preview="callState.localPreview"
        :local-name="state.you?.displayName ?? 'Вы'"
        :screen-share-supported="roomCall.screenShareSupported"
        @toggle-microphone="roomCall.toggleMicrophone()"
        @toggle-camera="roomCall.toggleCamera()"
        @toggle-screen="roomCall.toggleScreenShare()"
        @leave="leave"
      />
      <button v-else-if="state.ended === null" class="text-button danger-text" type="button" @click="leave">Выйти</button>
      <small class="muted">{{ ROOM_SECURITY_NOTE }}</small>
    </section>
  </div>
</template>
