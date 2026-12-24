import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import ConversationSidebar from '../app/components/chat/ConversationSidebar.vue'
import NewConversationForm from '../app/components/chat/NewConversationForm.vue'
import PeoplePicker from '../app/components/chat/PeoplePicker.vue'
import type { Conversation, DirectoryUser } from '../app/domain/messaging/models'

const me: DirectoryUser = { userId: 'me', username: 'me', displayName: 'Me' }
const people: DirectoryUser[] = [
  { userId: 'vera', username: 'vera_k', displayName: 'Вера' },
  { userId: 'anna', username: 'anna', displayName: 'Анна' },
  { userId: 'boris', username: 'boris', displayName: 'Борис' },
]

function mountForm() {
  return mount(NewConversationForm, { props: { users: [me, ...people], actorUserId: 'me', busy: false } })
}

function names(wrapper: ReturnType<typeof mount>): string[] {
  return wrapper.findAll('.people-option strong').map(item => item.text())
}

function chipNames(wrapper: ReturnType<typeof mount>): string[] {
  return wrapper.findAll('.people-chip__name').map(item => item.text())
}

describe('new chat form', () => {
  it('picks one person for a direct chat and lists everyone but the actor', async () => {
    const wrapper = mountForm()
    expect(wrapper.find('select').exists()).toBe(false)
    expect(names(wrapper)).toEqual(['Анна', 'Борис', 'Вера'])
    expect(wrapper.get('[type="submit"]').attributes('disabled')).toBeDefined()

    await wrapper.get('input[value="anna"]').setValue(true)
    await wrapper.get('input[value="vera"]').setValue(true)
    expect(wrapper.findAll('.people-option--selected strong').map(item => item.text())).toEqual(['Вера'])

    await wrapper.trigger('submit')
    expect(wrapper.emitted('direct')).toEqual([['vera']])
  })

  it('collects several people for a group as removable chips', async () => {
    const wrapper = mountForm()
    await wrapper.findAll('.segmented button')[1]!.trigger('click')
    await wrapper.get('input[value="vera"]').setValue(true)
    await wrapper.get('input[value="anna"]').setValue(true)
    await wrapper.get('input[value="boris"]').setValue(true)
    expect(chipNames(wrapper)).toEqual(['Вера', 'Анна', 'Борис'])

    await wrapper.get('[aria-label="Убрать: Анна"]').trigger('click')
    expect(chipNames(wrapper)).toEqual(['Вера', 'Борис'])

    // A group needs a name; people alone are not enough, and the button says so.
    expect(wrapper.get('[type="submit"]').text()).toBe('Введите название группы')
    await wrapper.trigger('submit')
    expect(wrapper.emitted('group')).toBeUndefined()
    await wrapper.get('[aria-label="Название группы"]').setValue('  Поход  ')
    expect(wrapper.get('[type="submit"]').text()).toBe('Создать группу · 3')
    await wrapper.trigger('submit')
    expect(wrapper.emitted('group')).toEqual([['Поход', ['vera', 'boris']]])
  })

  it('opens an existing direct chat instead of failing to create it again', async () => {
    const existing: Conversation = {
      conversationId: 'chat-anna',
      conversationType: 'direct',
      title: null,
      createdBy: 'me',
      createdAt: '2026-12-01T12:00:00Z',
      updatedAt: '2026-12-01T12:00:00Z',
      members: [me, people[1]!].map(user => ({
        ...user, role: 'member' as const, joinedAt: '2026-12-01T12:00:00Z', leftAt: null,
      })),
    }
    const wrapper = mount(ConversationSidebar, {
      props: {
        user: { ...me, deviceId: 'device', isAdmin: false, createdAt: '', updatedAt: '' },
        conversations: [existing],
        directory: [me, ...people],
        activeConversationId: null,
        readStates: [],
        presenceIndicators: [],
        creating: false,
      },
    })
    for (const userId of ['anna', 'vera']) {
      await wrapper.get('[aria-label="Новый диалог"]').trigger('click')
      await wrapper.get(`input[value="${userId}"]`).setValue(true)
      await wrapper.get('form').trigger('submit')
      expect(wrapper.find('form').exists()).toBe(false)
    }
    expect(wrapper.emitted('select')).toEqual([['chat-anna']])
    expect(wrapper.emitted('direct')).toEqual([['vera']])
  })

  it('closes from the same button that opened it', async () => {
    const wrapper = mount(ConversationSidebar, {
      props: {
        user: { ...me, deviceId: 'device', isAdmin: false, createdAt: '', updatedAt: '' },
        conversations: [], directory: people, activeConversationId: null,
        readStates: [], presenceIndicators: [], creating: false,
      },
    })
    await wrapper.get('[aria-label="Новый диалог"]').trigger('click')
    await wrapper.get('[aria-label="Закрыть создание чата"]').trigger('click')
    expect(wrapper.find('form').exists()).toBe(false)
    expect(wrapper.emitted('refreshDirectory')).toHaveLength(1)
  })
})

describe('people picker', () => {
  function mountPicker(props: { multiple?: boolean, limit?: number } = {}) {
    const wrapper = mount(PeoplePicker, {
      props: {
        users: people,
        label: 'Участники',
        multiple: true,
        ...props,
        modelValue: [] as string[],
        'onUpdate:modelValue': (value: string[]) => wrapper.setProps({ modelValue: value }),
      },
    })
    return wrapper
  }

  it('searches by name and username', async () => {
    const wrapper = mountPicker()
    const search = wrapper.get('input[type="search"]')
    await search.setValue('бор')
    expect(names(wrapper)).toEqual(['Борис'])
    await search.setValue('@VERA')
    expect(names(wrapper)).toEqual(['Вера'])
    await search.setValue('нет такого')
    expect(wrapper.get('.people-picker__empty').text()).toContain('Никого не нашли')
  })

  it('works from the search field: Enter picks the first match, Backspace drops the last', async () => {
    const wrapper = mountPicker()
    const search = wrapper.get<HTMLInputElement>('input[type="search"]')
    await search.trigger('keydown', { key: 'Enter' })
    expect(wrapper.props('modelValue')).toEqual([])

    await search.setValue('ве')
    await search.trigger('keydown', { key: 'Enter' })
    expect(wrapper.props('modelValue')).toEqual(['vera'])
    expect(search.element.value).toBe('')

    await search.setValue('а')
    await search.trigger('keydown', { key: 'Backspace' })
    expect(wrapper.props('modelValue')).toEqual(['vera'])
    await search.setValue('')
    await search.trigger('keydown', { key: 'Backspace' })
    expect(wrapper.props('modelValue')).toEqual([])
  })

  it('stops at the limit but still lets people be removed', async () => {
    const wrapper = mountPicker({ limit: 1 })
    await wrapper.get('input[value="anna"]').setValue(true)
    expect(wrapper.get('input[value="vera"]').attributes('disabled')).toBeDefined()
    expect(wrapper.get('input[value="anna"]').attributes('disabled')).toBeUndefined()
    await wrapper.get('input[value="anna"]').setValue(false)
    expect(wrapper.props('modelValue')).toEqual([])
  })
})
