import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { computed, defineComponent, h, reactive, type PropType } from 'vue'

import type { IncomingShare } from '../app/application/messaging/incoming-share'
import ChatWorkspace from '../app/components/chat/ChatWorkspace.vue'
import ConversationSidebar from '../app/components/chat/ConversationSidebar.vue'
import type { CurrentAccount } from '../app/domain/accounts/account'
import type { Conversation } from '../app/domain/messaging/models'
import { useIncomingShare } from '../app/presentation/composables/useIncomingShare'
import { useScreenLoadingLabel } from '../app/presentation/composables/useScreenLoading'
import {
  conversationAudioPlayerKey,
  createConversationAudioPlayerController,
} from '../app/presentation/composables/useConversationAudioPlayer'
import { roomCallKey } from '../app/presentation/composables/useRoomCall'
import type { VoiceCallState } from '../app/domain/calls/voice-call'
import { roomCallHarness } from './room-call-harness'

const messengerHarness = vi.hoisted(() => ({ current: null as unknown }))

vi.mock('../app/composables/useMessenger', () => ({
  useMessenger: () => messengerHarness.current,
}))

const user: CurrentAccount = {
  userId: 'me',
  deviceId: 'device-1',
  username: 'me',
  displayName: 'Me',
  isAdmin: false,
  createdAt: '2026-12-01T10:00:00Z',
  updatedAt: '2026-12-01T10:00:00Z',
}

function direct(conversationId: string, peerName: string): Conversation {
  return {
    conversationId,
    conversationType: 'direct',
    title: null,
    createdBy: user.userId,
    createdAt: '2026-12-01T10:00:00Z',
    updatedAt: '2026-12-01T10:00:00Z',
    members: [
      { userId: user.userId, username: 'me', displayName: 'Me', role: 'owner', joinedAt: '2026-12-01T10:00:00Z', leftAt: null },
      { userId: `${conversationId}-peer`, username: peerName.toLowerCase(), displayName: peerName, role: 'member', joinedAt: '2026-12-01T10:00:00Z', leftAt: null },
    ],
  }
}

const alice = direct('conversation-a', 'Alice')
const bob = direct('conversation-b', 'Bob')

type RouteQuery = Record<string, string>
type NavigationTarget = string | { path: string, query: RouteQuery }

function createMessenger(conversations: readonly Conversation[]) {
  const state = reactive({
    phase: 'loading' as 'loading' | 'ready',
    conversations: [...conversations],
    directory: [],
    activeConversationId: null as string | null,
    readStates: [],
    creating: false,
    messages: [],
    mediaItems: [],
    message: null,
  })
  let finishLoad: () => void = () => undefined
  // Mirrors snapshot hydration: the list becomes interactive with a startup default
  // conversation active while the rest of the load keeps running in the background.
  const load = vi.fn((preferredConversationId: string | null) => new Promise<void>(done => {
    state.activeConversationId = conversations.some(item => item.conversationId === preferredConversationId)
      ? preferredConversationId
      : conversations[0]?.conversationId ?? null
    state.phase = 'ready'
    finishLoad = done
  }))
  const selectConversation = vi.fn(async (conversationId: string, _targetMessageId: string | null = null) => {
    state.activeConversationId = conversationId
  })
  const messenger = {
    state,
    load,
    selectConversation,
    activeConversation: computed(() => (
      state.conversations.find(item => item.conversationId === state.activeConversationId) ?? null
    )),
    activeOutgoingMessages: computed(() => []),
    activeViewportAnchor: computed(() => null),
    protection: { secure: computed(() => false), label: computed(() => '') },
    outbox: { state: reactive({ notice: null, status: 'ready', sending: false }) },
    poll: vi.fn(),
    dispose: vi.fn(),
    recordCallSummary: vi.fn(),
  }
  return { messenger, finishLoad: () => finishLoad() }
}

const renderedPanelConversations: Array<string | null> = []
const MessagePanelStub = defineComponent({
  name: 'MessagePanel',
  inheritAttrs: false,
  props: {
    conversation: { type: Object as PropType<Conversation | null>, default: null },
    sharedContent: { type: Object as PropType<IncomingShare | null>, default: null },
    startCall: { type: Function as PropType<(conversationId: string) => Promise<void>>, default: undefined },
    videoNoteRecorder: { type: Object, default: undefined },
    readEnabled: { type: Boolean, default: false },
  },
  emits: ['sharedContentTaken'],
  setup(props) {
    return () => {
      const conversationId = props.conversation?.conversationId ?? null
      renderedPanelConversations.push(conversationId)
      return h('section', { 'class': 'message-panel-stub', 'data-conversation': conversationId ?? '' })
    }
  },
})

function subscription() {
  return vi.fn(() => vi.fn())
}

const receiveShare = vi.fn<(shareId: string) => Promise<IncomingShare | null>>()

