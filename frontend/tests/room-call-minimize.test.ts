import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { nextTick, reactive, ref } from 'vue'

import App from '../app/app.vue'
import RoomCallAudio from '../app/components/calls/rooms/RoomCallAudio.vue'
import RoomCallDock from '../app/components/calls/rooms/RoomCallDock.vue'
import CallPage from '../app/pages/call.vue'
import { roomCallBarStatus } from '../app/presentation/calls/call-room-view'
import { activeCallRoom, forgetActiveCallRoom } from '../app/presentation/composables/useActiveCallRoom'
import { roomCallKey } from '../app/presentation/composables/useRoomCall'
import { roomCallHarness } from './room-call-harness'

type Harness = ReturnType<typeof roomCallHarness>

const ANNA = { participantId: 'p-anna', guestId: 'g-anna', displayName: 'Анна', status: 'waiting_approval' as const }

/** happy-dom's MediaStream lacks track accessors; real browsers provide them. */
class EmptyStream extends MediaStream {
  override getTracks(): MediaStreamTrack[] { return [] }
  override getVideoTracks(): MediaStreamTrack[] { return [] }
}

function remote(audio: MediaStream | null = null) {
  return {
    participantId: 'b', displayName: 'Bob', role: 'guest' as const, connected: true,
    audio, video: null, peerState: 'connected' as const,
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  forgetActiveCallRoom()
})

function stubNuxt(options: { query?: { room?: string }, signedIn?: boolean, linkSecret?: string | null } = {}) {
  const route = reactive({ path: '/call', fullPath: '/call', query: options.query ?? {}, meta: { layout: 'call' } })
  const navigateTo = vi.fn(async () => undefined)
  const states = new Map<string, ReturnType<typeof ref>>()
  const $frontend = {
    haptics: { perform: vi.fn() },
    listCallRooms: { execute: vi.fn(async () => []) },
    consumeCallRoomLinkFragment: { execute: vi.fn(() => options.linkSecret ?? null) },
    getCallRoomGuestAccess: {
      execute: vi.fn(async () => ({
        guestId: 'g', roomId: 'room-1', roomTitle: 'Daily', displayName: 'Bob', status: 'waiting', expiresAt: '2026-12-26T00:00:00Z',
      })),
    },
    loadCurrentAccount: {
      execute: vi.fn(async () => {
        if (!options.signedIn) throw new Error('unauthorized')
        return {}
      }),
    },
  }
  vi.stubGlobal('definePageMeta', vi.fn())
  vi.stubGlobal('useRoute', () => route)
  vi.stubGlobal('navigateTo', navigateTo)
  vi.stubGlobal('useNuxtApp', () => ({ $frontend }))
  vi.stubGlobal('useState', (key: string, factory: () => unknown) => {
    if (!states.has(key)) states.set(key, ref(factory()))
    return states.get(key)
  })
  return { route, navigateTo, $frontend }
}

async function mountPage(harness: Harness) {
  const wrapper = mount(CallPage, {
    global: { provide: { [roomCallKey]: harness.roomCall }, stubs: { NuxtLink: true } },
  })
  await flushPromises()
  return wrapper
}

function mountDock(harness: Harness) {
  return mount(RoomCallDock, {
    attachTo: document.body,
    global: { provide: { [roomCallKey]: harness.roomCall } },
  })
}

const minimize = 'button[aria-label="Свернуть звонок"]'

