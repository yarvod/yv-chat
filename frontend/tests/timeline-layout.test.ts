import { describe, expect, it } from 'vitest'

import type { TimelineMessage } from '../app/application/messaging/timeline-message'
import { buildTimelineLayout } from '../app/presentation/chat/timeline-layout'

function message(
  messageId: string,
  senderUserId: string,
  createdAt: string,
): TimelineMessage {
  return {
    messageId,
    clientMessageId: `client-${messageId}`,
    conversationId: 'conversation-1',
    senderUserId,
    senderDeviceId: `device-${senderUserId}`,
    protocolVersion: 1,
    sequence: Number(messageId.slice(1)),
    createdAt,
    expiresAt: '2026-09-10T12:00:00Z',
    ciphertextBase64: 'b3BhcXVl',
    deletionReason: null,
    deletedAt: null,
    contentState: 'available',
    displayBody: messageId,
    contentSecure: false,
  }
}

describe('timeline presentation layout', () => {
  it('adds day separators and groups only nearby messages from the same sender', () => {
    const layout = buildTimelineLayout([
      message('m1', 'bob', '2026-08-11T12:00:00Z'),
      message('m2', 'bob', '2026-08-11T12:03:00Z'),
      message('m3', 'bob', '2026-08-11T12:10:00Z'),
      message('m4', 'alice', '2026-08-11T12:11:00Z'),
      message('m5', 'bob', '2026-08-12T09:00:00Z'),
    ], 'group', 'alice')

    // A label lives inside its own day, so the next day pushes it away.
    expect(layout.map(day => [day.label, day.messages.map(item => item.key)])).toEqual([
      [expect.stringContaining('11 августа'), ['m1', 'm2', 'm3', 'm4']],
      [expect.stringContaining('12 августа'), ['m5']],
    ])
    const messages = layout.flatMap(day => day.messages)
    expect(messages.map(item => item.joinedToPrevious)).toEqual([
      false, true, false, false, false,
    ])
    expect(messages.map(item => item.showSender)).toEqual([
      true, false, true, false, true,
    ])
  })

  it('does not add sender labels to direct conversations', () => {
    const layout = buildTimelineLayout([
      message('m1', 'bob', '2026-08-11T12:00:00Z'),
    ], 'direct', 'alice')

    expect(layout[0]?.messages[0]?.showSender).toBe(false)
  })

  it('keeps day keys unique when a corrected clock repeats a day', () => {
    const layout = buildTimelineLayout([
      message('m1', 'bob', '2026-08-11T12:00:00Z'),
      message('m2', 'bob', '2026-08-12T12:00:00Z'),
      message('m3', 'bob', '2026-08-11T12:05:00Z'),
    ], 'direct', 'alice')

    expect(layout.map(day => day.messages.length)).toEqual([1, 1, 1])
    expect(new Set(layout.map(day => day.key)).size).toBe(3)
  })
})
