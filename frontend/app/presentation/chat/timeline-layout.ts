import type { TimelineMessage } from '../../application/messaging/timeline-message'
import type { ConversationType } from '../../domain/messaging/models'

export interface TimelineLayoutMessage {
  key: string
  message: TimelineMessage
  joinedToPrevious: boolean
  showSender: boolean
}

/** One local calendar day. Its date label sticks only while the day is on screen. */
export interface TimelineLayoutDay {
  key: string
  label: string
  messages: TimelineLayoutMessage[]
}

const GROUP_WINDOW_MS = 5 * 60 * 1000

export function buildTimelineLayout(
  messages: readonly TimelineMessage[],
  conversationType: ConversationType,
  actorUserId: string,
): TimelineLayoutDay[] {
  const days: TimelineLayoutDay[] = []
  const usedKeys = new Set<string>()
  let previous: TimelineMessage | null = null
  let previousDay = ''

  for (const message of messages) {
    const createdAt = new Date(message.createdAt)
    const day = localDayKey(createdAt)
    let current = days.at(-1)
    if (!current || day !== previousDay) {
      // Order follows the server sequence, so a corrected clock can repeat a day.
      const key = usedKeys.has(day) ? `day-${day}-${message.messageId}` : `day-${day}`
      usedKeys.add(day)
      current = { key, label: formatDay(createdAt), messages: [] }
      days.push(current)
    }
    const joinedToPrevious = previous !== null
      && previousDay === day
      && previous.senderUserId === message.senderUserId
      && createdAt.getTime() - new Date(previous.createdAt).getTime() <= GROUP_WINDOW_MS
      && previous.contentState === message.contentState
    current.messages.push({
      key: message.messageId,
      message,
      joinedToPrevious,
      showSender: conversationType === 'group'
        && message.senderUserId !== actorUserId
        && !joinedToPrevious,
    })
    previous = message
    previousDay = day
  }
  return days
}

function localDayKey(date: Date): string {
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`
}

function formatDay(date: Date): string {
  return new Intl.DateTimeFormat('ru-RU', {
    day: 'numeric',
    month: 'long',
    year: date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric',
  }).format(date)
}
