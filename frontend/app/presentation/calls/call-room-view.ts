import type { CallRoomSessionEnd, CallRoomSessionState } from '../../application/calls/rooms/call-room-session-service'
import type { RoomCallState, RoomMediaError } from '../../application/calls/rooms/room-call-service'
import type { RoomPeerState } from '../../application/ports/room-call-media'
import type { CallParticipantStatus, CallRoom, CallWaitingGuest } from '../../domain/calls/call-room'

export const ROOM_SECURITY_NOTE = 'Соединение шифруется, но собеседник не проверен.'

export function callRoomTitle(room: Pick<CallRoom, 'title'> | { roomTitle: string | null }): string {
  const title = 'title' in room ? room.title : room.roomTitle
  return title ?? 'Звонок'
}

export function callRoomEndText(end: CallRoomSessionEnd): string {
  switch (end) {
    case 'replaced': return 'Звонок открыт в другой вкладке или на другом устройстве.'
    case 'revoked': return 'Организатор закрыл вам доступ к комнате.'
    case 'ended': return 'Организатор завершил звонок.'
    case 'deleted': return 'Комната удалена.'
    case 'host_timeout': return 'Организатор так и не вернулся. Откройте ссылку снова позже.'
    case 'unauthorized': return 'Нет доступа к комнате. Откройте ссылку приглашения ещё раз.'
    case 'left': return 'Вы вышли из звонка.'
  }
}

/** One short line describing where the local participant is right now. */
export function callRoomStatusText(state: CallRoomSessionState): string {
  if (state.ended !== null) return callRoomEndText(state.ended)
  if (state.connection === 'reconnecting') return 'Переподключение…'
  if (state.connection === 'connecting' || state.status === null) return 'Подключение…'
  switch (state.status) {
    case 'waiting_approval': return 'Ждём, пока организатор вас впустит.'
    case 'waiting_seat': return 'Вас впустили, но комната заполнена. Ждём свободного места.'
    case 'joined': {
      const host = state.participants.find(item => item.role === 'host')
      if (state.you?.role === 'host') {
        return state.participants.length === 0 ? 'Вы в комнате. Пока никого нет.' : 'Вы в комнате.'
      }
      if (host === undefined) return 'Ждём организатора.'
      return host.connected ? 'Вы в комнате.' : 'Организатор переподключается…'
    }
  }
}

export function formatRoomDate(value: string): string {
  return new Intl.DateTimeFormat('ru-RU', { dateStyle: 'medium', timeStyle: 'short' })
    .format(new Date(value))
}

export function roomMediaErrorText(error: RoomMediaError): string {
  switch (error) {
    case 'microphone_denied': return 'Нет доступа к микрофону: вас не слышно, но вы слышите остальных. Разрешите микрофон в настройках браузера.'
    case 'camera_failed': return 'Не удалось включить камеру. Проверьте разрешение и не занята ли она другим приложением.'
    case 'screen_failed': return 'Показ экрана отменён или запрещён системой.'
    case 'calls_unavailable': return 'Звонки сейчас недоступны на сервере.'
  }
}

export function roomPeerStateText(state: RoomPeerState, connected: boolean): string | null {
  if (!connected) return 'переподключается…'
  switch (state) {
    case 'connecting': return 'соединяем…'
    case 'reconnecting': return 'восстанавливаем связь…'
    case 'failed': return 'нет связи'
    case 'connected':
    case 'closed':
      return null
  }
}


/** Short headline for the end-of-call card. */
export function callRoomEndTitle(end: CallRoomSessionEnd): string {
  switch (end) {
    case 'left': return 'Вы вышли из звонка'
    case 'replaced': return 'Звонок открыт в другом месте'
    case 'revoked': return 'Доступ закрыт'
    case 'ended': return 'Звонок завершён'
    case 'deleted': return 'Комната удалена'
    case 'host_timeout': return 'Организатор не вернулся'
    case 'unauthorized': return 'Нет доступа'
  }
}

/** Ends after which the same access can simply enter again. */
export function callRoomCanRejoin(end: CallRoomSessionEnd): boolean {
  return end === 'left' || end === 'replaced' || end === 'host_timeout'
}

/** End-of-call text from the local participant's point of view. */
export function callRoomEndTextFor(end: CallRoomSessionEnd, isHost: boolean): string {
  if (isHost && end === 'ended') return 'Звонок завершён для всех. Комната и ссылка остались.'
  return callRoomEndText(end)
}

