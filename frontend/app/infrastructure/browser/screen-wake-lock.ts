import type { ScreenWakeLock } from '../../application/ports/screen-wake-lock'

/** The browser releases the lock whenever the page is hidden, so it is requested again on return. */
export class BrowserScreenWakeLock implements ScreenWakeLock {
  private wanted = false
  private requesting = false
  private lock: WakeLockSentinel | null = null

  private readonly visibilityChanged = (): void => { void this.sync() }

  hold(active: boolean): void {
    if (active === this.wanted) return
    this.wanted = active
    if (active) document.addEventListener('visibilitychange', this.visibilityChanged)
    else document.removeEventListener('visibilitychange', this.visibilityChanged)
    void this.sync()
  }

  private async sync(): Promise<void> {
    if (!this.wanted) {
      const lock = this.lock
      this.lock = null
      await lock?.release().catch(() => undefined)
      return
    }
    // Absent in some browsers and WebViews despite the DOM typings.
    const wakeLock = navigator.wakeLock as WakeLock | undefined
    if (
      wakeLock === undefined
      || this.requesting
      || document.visibilityState !== 'visible'
      || (this.lock !== null && !this.lock.released)
    ) return
    this.requesting = true
    try {
      this.lock = await wakeLock.request('screen')
    } catch {
      // Low battery or policy: the call goes on, only the screen may turn off.
    } finally {
      this.requesting = false
    }
    if (!this.wanted) await this.sync()
  }
}
