// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { AppInstallState } from '../app/application/ports/app-install'
import { BrowserAppInstaller } from '../app/infrastructure/browser/app-installer'

const DAY_MS = 24 * 60 * 60_000
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) Version/18.5 Mobile/15E148 Safari/604.1'
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Version/18.5 Safari/605.1.15'
const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/144.0.0.0 Safari/537.36 Edg/144.0.0.0'

let now = 0
const clock = { nowMilliseconds: () => now }

function browser(options: { userAgent?: string, touchPoints?: number, displayMode?: string } = {}): void {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(options.userAgent ?? WINDOWS)
  vi.spyOn(navigator, 'maxTouchPoints', 'get').mockReturnValue(options.touchPoints ?? 0)
  vi.spyOn(window, 'matchMedia').mockImplementation(query => ({
    matches: query === `(display-mode: ${options.displayMode ?? 'browser'})`,
  }) as MediaQueryList)
}

function announce(prompt: () => Promise<unknown> = async () => ({ outcome: 'accepted' })): Event {
  const event = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), { prompt })
  window.dispatchEvent(event)
  return event
}

describe('BrowserAppInstaller', () => {
  beforeEach(() => {
    now = 1_000_000
    localStorage.clear()
  })
  afterEach(() => vi.restoreAllMocks())

  it('offers the installation only after the browser announces it', async () => {
    browser()
    const prompt = vi.fn(async () => ({ outcome: 'accepted' }))
    const installer = new BrowserAppInstaller(false, clock)
    const states: AppInstallState[] = []
    installer.subscribe(state => states.push(state))

    const event = announce(prompt)
    expect(event.defaultPrevented).toBe(true)
    await installer.install()
    window.dispatchEvent(new Event('appinstalled'))

    expect(prompt).toHaveBeenCalledOnce()
    expect(states).toEqual(['unavailable', 'available', 'unavailable', 'installed'])
  })

  it('uses one browser event for one dialog and accepts the next one', async () => {
    browser()
    const prompt = vi.fn(async () => ({ outcome: 'dismissed' }))
    const installer = new BrowserAppInstaller(false, clock)
    announce(prompt)
    await installer.install()
    await installer.install()
    expect(prompt).toHaveBeenCalledOnce()

    announce(prompt)
    expect(installer.state()).toBe('available')
  })

  it.each([
    ['iPhone', { userAgent: IPHONE, touchPoints: 5 }, 'ios'],
    ['iPad that looks like a Mac', { userAgent: MAC, touchPoints: 5 }, 'ios'],
    ['a real Mac', { userAgent: MAC }, 'unavailable'],
    ['an installed Windows window', { displayMode: 'standalone' }, 'installed'],
  ] as const)('recognises %s', (_name, options, expected) => {
    browser(options)
    expect(new BrowserAppInstaller(false, clock).state()).toBe(expected)
  })

  it('never suggests a PWA inside the native application', () => {
    browser()
    const installer = new BrowserAppInstaller(true, clock)
    announce()
    expect(installer.state()).toBe('installed')
  })

  it('stays quiet for 30 days after a refusal', () => {
    browser()
    const installer = new BrowserAppInstaller(false, clock)
    expect(installer.suggestionSnoozed()).toBe(false)
    installer.snoozeSuggestion()
    now += 29 * DAY_MS
    expect(installer.suggestionSnoozed()).toBe(true)
    now += 2 * DAY_MS
    expect(installer.suggestionSnoozed()).toBe(false)
  })
})
