import { computed, inject, ref, shallowRef, type InjectionKey } from 'vue'

import {
  INITIAL_CALL_ROOM_SESSION_STATE,
  type CallRoomSessionService,
  type CallRoomSessionState,
} from '../../application/calls/rooms/call-room-session-service'
import type {
  AdmitCallRoomGuest,
  RevokeCallRoomGuest,
} from '../../application/calls/rooms/manage-call-room-guests'
import type { EndCallRoomCall, ListCallRooms } from '../../application/calls/rooms/manage-call-rooms'
import {
  IDLE_ROOM_CALL_STATE,
  roomCallReady,
  type RoomCallService,
  type RoomCallSession,
  type RoomCallState,
  type RoomJoinPreferences,
} from '../../application/calls/rooms/room-call-service'
import type { ClipboardPort } from '../../application/ports/clipboard'
import type { ScreenWakeLock } from '../../application/ports/screen-wake-lock'
import type { CallRoom, CallWaitingGuest } from '../../domain/calls/call-room'
import {
  callRoomTitle,
  type RoomCallNotice,
  type RoomSettingsLoad,
} from '../calls/call-room-view'
import { forgetActiveCallRoom, rememberActiveCallRoom } from './useActiveCallRoom'
import { useCallRoomLinks } from './useCallRoomLinks'

type SessionService = RoomCallSession & Pick<CallRoomSessionService, 'start' | 'leave' | 'stop'>
type MediaService = Pick<
  RoomCallService,
  | 'screenShareSupported'
  | 'subscribe'
  | 'primeMedia'
  | 'start'
  | 'stop'
  | 'toggleMicrophone'
  | 'toggleCamera'
  | 'toggleScreenShare'
>

export interface RoomCallFrontend {
  createCallRoomSession(): SessionService
  createRoomCall(session: SessionService): MediaService
  createScreenWakeLock(): ScreenWakeLock
  listCallRooms: Pick<ListCallRooms, 'execute'>
  admitCallRoomGuest: Pick<AdmitCallRoomGuest, 'execute'>
  revokeCallRoomGuest: Pick<RevokeCallRoomGuest, 'execute'>
  endCallRoomCall: Pick<EndCallRoomCall, 'execute'>
  clipboard: Pick<ClipboardPort, 'writeText'>
}

/** What the participant entered with; kept for "enter again". */
export interface RoomCallEntry {
  roomId: string
  /** Title known to a guest; the host's comes with the room itself. */
  title: string | null
  displayName: string
  host: boolean
  room: CallRoom | null
  preferences: RoomJoinPreferences
}

interface Services {
  session: SessionService
  media: MediaService
  wakeLock: ScreenWakeLock
  unsubscribe: () => void
}

const NOTICE_MS = 4_000

/**
 * The room call of this tab. It belongs to the app, not to a page, so it goes on
 * while the participant uses the messenger: `/call` and the app layout only show it.
 */