function mountWorkspace(initialQuery: RouteQuery = {}) {
  const harness = createMessenger([alice, bob])
  messengerHarness.current = harness.messenger
  renderedPanelConversations.length = 0
  const route = reactive({ path: '/chat', query: { ...initialQuery } as RouteQuery })
  const navigateTo = vi.fn(async (to: NavigationTarget, _options?: { replace?: boolean }) => {
    route.query = typeof to === 'string' ? {} : { ...to.query }
  })
  let pushCall: (state: Partial<VoiceCallState>) => void = () => undefined
  const calls = {
    subscribe: vi.fn((listener: (state: Partial<VoiceCallState>) => void) => {
      pushCall = listener
      return vi.fn()
    }),
    start: vi.fn(async () => undefined),
    accept: vi.fn(async () => undefined),
    ...Object.fromEntries([
      'dispose', 'apply', 'hangup', 'reject', 'toggleMute', 'toggleCamera', 'switchCamera', 'toggleScreenShare', 'attachVideoElements',
      'setScreenShareQuality', 'selectAudioOutput', 'requestAudioOutput', 'resumeAudio', 'reset',
    ].map(name => [name, vi.fn()])),
  }
  const roomCall = roomCallHarness()
  const $frontend = {
    createRealtimeSync: () => ({ start: vi.fn(), stop: vi.fn(), catchUpNow: vi.fn().mockResolvedValue(undefined) }),
    createVoiceCalls: () => calls,
    createScreenWakeLock: () => ({ hold: vi.fn() }),
    receiveIncomingShare: { execute: receiveShare },
    createTypingIndicators: () => ({ subscribe: subscription(), setLocal: vi.fn(), apply: vi.fn(), clear: vi.fn(), clearRemote: vi.fn() }),
    createPresenceIndicators: () => ({ subscribe: subscription(), apply: vi.fn(), clear: vi.fn() }),
    haptics: { perform: vi.fn() },
    clipboard: { writeText: vi.fn(), writeImage: vi.fn() },
    imageThumbnail: { create: vi.fn() },
    videoNoteRecorder: {},
  }
  vi.stubGlobal('useRoute', () => route)
  vi.stubGlobal('navigateTo', navigateTo)
  vi.stubGlobal('useNuxtApp', () => ({ $frontend }))
  const wrapper = mount(ChatWorkspace, {
    props: { user },
    global: {
      provide: {
        [conversationAudioPlayerKey]: createConversationAudioPlayerController(),
        [roomCallKey]: roomCall.roomCall,
      },
      stubs: {
        MessagePanel: MessagePanelStub,
        ConversationDetailsPanel: true,
        VoiceCallOverlay: true,
        VoiceCallMiniBar: true,
      },
    },
  })
  return { wrapper, route, navigateTo, calls, roomCall, pushCall: (state: Partial<VoiceCallState>) => pushCall(state), ...harness }
}

function conversationRow(wrapper: VueWrapper, name: string) {
  const row = wrapper.findAll('.conversation-row').find(item => item.text().includes(name))
  if (!row) throw new Error(`conversation row ${name} is not rendered`)
  return row
}

async function touchWithoutTap(wrapper: VueWrapper, name: string): Promise<void> {
  const row = conversationRow(wrapper, name)
  await row.trigger('pointerover', { pointerType: 'touch' })
  await row.trigger('pointerenter', { pointerType: 'touch' })
  await row.trigger('pointerdown', { pointerType: 'touch' })
  await row.trigger('touchstart')
  await row.trigger('mouseover')
  await row.trigger('mouseenter')
  await row.trigger('focus')
}

let mounted: VueWrapper | null = null

afterEach(() => {
  mounted?.unmount()
  mounted = null
  vi.unstubAllGlobals()
  messengerHarness.current = null
})

describe('conversation list before the first sync', () => {
  const props = {
    user,
    conversations: [],
    directory: [],
    activeConversationId: null,
    readStates: [],
    presenceIndicators: [],
    creating: false,
  }

  it('does not claim there are no chats while they are loading', async () => {
    const wrapper = mount(ConversationSidebar, { props: { ...props, loading: true } })
    mounted = wrapper

    expect(wrapper.find('.conversation-skeleton').exists()).toBe(true)
    expect(wrapper.text()).not.toContain('Пока нет диалогов')

    await wrapper.setProps({ loading: false })
    expect(wrapper.text()).toContain('Пока нет диалогов')
    expect(wrapper.find('.conversation-skeleton').exists()).toBe(false)
  })

  it('offers a retry instead of an empty inbox when the first load failed', async () => {
    const wrapper = mount(ConversationSidebar, { props: { ...props, failed: true } })
    mounted = wrapper

    expect(wrapper.text()).not.toContain('Пока нет диалогов')
    await wrapper.get('.empty-conversations button').trigger('click')
    expect(wrapper.emitted('retry')).toHaveLength(1)
  })
})

