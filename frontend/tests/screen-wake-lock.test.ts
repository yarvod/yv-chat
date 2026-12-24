import { afterEach, describe, expect, it, vi } from 'vitest'

import { BrowserScreenWakeLock } from '../app/infrastructure/browser/screen-wake-lock'

async function settle(): Promise<void> {
  for (let turn = 0; turn < 5; turn += 1) await Promise.resolve()
}

function stubWakeLock(request: unknown): void {
  vi.stubGlobal('navigator', { wakeLock: request === null ? undefined : { request } })
}

describe('screen wake lock', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('takes the lock again when the page returns and releases it after the call', async () => {
    const locks: { released: boolean, release: () => Promise<void> }[] = []
    const request = vi.fn(async () => {
      const lock = { released: false, release: vi.fn(async () => { lock.released = true }) }
      locks.push(lock)
      return lock
    })
    stubWakeLock(request)
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    const wakeLock = new BrowserScreenWakeLock()

    wakeLock.hold(true)
    wakeLock.hold(true)
    await settle()
    expect(request).toHaveBeenCalledOnce()

    // The browser drops it with the page.
    locks[0]!.released = true
    visibility.mockReturnValue('hidden')
    document.dispatchEvent(new Event('visibilitychange'))
    await settle()
    expect(request).toHaveBeenCalledOnce()
    visibility.mockReturnValue('visible')
    document.dispatchEvent(new Event('visibilitychange'))
    await settle()
    expect(request).toHaveBeenCalledTimes(2)

    wakeLock.hold(false)
    await settle()
    expect(locks[1]!.released).toBe(true)
    document.dispatchEvent(new Event('visibilitychange'))
    await settle()
    expect(request).toHaveBeenCalledTimes(2)
  })

  it('does not keep a lock granted after the call ended, nor fail without support', async () => {
    let grant: ((lock: unknown) => void) | undefined
    stubWakeLock(vi.fn(() => new Promise(resolve => { grant = resolve })))
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    const wakeLock = new BrowserScreenWakeLock()
    wakeLock.hold(true)
    wakeLock.hold(false)
    const release = vi.fn(async () => undefined)
    grant?.({ released: false, release })
    await settle()
    expect(release).toHaveBeenCalledOnce()

    stubWakeLock(null)
    const unsupported = new BrowserScreenWakeLock()
    expect(() => unsupported.hold(true)).not.toThrow()
    await settle()
    unsupported.hold(false)
  })
})
