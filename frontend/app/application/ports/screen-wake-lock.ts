/** Keeps the screen on while held: an auto-locked phone suspends the page and its microphone. */
export interface ScreenWakeLock {
  /** Set whether the screen should stay on. Best effort; never throws. */
  hold(active: boolean): void
}