describe('conversation list touch selection', () => {
  it('emits only the tapped row even after another row received hover/touch input', async () => {
    const wrapper = mount(ConversationSidebar, {
      props: {
        user,
        conversations: [alice, bob],
        directory: [],
        activeConversationId: alice.conversationId,
        readStates: [],
        presenceIndicators: [],
        creating: false,
      },
    })
    mounted = wrapper

    await touchWithoutTap(wrapper, 'Alice')
    await conversationRow(wrapper, 'Bob').trigger('click')

    expect(wrapper.emitted('select')).toEqual([[bob.conversationId]])
  })

  it('opens the tapped conversation, not the highlighted startup default, while startup loading continues', async () => {
    const { wrapper, navigateTo, messenger, finishLoad } = mountWorkspace()
    mounted = wrapper
    await flushPromises()

    // Hydrated list: the startup default conversation is highlighted, nothing is open.
    expect(messenger.state.activeConversationId).toBe(alice.conversationId)
    expect(wrapper.get('.messenger-shell').classes()).toContain('messenger-shell--list')
    expect(conversationRow(wrapper, 'Alice').classes()).toContain('active')

    await touchWithoutTap(wrapper, 'Alice')
    expect(navigateTo).not.toHaveBeenCalled()
    renderedPanelConversations.length = 0

    await conversationRow(wrapper, 'Bob').trigger('click')
    await flushPromises()

    expect(navigateTo).toHaveBeenCalledOnce()
    expect(navigateTo).toHaveBeenCalledWith(
      { path: '/chat', query: { conversation: bob.conversationId } },
      { replace: false },
    )
    expect(messenger.load).toHaveBeenCalledOnce()
    expect(messenger.selectConversation).toHaveBeenCalledWith(bob.conversationId, null)
    expect(messenger.selectConversation).not.toHaveBeenCalledWith(alice.conversationId, expect.anything())
    expect(wrapper.get('.messenger-shell').classes()).toContain('messenger-shell--conversation')
    expect(wrapper.get('.message-panel-stub').attributes('data-conversation')).toBe(bob.conversationId)
    expect(renderedPanelConversations).not.toContain(alice.conversationId)
    expect(conversationRow(wrapper, 'Bob').classes()).toContain('active')
    expect(conversationRow(wrapper, 'Alice').classes()).not.toContain('active')

    finishLoad()
    await flushPromises()

    expect(messenger.state.activeConversationId).toBe(bob.conversationId)
    expect(wrapper.get('.message-panel-stub').attributes('data-conversation')).toBe(bob.conversationId)
    expect(renderedPanelConversations).not.toContain(alice.conversationId)
  })

  it('keeps a message-targeted startup intact and shows an opening state instead of the previous chat', async () => {
    const { wrapper, navigateTo, messenger, finishLoad } = mountWorkspace({
      conversation: alice.conversationId,
      message: 'message-1',
    })
    mounted = wrapper
    await flushPromises()
    expect(wrapper.get('.message-panel-stub').attributes('data-conversation')).toBe(alice.conversationId)
    renderedPanelConversations.length = 0

    await conversationRow(wrapper, 'Bob').trigger('click')
    await flushPromises()

    expect(navigateTo).toHaveBeenCalledWith(
      { path: '/chat', query: { conversation: bob.conversationId } },
      { replace: true },
    )
    expect(messenger.selectConversation).not.toHaveBeenCalled()
    expect(wrapper.find('.message-panel-stub').exists()).toBe(false)
    expect(wrapper.find('.conversation-placeholder').exists()).toBe(true)
    expect(useScreenLoadingLabel().value).toBe('Открываем чат…')

    finishLoad()
    await flushPromises()
    expect(useScreenLoadingLabel().value).toBeNull()

    expect(messenger.selectConversation).toHaveBeenCalledWith(bob.conversationId, null)
    expect(wrapper.get('.message-panel-stub').attributes('data-conversation')).toBe(bob.conversationId)
    expect(renderedPanelConversations).not.toContain(alice.conversationId)
  })

  it('leaves an unknown startup route to the post-load redirect decision', async () => {
    const { wrapper, route, navigateTo, messenger, finishLoad } = mountWorkspace()
    mounted = wrapper
    await flushPromises()

    route.query = { conversation: 'conversation-from-push' }
    await flushPromises()

    expect(navigateTo).not.toHaveBeenCalled()
    expect(messenger.selectConversation).not.toHaveBeenCalled()
    expect(wrapper.find('.message-panel-stub').exists()).toBe(false)

    finishLoad()
    await flushPromises()

    expect(navigateTo).toHaveBeenCalledWith('/chat', { replace: true })
    expect(messenger.selectConversation).not.toHaveBeenCalled()
  })

  it('keeps touch rows free of hover and remembered-selection highlights', () => {
    const css = readFileSync(resolve(process.cwd(), 'app/assets/main.css'), 'utf8')
    const mobileBlock = css.slice(css.indexOf('@media (max-width: 840px)'))

    expect(css).toMatch(/\.conversation-row \{[^}]*touch-action: manipulation;[^}]*-webkit-tap-highlight-color: transparent;/)
    expect(css).toContain('@media (hover: hover) and (pointer: fine) { .conversation-row:hover')
    expect(css).not.toMatch(/(?:^|\n)\.conversation-row:hover/)
    expect(mobileBlock).toMatch(/\.conversation-row\.active \{[^}]*background: transparent;[^}]*box-shadow: none;/)
  })
})

