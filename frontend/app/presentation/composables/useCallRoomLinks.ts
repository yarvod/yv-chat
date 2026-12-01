import { reactive } from 'vue'

/**
 * Room link secrets exist only in this tab's memory: the server returns them once
 * (create/rotate) and stores only digests. A reload requires rotating the link.
 */
const links = reactive(new Map<string, string>())

export function useCallRoomLinks(): {
  get(roomId: string): string | undefined
  set(roomId: string, link: string): void
  forget(roomId: string): void
} {
  return {
    get: roomId => links.get(roomId),
    set: (roomId, link) => { links.set(roomId, link) },
    forget: roomId => { links.delete(roomId) },
  }
}