/** First letter of a display name for avatars; safe for emoji and surrogate pairs. */
export function participantInitial(name: string): string {
  const first = Array.from(name.trim())[0]
  return first === undefined ? '?' : first.toLocaleUpperCase('ru-RU')
}

/**
 * "N из M": joined participants including the local one, of the room limit. The
 * host passes the limit of the freshly loaded/saved room, which may be newer than
 * the one in the last session snapshot.
 */
export function roomParticipantCountText(
  state: CallRoomSessionState,
  maxParticipants: number | null = state.maxParticipants,
): string {
  const present = state.participants.length + (state.you === null ? 0 : 1)
  return maxParticipants === null ? String(present) : `${present} из ${maxParticipants}`
}

/** Guests asking to enter right now (not those already admitted and waiting for a seat). */
export function guestsAwaitingApproval(state: CallRoomSessionState): CallWaitingGuest[] {
  return state.waiting.filter(item => item.status === 'waiting_approval')
}

export function knockText(guest: Pick<CallWaitingGuest, 'displayName'>): string {
  return `«${guest.displayName}» хочет войти`
}

export function waitingGuestStatusText(status: CallParticipantStatus): string {
  switch (status) {
    case 'waiting_approval': return 'просит войти'
    case 'waiting_seat': return 'впущен, ждёт свободного места'
    case 'joined': return 'в звонке'
  }
}

/** A short transient message on the call stage (host actions, copy feedback). */
export interface RoomCallNotice {
  text: string
  error: boolean
}

/** Loading state of the host's room object (invite link and settings cards). */
export type RoomSettingsLoad = 'idle' | 'loading' | 'ready' | 'failed'

export type RoomStageLayout = 'solo' | 'duo' | 'grid'

/** Gallery shape: alone, one-to-one (remote large + self picture-in-picture), 2x2. */
export function roomStageLayout(tileCount: number): RoomStageLayout {
  if (tileCount <= 1) return 'solo'
  return tileCount === 2 ? 'duo' : 'grid'
}

export interface RoomMicrophoneControl {
  /** Stable accessible name; the on/off state is conveyed by aria-pressed. */
  label: string
  /** What a click does, for the tooltip. */
  hint: string
  icon: 'microphone' | 'microphone-off'
  pressed: boolean
  unavailable: boolean
}

/** The mic button doubles as "ask for the microphone again" after a denied capture. */
export function roomMicrophoneControl(
  call: { media: 'idle' | 'starting' | 'ready', microphoneEnabled: boolean, microphoneAvailable: boolean },
): RoomMicrophoneControl {
  if (call.media === 'ready' && !call.microphoneAvailable) {
    return {
      label: 'Микрофон недоступен. Запросить доступ ещё раз',
      hint: 'Запросить доступ к микрофону',
      icon: 'microphone-off',
      pressed: false,
      unavailable: true,
    }
  }
  return call.microphoneEnabled
    ? { label: 'Микрофон', hint: 'Выключить микрофон', icon: 'microphone', pressed: true, unavailable: false }
    : { label: 'Микрофон', hint: 'Включить микрофон', icon: 'microphone-off', pressed: false, unavailable: false }
}

/**
 * The one line of the minimized call. Things the participant must act on come first:
 * the stage and its notices are out of sight.
 */
export function roomCallBarStatus(state: {
  session: CallRoomSessionState
  call: Pick<RoomCallState, 'media' | 'microphoneInterrupted' | 'screenSharing'>
  audioBlocked: boolean
  notice: RoomCallNotice | null
  maxParticipants: number | null
}): string {
  const { session, call } = state
  if (session.ended !== null) return callRoomEndTitle(session.ended)
  if (session.connection !== 'open' || session.status !== 'joined') return callRoomStatusText(session)
  if (call.microphoneInterrupted) return 'Система отключила микрофон — вас не слышно'
  if (state.audioBlocked) return 'Нажмите, чтобы включить звук'
  if (state.notice !== null) return state.notice.text
  if (call.media === 'starting') return 'Включаем микрофон…'
  const count = `В звонке ${roomParticipantCountText(session, state.maxParticipants)}`
  return call.screenSharing ? `${count} · вы показываете экран` : count
}