export function createRoomCallController(frontend: RoomCallFrontend) {
  const links = useCallRoomLinks()
  const entry = shallowRef<RoomCallEntry | null>(null)
  const session = shallowRef<CallRoomSessionState>(INITIAL_CALL_ROOM_SESSION_STATE)
  const call = shallowRef<RoomCallState>(IDLE_ROOM_CALL_STATE)
  const screenShareSupported = ref(false)
  const room = shallowRef<CallRoom | null>(null)
  const roomLoad = ref<RoomSettingsLoad>('idle')
  const pendingGuests = ref<string[]>([])
  const ending = ref(false)
  const notice = shallowRef<RoomCallNotice | null>(null)
  /** Over the messenger the call is a bar until the participant expands it. */
  const expanded = ref(false)
  const playRequest = ref(0)
  const blockedAudio = ref<string[]>([])
  let services: Services | null = null
  let noticeTimer: ReturnType<typeof setTimeout> | null = null

  /** Entered and not over yet, waiting for approval included. */
  const live = computed(() => entry.value !== null && session.value.ended === null)
  // Once media runs, stay in the call even if the host drops out, so controls stay reachable.
  const inCall = computed(() => (
    live.value
    && session.value.status === 'joined'
    && (roomCallReady(session.value) || call.value.media !== 'idle')
  ))
  const liveRoomId = computed(() => (live.value ? entry.value?.roomId ?? null : null))
  const isHost = computed(() => session.value.you?.role === 'host' || entry.value?.host === true)
  const title = computed(() => (
    room.value === null ? entry.value?.title ?? 'Звонок' : callRoomTitle(room.value)
  ))
  const inviteLink = computed(() => (
    isHost.value && entry.value !== null ? links.get(entry.value.roomId) ?? null : null
  ))
  const audioBlocked = computed(() => blockedAudio.value.some(
    id => call.value.remotes.some(remote => remote.participantId === id),
  ))

  /** Built for the first call: the media adapter needs APIs that not every browser has. */
  function connect(): Services {
    if (services !== null) return services
    const sessionService = frontend.createCallRoomSession()
    const media = frontend.createRoomCall(sessionService)
    const wakeLock = frontend.createScreenWakeLock()
    screenShareSupported.value = media.screenShareSupported
    const unsubscribeSession = sessionService.subscribe(next => {
      sessionChanged(next)
      wakeLock.hold(inCall.value)
    })
    const unsubscribeMedia = media.subscribe(next => {
      callChanged(next)
      wakeLock.hold(inCall.value)
    })
    services = {
      session: sessionService,
      media,
      wakeLock,
      unsubscribe: () => {
        unsubscribeSession()
        unsubscribeMedia()
      },
    }
    return services
  }

  function sessionChanged(next: CallRoomSessionState): void {
    session.value = next
    if (next.ended !== null) forgetActiveCallRoom()
    else if (entry.value !== null && next.status === 'joined') rememberActiveCallRoom(entry.value.roomId)
  }

  function callChanged(next: RoomCallState): void {
    const interrupted = call.value.microphoneInterrupted
    call.value = next
    // The interruption itself usually happens while the page is out of sight.
    if (interrupted && !next.microphoneInterrupted && inCall.value && next.microphoneAvailable) {
      showNotice('Микрофон снова работает. До этого вас могли не слышать.', false)
    }
  }

  function showNotice(text: string, error: boolean): void {
    dismissNotice()
    notice.value = { text, error }
    if (!error) noticeTimer = setTimeout(dismissNotice, NOTICE_MS)
  }

  function dismissNotice(): void {
    if (noticeTimer !== null) clearTimeout(noticeTimer)
    noticeTimer = null
    notice.value = null
  }

  /** Call first in the click handler: only there may the browser ask for permission. */
  function prime(preferences: RoomJoinPreferences): void {
    void connect().media.primeMedia(preferences)
  }

  /** Enter a room. A call that is still going on is left first: one call at a time. */
  function start(next: RoomCallEntry): void {
    const { session: sessionService, media } = connect()
    leave()
    entry.value = next
    room.value = next.room
    roomLoad.value = next.room === null ? 'idle' : 'ready'
    pendingGuests.value = []
    blockedAudio.value = []
    dismissNotice()
    media.start(next.roomId, next.preferences)
    sessionService.start(next.roomId)
    if (next.host && next.room === null) void loadRoom()
  }

  /** "Enter again" after the call is over; call directly from a click. */
  function rejoin(): void {
    const last = entry.value
    if (last === null) return
    prime(last.preferences)
    start({ ...last, room: room.value })
  }

  /** Leave the call but keep it on screen as over, so the participant may return. */
  function leave(): void {
    if (services === null || !live.value) return
    services.media.stop()
    services.session.leave()
  }

  /** Leave the call, if it still goes on, and forget it. */
  function close(): void {
    leave()
    services?.media.stop()
    services?.session.stop()
    entry.value = null
    room.value = null
    roomLoad.value = 'idle'
    pendingGuests.value = []
    blockedAudio.value = []
    expanded.value = false
    dismissNotice()
  }

  /** The app itself goes away. Nobody is told: the seat is kept as after a lost connection. */
  function dispose(): void {
    dismissNotice()
    services?.unsubscribe()
    services?.media.stop()
    services?.session.stop()
    services?.wakeLock.hold(false)
    services = null
  }

  async function loadRoom(): Promise<void> {
    const roomId = entry.value?.roomId
    if (roomId === undefined) return
    roomLoad.value = 'loading'
    const rooms = await frontend.listCallRooms.execute().catch(() => [])
    if (entry.value?.roomId !== roomId) return
    room.value = rooms.find(item => item.roomId === roomId) ?? null
    roomLoad.value = room.value === null ? 'failed' : 'ready'
  }

  /** Settings saved in the call or in the rooms section. */
  function roomUpdated(updated: CallRoom): void {
    if (entry.value?.roomId === updated.roomId) room.value = updated
  }

  async function decide(guest: CallWaitingGuest, admit: boolean): Promise<void> {
    const roomId = entry.value?.roomId
    if (roomId === undefined || pendingGuests.value.includes(guest.guestId)) return
    dismissNotice()
    pendingGuests.value = [...pendingGuests.value, guest.guestId]
    try {
      if (admit) await frontend.admitCallRoomGuest.execute(roomId, guest.guestId)
      else await frontend.revokeCallRoomGuest.execute(roomId, guest.guestId)
    } catch {
      if (liveRoomId.value === roomId) {
        showNotice(admit ? `Не удалось впустить «${guest.displayName}».` : `Не удалось отклонить «${guest.displayName}».`, true)
      }
    } finally {
      pendingGuests.value = pendingGuests.value.filter(item => item !== guest.guestId)
    }
  }

  async function endForEveryone(): Promise<void> {
    const roomId = entry.value?.roomId
    if (roomId === undefined || ending.value) return
    ending.value = true
    try {
      // The server then removes everyone, including us, with `ended`.
      await frontend.endCallRoomCall.execute(roomId)
    } catch {
      if (liveRoomId.value === roomId) showNotice('Не удалось завершить звонок.', true)
    } finally {
      ending.value = false
    }
  }

  async function copyInviteLink(): Promise<void> {
    const link = inviteLink.value
    if (link === null) return
    try {
      await frontend.clipboard.writeText(link)
      showNotice('Ссылка скопирована. Отправьте её гостям.', false)
    } catch {
      showNotice('Не удалось скопировать ссылку. Откройте «Участники» и скопируйте её вручную.', true)
    }
  }

  function markAudio(participantId: string, blocked: boolean): void {
    const others = blockedAudio.value.filter(id => id !== participantId)
    blockedAudio.value = blocked ? [...others, participantId] : others
  }

  return {
    entry,
    session,
    call,
    screenShareSupported,
    room,
    roomLoad,
    pendingGuests,
    ending,
    notice,
    expanded,
    playRequest,
    live,
    inCall,
    liveRoomId,
    isHost,
    title,
    inviteLink,
    audioBlocked,
    prime,
    start,
    rejoin,
    leave,
    close,
    dispose,
    loadRoom,
    roomUpdated,
    decide,
    endForEveryone,
    copyInviteLink,
    dismissNotice,
    markAudio,
    /** Retry blocked or paused playback; from a user gesture it always succeeds. */
    playAudio: (): void => { playRequest.value += 1 },
    expand: (): void => { expanded.value = true },
    collapse: (): void => { expanded.value = false },
    toggleMicrophone: (): void => { void services?.media.toggleMicrophone() },
    toggleCamera: (): void => { void services?.media.toggleCamera() },
    toggleScreenShare: (): void => { void services?.media.toggleScreenShare() },
  }
}

export type RoomCallController = ReturnType<typeof createRoomCallController>

export const roomCallKey: InjectionKey<RoomCallController> = Symbol('room-call')

export function useRoomCall(): RoomCallController {
  const controller = inject(roomCallKey)
  if (!controller) throw new Error('room call is not provided')
  return controller
}