describe('minimizing a room call', () => {
  it('opens the messenger and keeps the host in the call', async () => {
    const harness = roomCallHarness()
    const { navigateTo } = stubNuxt({ query: { room: 'room-1' } })
    const page = await mountPage(harness)
    await page.get('form').trigger('submit')
    expect(harness.callService.primeMedia).toHaveBeenCalledWith({ microphone: true, camera: false })
    harness.admitted()
    await nextTick()

    await page.get(minimize).trigger('click')
    expect(navigateTo).toHaveBeenCalledWith('/chat', { replace: true })
    page.unmount()

    expect(harness.sessionService.leave).not.toHaveBeenCalled()
    expect(harness.callService.stop).not.toHaveBeenCalled()
    expect(harness.roomCall.inCall.value).toBe(true)
    expect(harness.wakeLock.hold).toHaveBeenLastCalledWith(true)
    expect(activeCallRoom()).toBe('room-1')
  })

  it('is offered to a guest only when the browser also holds an account', async () => {
    for (const signedIn of [false, true]) {
      const harness = roomCallHarness()
      stubNuxt({ signedIn })
      const page = await mountPage(harness)
      await page.get('form').trigger('submit')
      harness.admitted(false)
      await flushPromises()
      expect(page.find('.room-call__stage').exists()).toBe(true)
      expect(page.find(minimize).exists()).toBe(signedIn)
      page.unmount()
    }
  })

  it('gives up the seat when the page is left while still waiting', async () => {
    const harness = roomCallHarness()
    stubNuxt()
    const page = await mountPage(harness)
    await page.get('form').trigger('submit')
    harness.pushSession({ connection: 'open', status: 'waiting_approval' })
    await nextTick()
    expect(page.text()).toContain('Ждём, пока организатор вас впустит.')

    page.unmount()
    expect(harness.sessionService.leave).toHaveBeenCalledOnce()
    expect(harness.roomCall.entry.value).toBeNull()
  })

  it('shows the running call again instead of the pre-join screen', async () => {
    const harness = roomCallHarness()
    stubNuxt({ query: { room: 'room-1' } })
    harness.join()
    const page = await mountPage(harness)

    expect(page.find('.room-call__stage').exists()).toBe(true)
    expect(harness.sessionService.start).toHaveBeenCalledOnce()
    page.unmount()
    expect(harness.roomCall.live.value).toBe(true)
  })

  it('keeps the running call while another room is only being looked at, then switches', async () => {
    const harness = roomCallHarness()
    stubNuxt({ query: { room: 'room-2' } })
    harness.join()
    const page = await mountPage(harness)
    expect(page.find('form').exists()).toBe(true)
    expect(harness.sessionService.leave).not.toHaveBeenCalled()

    await page.get('form').trigger('submit')
    expect(harness.sessionService.leave).toHaveBeenCalledOnce()
    expect(harness.sessionService.start).toHaveBeenLastCalledWith('room-2')
    expect(harness.roomCall.liveRoomId.value).toBe('room-2')
    page.unmount()
  })
})

describe('room call over the messenger', () => {
  it('is a bar with quick controls that expands to the full call and back', async () => {
    const harness = roomCallHarness()
    const { route } = stubNuxt()
    const dock = mountDock(harness)
    expect(dock.find('.room-call-mini').exists()).toBe(false)

    harness.join()
    await nextTick()
    expect(dock.get('.voice-call-mini__copy').text()).toBe('DailyВ звонке 2 из 4')
    await dock.get('button[aria-label="Микрофон"]').trigger('click')
    await dock.get('button[aria-label="Камера"]').trigger('click')
    expect(harness.callService.toggleMicrophone).toHaveBeenCalledOnce()
    expect(harness.callService.toggleCamera).toHaveBeenCalledOnce()

    expect(dock.get('.room-call-mini').attributes('inert')).toBeUndefined()
    const main = dock.get<HTMLButtonElement>('.voice-call-mini__main')
    main.element.focus()
    await main.trigger('click')
    // The bar stays in the layout, out of reach, so the chat below does not lose its scroll position.
    expect(dock.get('.room-call-mini').attributes('inert')).toBeDefined()
    expect(dock.get('[role="dialog"]').attributes('aria-label')).toBe('Daily')
    await dock.get(minimize).trigger('click')
    expect(dock.find('[role="dialog"]').exists()).toBe(false)
    expect(dock.get('.room-call-mini').attributes('inert')).toBeUndefined()
    expect(document.activeElement).toBe(main.element)

    // System back or an opened notification: show the screen under the call.
    await dock.get('.voice-call-mini__main').trigger('click')
    route.fullPath = '/chat?conversation=1'
    await nextTick()
    expect(dock.find('[role="dialog"]').exists()).toBe(false)
    expect(dock.find('.room-call-mini').exists()).toBe(true)
    expect(harness.sessionService.leave).not.toHaveBeenCalled()
    dock.unmount()
  })

  it('leaves from the bar', async () => {
    const harness = roomCallHarness()
    stubNuxt()
    const dock = mountDock(harness)
    harness.join()
    await nextTick()
    await dock.get('button[aria-label="Выйти из звонка"]').trigger('click')

    expect(harness.sessionService.leave).toHaveBeenCalledOnce()
    expect(harness.callService.stop).toHaveBeenCalled()
    expect(harness.wakeLock.hold).toHaveBeenLastCalledWith(false)
    expect(dock.find('.room-call-mini').exists()).toBe(false)
    expect(activeCallRoom()).toBeNull()
    dock.unmount()
  })

  it('says that the call is over instead of just disappearing', async () => {
    const harness = roomCallHarness()
    stubNuxt()
    const dock = mountDock(harness)
    harness.join({ host: false })
    harness.pushSession({ connection: 'closed', ended: 'ended' })
    await nextTick()

    expect(dock.text()).toContain('Звонок завершён')
    expect(dock.find('button[aria-label="Микрофон"]').exists()).toBe(false)
    await dock.get('button[aria-label="Закрыть"]').trigger('click')
    expect(dock.find('.room-call-mini').exists()).toBe(false)
    dock.unmount()
  })

  it('lets the host answer a knock without expanding the call', async () => {
    const harness = roomCallHarness()
    stubNuxt()
    const dock = mountDock(harness)
    harness.join()
    harness.pushSession({ waiting: [ANNA] })
    await nextTick()
    expect(dock.get('.room-call-mini__knock').text()).toContain('«Анна» хочет войти')

    harness.frontend.admitCallRoomGuest.execute.mockRejectedValueOnce(new Error('offline'))
    const admit = dock.findAll('button').find(button => button.text() === 'Впустить')
    await admit?.trigger('click')
    await flushPromises()
    expect(harness.frontend.admitCallRoomGuest.execute).toHaveBeenCalledWith('room-1', 'g-anna')
    expect(dock.get('.voice-call-mini__copy').text()).toContain('Не удалось впустить «Анна».')
    dock.unmount()
  })

  it('never shows waiting guests to another guest', async () => {
    const harness = roomCallHarness()
    stubNuxt()
    const dock = mountDock(harness)
    harness.join({ host: false })
    harness.pushSession({ waiting: [ANNA] })
    await nextTick()
    expect(dock.find('.room-call-mini__knock').exists()).toBe(false)
    dock.unmount()
  })

  it('puts problems the participant must notice before the head count', () => {
    const { roomCall, join, pushSession } = roomCallHarness()
    join()
    const status = (patch: Partial<Parameters<typeof roomCallBarStatus>[0]> = {}) => roomCallBarStatus({
      session: roomCall.session.value, call: roomCall.call.value, audioBlocked: false, notice: null, maxParticipants: 4, ...patch,
    })
    expect(status()).toBe('В звонке 2 из 4')
    expect(status({ call: { ...roomCall.call.value, screenSharing: true } })).toContain('вы показываете экран')
    expect(status({ audioBlocked: true })).toContain('включить звук')
    expect(status({ audioBlocked: true, call: { ...roomCall.call.value, microphoneInterrupted: true } })).toContain('вас не слышно')
    pushSession({ connection: 'reconnecting' })
    expect(status({ audioBlocked: true })).toBe('Переподключение…')
  })
})

