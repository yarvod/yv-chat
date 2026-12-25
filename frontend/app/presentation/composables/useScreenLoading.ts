import { onScopeDispose, readonly, shallowRef, toValue, watch, type MaybeRefOrGetter } from 'vue'

const label = shallowRef<string | null>(null)
let owner: symbol | null = null

/**
 * Says what the open screen is loading in the status pill at the top, the one that also reports
 * reconnects, so loading never covers the content. `null` means there is nothing to wait for.
 */
export function useScreenLoading(source: MaybeRefOrGetter<string | null>): void {
  const id = Symbol('screen-loading')
  watch(() => toValue(source), (next) => {
    owner = id
    label.value = next
  }, { immediate: true })
  onScopeDispose(() => {
    // The next screen may have mounted already and own the pill.
    if (owner !== id) return
    owner = null
    label.value = null
  })
}

export function useScreenLoadingLabel() {
  return readonly(label)
}
