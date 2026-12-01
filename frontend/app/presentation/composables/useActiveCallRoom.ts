/**
 * Remembers the room this tab last joined so the rooms list can offer
 * "return to call" after a reload. The room id is routing data, not a secret.
 */
const KEY = 'yv-active-call-room'

function storage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.sessionStorage
  } catch {
    return null
  }
}

export function rememberActiveCallRoom(roomId: string): void {
  storage()?.setItem(KEY, roomId)
}

export function forgetActiveCallRoom(): void {
  storage()?.removeItem(KEY)
}

export function activeCallRoom(): string | null {
  return storage()?.getItem(KEY) ?? null
}
