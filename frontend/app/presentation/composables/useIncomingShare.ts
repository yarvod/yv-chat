import { readonly, shallowRef, type Ref } from 'vue'

import type { IncomingShare } from '../../application/messaging/incoming-share'

type IncomingShareState =
  | { phase: 'none' }
  | { phase: 'unavailable' }
  | { phase: 'ready', share: IncomingShare }

/**
 * A share waiting for its chat. It lives only in this tab's memory, so that signing in
 * first does not lose it and nothing readable is stored on the device.
 */
const state = shallowRef<IncomingShareState>({ phase: 'none' })

export function useIncomingShare(): {
  state: Readonly<Ref<IncomingShareState>>
  receive(shareId: string): Promise<void>
  clear(): void
} {
  const { $frontend } = useNuxtApp()
  return {
    state: readonly(state) as Readonly<Ref<IncomingShareState>>,
    async receive(shareId) {
      const share = await $frontend.receiveIncomingShare.execute(shareId)
      state.value = share === null ? { phase: 'unavailable' } : { phase: 'ready', share }
    },
    clear() {
      state.value = { phase: 'none' }
    },
  }
}
