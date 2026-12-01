import type { CallRoomSessionEnd, CallRoomSessionState } from '../../application/calls/rooms/call-room-session-service'
import type { RoomMediaError } from '../../application/calls/rooms/room-call-service'
import type { RoomPeerState } from '../../application/ports/room-call-media'
import type { CallRoom } from '../../domain/calls/call-room'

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
