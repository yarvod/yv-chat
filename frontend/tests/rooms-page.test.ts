import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { reactive, ref } from 'vue'

import type { CallRoom } from '../app/domain/calls/call-room'
import RoomsPage from '../app/pages/rooms.vue'
import { forgetActiveCallRoom, rememberActiveCallRoom } from '../app/presentation/composables/useActiveCallRoom'
import { roomCallKey } from '../app/presentation/composables/useRoomCall'
import {
  sectionTargetsAfter,
  useSectionTargets,
  type SectionTargets,
} from '../app/presentation/composables/useSectionTargets'
import { roomCallHarness } from './room-call-harness'

afterEach(() => {
  vi.unstubAllGlobals()
  forgetActiveCallRoom()
})

function room(roomId: string): CallRoom {
  return {
    roomId,
    title: `Room ${roomId}`,
    linkVersion: 1,
    maxParticipants: 4,
    status: 'active',
    createdAt: '2026-12-01T12:00:00Z',
    updatedAt: '2026-12-01T12:00:00Z',
    expiresAt: null,
  }
}

type Target = string | { path: string, query: { room?: string } }

async function openPage(query: { room?: string } = {}, rooms = [room('a'), room('b')]) {
  const route = reactive<{ path: string, query: { room?: string } }>({ path: '/rooms', query })
  const navigateTo = vi.fn(async (target: Target) => {
    route.query = typeof target === 'string' ? {} : target.query
  })
  vi.stubGlobal('definePageMeta', vi.fn())
  vi.stubGlobal('useRoute', () => route)
  vi.stubGlobal('navigateTo', navigateTo)
  let finishLoading: (rooms: CallRoom[]) => void = () => undefined
  const listed = new Promise<CallRoom[]>(resolve => { finishLoading = resolve })
  vi.stubGlobal('useNuxtApp', () => ({ $frontend: { listCallRooms: { execute: () => listed } } }))
  const call = roomCallHarness()
  const wrapper = mount(RoomsPage, {
    global: {
      provide: { [roomCallKey]: call.roomCall },
      stubs: {
        NuxtLink: true,
        CallRoomSettingsPanel: {
          props: ['room', 'inCall'],
          emits: ['back', 'deleted', 'updated', 'open-call'],
          template: '<div class="panel" :data-in-call="inCall">{{ room.roomId }}</div>',
        },
      },
    },
  })
  return {
    wrapper,
    route,
    call,
    navigateTo,
    load: async () => { finishLoading(rooms); await flushPromises() },
    panel: () => wrapper.find('.panel'),
    pane: () => (wrapper.classes().includes('messenger-shell--conversation') ? 'room' : 'list'),
  }
}

describe('rooms page selection', () => {
  it('opens the room from the route, without flashing the list while loading', async () => {
    const page = await openPage({ room: 'b' })
    expect(page.pane()).toBe('room')
    await page.load()
    expect(page.pane()).toBe('room')
    expect(page.panel().text()).toBe('b')
    expect(page.navigateTo).not.toHaveBeenCalled()
  })

  it('puts a chosen room into the route, so leaving the section keeps it', async () => {
    const page = await openPage()
    await page.load()
    // Wide screens show the first room; on phones the pane stays on the list.
    expect(page.panel().text()).toBe('a')
    expect(page.pane()).toBe('list')

    const rows = page.wrapper.findAll('.call-room-row')
    await rows[1]!.trigger('click')
    await flushPromises()
    expect(page.route.query).toEqual({ room: 'b' })
    expect(page.pane()).toBe('room')
    // The first choice adds a history entry (system back returns to the list), later ones replace it.
    expect(page.navigateTo.mock.calls[0]).toEqual([{ path: '/rooms', query: { room: 'b' } }, { replace: false }])
    await rows[0]!.trigger('click')
    expect(page.navigateTo.mock.calls[1]![1]).toEqual({ replace: true })
  })

  it('goes back to the list and forgets the open room', async () => {
    const page = await openPage({ room: 'b' })
    await page.load()
    page.wrapper.getComponent('.panel').vm.$emit('back')
    await flushPromises()
    expect(page.route.query).toEqual({})
    expect(page.pane()).toBe('list')
  })

  it('leaves a deleted room', async () => {
    const page = await openPage({ room: 'b' })
    await page.load()
    page.wrapper.getComponent('.panel').vm.$emit('deleted', 'b')
    await flushPromises()
    expect(page.route.query).toEqual({})
    expect(page.pane()).toBe('list')
    expect(page.panel().text()).toBe('a')
    expect(page.wrapper.find('[role="alert"]').exists()).toBe(false)
  })

  it('explains a remembered room that no longer exists and shows the list', async () => {
    const page = await openPage({ room: 'gone' })
    await page.load()
    expect(page.route.query).toEqual({})
    expect(page.pane()).toBe('list')
    expect(page.wrapper.get('[role="alert"]').text()).toContain('больше не доступна')
  })
})