describe('room call sound', () => {
  it('plays on its own element, asks for a tap when blocked and resumes on return', async () => {
    const harness = roomCallHarness()
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockRejectedValue(new Error('NotAllowedError'))
    const wrapper = mount(RoomCallAudio, { global: { provide: { [roomCallKey]: harness.roomCall } } })
    harness.join()
    const stream = new EmptyStream()
    harness.pushCall({ remotes: [remote(stream)] })
    await flushPromises()

    const audio = wrapper.get<HTMLAudioElement>('audio').element
    expect(audio.srcObject).toBe(stream)
    expect(harness.roomCall.audioBlocked.value).toBe(true)

    play.mockResolvedValue(undefined)
    harness.roomCall.playAudio()
    await flushPromises()
    expect(harness.roomCall.audioBlocked.value).toBe(false)

    play.mockClear()
    document.dispatchEvent(new Event('visibilitychange'))
    await flushPromises()
    expect(play).toHaveBeenCalledOnce()
    wrapper.unmount()
    expect(audio.srcObject).toBeNull()
  })
})

describe('room call in the app root', () => {
  it('survives a change of section and ends on the sign-in screen', async () => {
    const harness = roomCallHarness()
    const { route } = stubNuxt()
    vi.stubGlobal('useNuxtApp', () => ({ $frontend: harness.frontend }))
    const app = mount(App, {
      global: {
        stubs: {
          NuxtLayout: { template: '<div><slot /></div>' },
          NuxtPage: { inject: { call: { from: roomCallKey } }, template: '<i />' },
          ExternalLinkMenu: true,
        },
      },
    })
    // Nothing is captured or connected before the first call.
    expect(harness.frontend.createCallRoomSession).not.toHaveBeenCalled()
    const roomCall = (app.getComponent('i').vm as unknown as { call: Harness['roomCall'] }).call
    roomCall.start({
      roomId: 'room-1', title: null, displayName: 'Bob', host: false, room: null, preferences: { microphone: true, camera: false },
    })
    harness.admitted(false)

    route.meta.layout = 'app'
    await nextTick()
    expect(roomCall.live.value).toBe(true)
    route.meta.layout = 'auth'
    await nextTick()
    expect(roomCall.live.value).toBe(false)
    expect(harness.sessionService.leave).toHaveBeenCalledOnce()
    app.unmount()
  })
})
