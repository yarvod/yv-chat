import { describe, expect, it } from 'vitest'

import { opensKeyboard } from '../app/infrastructure/browser/keyboard-target'

function input(type: string): HTMLInputElement {
  const element = document.createElement('input')
  element.type = type
  return element
}

describe('opensKeyboard', () => {
  it.each(['text', 'search', 'password', 'email'])('expects a keyboard for %s', (type) => {
    expect(opensKeyboard(input(type))).toBe(true)
  })

  it.each(['date', 'datetime-local', 'time', 'checkbox', 'file'])('keeps the tab bar for %s', (type) => {
    expect(opensKeyboard(input(type))).toBe(false)
  })

  it('covers the composer and ignores everything else', () => {
    expect(opensKeyboard(document.createElement('textarea'))).toBe(true)
    expect(opensKeyboard(document.createElement('button'))).toBe(false)
    expect(opensKeyboard(null)).toBe(false)
  })
})
