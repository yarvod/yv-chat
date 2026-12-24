import { computed, onBeforeUnmount, ref, type ComputedRef, type Ref } from 'vue'

import type { AppInstallState } from '../../application/ports/app-install'

export function useAppInstall(): {
  state: Ref<AppInstallState>
  /** Worth interrupting the person for: possible here and not declined recently. */
  suggested: ComputedRef<boolean>
  install(): Promise<void>
  snooze(): void
} {
  const { appInstaller } = useNuxtApp().$frontend
  const state = ref(appInstaller.state())
  const snoozed = ref(appInstaller.suggestionSnoozed())
  const unsubscribe = appInstaller.subscribe(next => {
    state.value = next
    snoozed.value = appInstaller.suggestionSnoozed()
  })
  onBeforeUnmount(unsubscribe)
  return {
    state,
    suggested: computed(() => (
      !snoozed.value && (state.value === 'available' || state.value === 'ios')
    )),
    async install() {
      await appInstaller.install()
      // Declined in the browser's own dialog: do not ask again right away.
      if (appInstaller.state() !== 'installed') appInstaller.snoozeSuggestion()
    },
    snooze: () => appInstaller.snoozeSuggestion(),
  }
}
