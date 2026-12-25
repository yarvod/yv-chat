import { onScopeDispose, toValue, watch, type MaybeRefOrGetter } from 'vue'

export const DARK_SURFACE_ATTRIBUTE = 'data-dark-surface'

const holders = new Set<symbol>()

/**
 * Calls and the media viewer are dark in both themes and reach under the status bar. While one is
 * open the system bars need light icons, or the clock is black on black in the light theme.
 */
export function useDarkSystemBars(active: MaybeRefOrGetter<boolean> = true): void {
  const holder = Symbol('dark-surface')
  const hold = (on: boolean): void => {
    if (on) holders.add(holder)
    else holders.delete(holder)
    if (typeof document === 'undefined') return
    document.documentElement.toggleAttribute(DARK_SURFACE_ATTRIBUTE, holders.size > 0)
  }
  watch(() => toValue(active), hold, { immediate: true })
  onScopeDispose(() => hold(false))
}