describe('incoming share', () => {
  const share: IncomingShare = { text: 'https://example.org', truncated: false, files: [] }

  it('goes only to the chat chosen after it arrived, once', async () => {
    const { wrapper, finishLoad } = mountWorkspace()
    mounted = wrapper
    finishLoad()
    await flushPromises()
    const panel = () => wrapper.findComponent(MessagePanelStub)

    receiveShare.mockResolvedValueOnce(share)
    await useIncomingShare().receive('share-1')
    await flushPromises()
    expect(wrapper.get('.incoming-share').text()).toContain('https://example.org')
    // Alice is open as the startup default; nobody chose her for the share.
    expect(panel().props('sharedContent')).toBeNull()

    await conversationRow(wrapper, 'Bob').trigger('click')
    await flushPromises()
    expect(panel().props('conversation')).toMatchObject({ conversationId: 'conversation-b' })
    expect(panel().props('sharedContent')).toEqual(share)

    panel().vm.$emit('sharedContentTaken')
    await flushPromises()
    expect(panel().props('sharedContent')).toBeNull()
    expect(wrapper.find('.incoming-share').exists()).toBe(false)
  })

  it('can be cancelled and explains a share that never arrived', async () => {
    const { wrapper, finishLoad } = mountWorkspace()
    mounted = wrapper
    finishLoad()
    receiveShare.mockResolvedValueOnce(null)
    await useIncomingShare().receive('gone')
    await flushPromises()
    expect(wrapper.get('.incoming-share[role="alert"]').text()).toContain('ещё раз')

    await wrapper.get('.incoming-share button').trigger('click')
    expect(wrapper.find('.incoming-share').exists()).toBe(false)
  })
})

describe('personal calls during a room call', () => {
  async function openChat() {
    const workspace = mountWorkspace({ conversation: 'conversation-a' })
    mounted = workspace.wrapper
    workspace.finishLoad()
    await flushPromises()
    return { ...workspace, panel: () => workspace.wrapper.getComponent(MessagePanelStub) }
  }

  it('does not start a second call and says why', async () => {
    const { panel, calls, roomCall, wrapper } = await openChat()
    roomCall.join()
    await panel().props('startCall')?.('conversation-a')
    await flushPromises()
    expect(calls.start).not.toHaveBeenCalled()
    expect(wrapper.get('.workspace-message').text()).toContain('Вы уже в созвоне')

    roomCall.roomCall.close()
    await panel().props('startCall')?.('conversation-a')
    expect(calls.start).toHaveBeenCalledWith('conversation-a', 'conversation-a-peer')
  })

  it('leaves the room only when a personal call is answered, and warns about it', async () => {
    const { wrapper, calls, roomCall, pushCall } = await openChat()
    roomCall.join()
    pushCall({ phase: 'incoming', callId: 'call-1', conversationId: 'conversation-a', notice: null })
    await flushPromises()
    const overlay = wrapper.getComponent({ name: 'VoiceCallOverlay' })
    expect((overlay.props('state') as VoiceCallState).notice).toContain('Ответ завершит текущий созвон')
    expect(roomCall.roomCall.live.value).toBe(true)

    calls.accept.mockImplementationOnce(async () => {
      // The microphone is already free for the personal call.
      expect(roomCall.roomCall.live.value).toBe(false)
    })
    await (overlay.props('accept') as () => Promise<void>)()
    expect(calls.accept).toHaveBeenCalledOnce()
    expect(roomCall.sessionService.leave).toHaveBeenCalledOnce()
  })

  it('keeps the microphone for the call and does not read messages hidden under it', async () => {
    const { panel, roomCall } = await openChat()
    expect(panel().props('videoNoteRecorder')).toBeDefined()
    roomCall.join()
    await flushPromises()
    expect(panel().props('videoNoteRecorder')).toBeUndefined()
    expect(panel().props('readEnabled')).toBe(true)
    roomCall.roomCall.expand()
    await flushPromises()
    expect(panel().props('readEnabled')).toBe(false)
  })
})
