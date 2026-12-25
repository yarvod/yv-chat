import { effectScope, nextTick, ref } from 'vue'
import { describe, expect, it } from 'vitest'

import { DARK_SURFACE_ATTRIBUTE, useDarkSystemBars } from '../app/presentation/composables/useDarkSystemBars'

const isDark = (): boolean => document.documentElement.hasAttribute(DARK_SURFACE_ATTRIBUTE)

describe('useDarkSystemBars', () => {
  it('follows the overlay and clears after it', async () => {
    const open = ref(false)
    const scope = effectScope()
    scope.run(() => useDarkSystemBars(open))
    expect(isDark()).toBe(false)

    open.value = true
    await nextTick()
    expect(isDark()).toBe(true)

    scope.stop()
    expect(isDark()).toBe(false)
  })

  it('stays dark until the last overlay is closed', () => {
    const call = effectScope()
    const viewer = effectScope()
    call.run(() => useDarkSystemBars())
    viewer.run(() => useDarkSystemBars())

    viewer.stop()
    expect(isDark()).toBe(true)
    call.stop()
    expect(isDark()).toBe(false)
  })
})
