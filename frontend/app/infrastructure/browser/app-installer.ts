import type { AppInstaller, AppInstallState } from '../../application/ports/app-install'
import type { Clock } from '../../application/ports/clock'

const SNOOZE_KEY = 'yv-install-prompt-snoozed-until-v1'
const SNOOZE_MS = 30 * 24 * 60 * 60_000

/** Chromium only, so absent from the DOM typings. */
interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<unknown>
}

function isInstallPrompt(event: Event): event is BeforeInstallPromptEvent {
  return typeof (event as Partial<BeforeInstallPromptEvent>).prompt === 'function'
}

function runsAsApp(): boolean {
  return ['standalone', 'fullscreen', 'minimal-ui', 'window-controls-overlay']
    .some(mode => window.matchMedia(`(display-mode: ${mode})`).matches)
    || (navigator as Navigator & { standalone?: boolean }).standalone === true
}

/** iPadOS presents itself as a Mac, but Macs have no touch screen. */
function runsOnIos(): boolean {
  return /iPhone|iPad|iPod/u.test(navigator.userAgent)
    || (/Macintosh/u.test(navigator.userAgent) && navigator.maxTouchPoints > 1)
}

/** Create it at startup: the browser announces installability once, soon after load. */
export class BrowserAppInstaller implements AppInstaller {
  private installed: boolean
  private prompt: BeforeInstallPromptEvent | null = null
  private readonly listeners = new Set<(state: AppInstallState) => void>()

  constructor(
    native: boolean,
    private readonly clock: Clock,
    private readonly storage: Storage = localStorage,
  ) {
    this.installed = native || runsAsApp()
    if (this.installed) return
    window.addEventListener('beforeinstallprompt', event => {
      if (!isInstallPrompt(event)) return
      // Our own suggestion replaces the browser's banner on Android.
      event.preventDefault()
      this.prompt = event
      this.notify()
    })
    window.addEventListener('appinstalled', () => {
      this.installed = true
      this.prompt = null
      this.notify()
    })
  }

  state(): AppInstallState {
    if (this.installed) return 'installed'
    if (this.prompt !== null) return 'available'
    return runsOnIos() ? 'ios' : 'unavailable'
  }

  subscribe(listener: (state: AppInstallState) => void): () => void {
    this.listeners.add(listener)
    listener(this.state())
    return () => this.listeners.delete(listener)
  }

  async install(): Promise<void> {
    const prompt = this.prompt
    if (prompt === null) return
    // One event opens one dialog; after a refusal the browser sends a new one.
    this.prompt = null
    try {
      await prompt.prompt()
    } finally {
      this.notify()
    }
  }

  suggestionSnoozed(): boolean {
    return Number(this.storage.getItem(SNOOZE_KEY)) > this.clock.nowMilliseconds()
  }

  snoozeSuggestion(): void {
    this.storage.setItem(SNOOZE_KEY, String(this.clock.nowMilliseconds() + SNOOZE_MS))
    this.notify()
  }

  private notify(): void {
    const state = this.state()
    for (const listener of this.listeners) listener(state)
  }
}