describe('rooms page next to a running call', () => {
  it('marks the room, opens the call from it and keeps its title fresh', async () => {
    const page = await openPage({ room: 'a' })
    page.call.join({ roomId: 'a', room: room('a') })
    await page.load()
    expect(page.panel().attributes('data-in-call')).toBe('true')
    expect(page.wrapper.findAll('.call-room-row')[0]!.text()).toContain('в звонке')
    // The bar is the way back; the sidebar link is only for a call lost by a reload.
    expect(page.wrapper.find('.room-sidebar__return').exists()).toBe(false)

    const panel = page.wrapper.getComponent('.panel')
    panel.vm.$emit('open-call')
    expect(page.call.roomCall.expanded.value).toBe(true)
    panel.vm.$emit('updated', { ...room('a'), title: 'Renamed' })
    expect(page.call.roomCall.title.value).toBe('Renamed')

    page.call.roomCall.close()
    await flushPromises()
    expect(page.panel().attributes('data-in-call')).toBe('false')
    expect(page.wrapper.text()).not.toContain('в звонке')
  })

  it('offers to return to a call lost by a reload', async () => {
    rememberActiveCallRoom('b')
    const page = await openPage()
    await page.load()
    expect(page.wrapper.find('.room-sidebar__return').exists()).toBe(true)
    expect(page.wrapper.findAll('.call-room-row')[1]!.text()).toContain('в звонке')
  })
})

describe('section targets', () => {
  const start: SectionTargets = { userId: 'alice', chat: '/chat', rooms: '/rooms' }

  it('remembers what was open in each section independently', () => {
    const visits = ['/chat?conversation=1', '/rooms?room=2', '/settings']
    const targets = visits.reduce((state, fullPath) => (
      sectionTargetsAfter(state, 'alice', { path: fullPath.split('?')[0]!, fullPath })
    ), start)
    expect(targets).toEqual({ userId: 'alice', chat: '/chat?conversation=1', rooms: '/rooms?room=2' })
    // Going back to the list is remembered too.
    expect(sectionTargetsAfter(targets, 'alice', { path: '/rooms', fullPath: '/rooms' }).rooms).toBe('/rooms')
  })

  it('never hands one account\'s chats or rooms to another', () => {
    const alice = { ...start, chat: '/chat?conversation=1', rooms: '/rooms?room=2' }
    expect(sectionTargetsAfter(alice, 'bob', { path: '/settings', fullPath: '/settings' }))
      .toEqual({ userId: 'bob', chat: '/chat', rooms: '/rooms' })
  })

  it('outlives the layout, which the call screen replaces', () => {
    const states = new Map<string, ReturnType<typeof ref>>()
    vi.stubGlobal('useState', (key: string, factory: () => unknown) => {
      if (!states.has(key)) states.set(key, ref(factory()))
      return states.get(key)
    })
    useSectionTargets().remember('alice', { path: '/rooms', fullPath: '/rooms?room=2' })
    expect(useSectionTargets().rooms.value).toBe('/rooms?room=2')
  })
})
