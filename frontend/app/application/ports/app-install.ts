/**
 * - `installed`: running as an app already (or just installed from this tab);
 * - `available`: the browser can show its install dialog on request;
 * - `ios`: only the person can do it, through the system Share menu;
 * - `unavailable`: this browser offers nothing (or the app is installed elsewhere).
 */
export type AppInstallState = 'installed' | 'available' | 'ios' | 'unavailable'

export interface AppInstaller {
  state(): AppInstallState
  subscribe(listener: (state: AppInstallState) => void): () => void
  /** Show the browser's install dialog; must be called from a click. */
  install(): Promise<void>
  suggestionSnoozed(): boolean
  /** Do not suggest again for a while; settings keep the button. */
  snoozeSuggestion(): void
}
