import { Capacitor } from '@capacitor/core'

import { applySystemBarColor } from '../infrastructure/browser/theme-preferences'
import { CapacitorSystemUi } from '../infrastructure/capacitor/capacitor-system-ui'
import { DARK_SURFACE_ATTRIBUTE } from '../presentation/composables/useDarkSystemBars'

export default defineNuxtPlugin(nuxtApp => {
  const native = Capacitor.isNativePlatform()
  const platform = Capacitor.getPlatform()
  const root = document.documentElement
  const nativeSystemUi = native ? new CapacitorSystemUi() : null
  if (native) root.classList.add('app-native', `app-native--${platform}`)
  const apply = () => {
    const theme = root.dataset.theme === 'light' && !root.hasAttribute(DARK_SURFACE_ATTRIBUTE) ? 'light' : 'dark'
    applySystemBarColor(document, theme)
    if (nativeSystemUi) void nativeSystemUi.applyTheme(theme).catch(() => undefined)
  }
  const observer = new MutationObserver(apply)
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme', DARK_SURFACE_ATTRIBUTE],
  })
  observer.observe(document.head, {
    attributes: true,
    attributeFilter: ['content'],
    childList: true,
    subtree: true,
  })
  requestAnimationFrame(apply)
  if (nativeSystemUi) {
    // Two frames after the first route is rendered it is on screen, not only in the DOM.
    nuxtApp.hook('app:suspense:resolve', () => {
      requestAnimationFrame(() => requestAnimationFrame(() => {
        void nativeSystemUi.markReady().catch(() => undefined)
      }))
    })
  }
  let removeKeyboardListeners: (() => void) | null = null
  if (nativeSystemUi) {
    void nativeSystemUi.subscribeKeyboard(document.documentElement).then(remove => {
      removeKeyboardListeners = remove
    }).catch(() => undefined)
  }
  nuxtApp.vueApp.onUnmount(() => {
    observer.disconnect()
    removeKeyboardListeners?.()
    if (native) root.classList.remove('app-native', `app-native--${platform}`)
  })
})
