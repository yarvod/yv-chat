import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import CallRoomSettingsForm from '../app/components/calls/rooms/manage/CallRoomSettingsForm.vue'
import type { CallRoom } from '../app/domain/calls/call-room'

const NOW = new Date('2026-12-25T10:30:00.000Z')
const WEEK_LATER = '2027-01-01T10:30:00.000Z'

const room: CallRoom = {
  roomId: 'room-1',
  title: 'Планёрка',
  linkVersion: 1,
  maxParticipants: 4,
  status: 'active',
  createdAt: '2026-12-20T10:00:00.000Z',
  updatedAt: '2026-12-20T10:00:00.000Z',
  expiresAt: null,
}

describe('call room expiry', () => {
  const execute = vi.fn()

  beforeEach(() => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
    execute.mockReset().mockResolvedValue(room)
    vi.stubGlobal('useNuxtApp', () => ({ $frontend: { updateCallRoomSettings: { execute } } }))
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('offers a week when a permanent room becomes temporary', async () => {
    const wrapper = mount(CallRoomSettingsForm, { props: { room } })
    await wrapper.get('input[name="room-permanent"]').setValue(false)

    expect((wrapper.get('input[name="room-expires-at"]').element as HTMLInputElement).value).not.toBe('')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(execute).toHaveBeenCalledWith('room-1', expect.objectContaining({ expiresAt: WEEK_LATER }))
  })

  it('keeps the date the room already has', async () => {
    const expiresAt = '2026-12-28T09:00:00.000Z'
    const wrapper = mount(CallRoomSettingsForm, { props: { room: { ...room, expiresAt } } })
    await wrapper.get('input[name="room-permanent"]').setValue(true)
    await wrapper.get('input[name="room-permanent"]').setValue(false)

    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(execute).toHaveBeenCalledWith('room-1', expect.objectContaining({ expiresAt }))
  })
})
