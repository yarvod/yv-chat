import type { RetentionDrainCursor } from '../../application/ports/retention-drain-cursor'

const STORAGE_PREFIX = 'yv-chat-retention-drain-v1:'
const MAX_CONVERSATIONS_PER_SCOPE = 1_000

type CursorMap = Record<string, number>

function parse(raw: string | null): CursorMap {
  if (!raw) return {}
  try {
    const value: unknown = JSON.parse(raw)
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
    const result: CursorMap = {}
    for (const [conversationId, sequence] of Object.entries(value)) {
      if (
        conversationId.length > 0
        && conversationId.length <= 64
        && Number.isSafeInteger(sequence)
        && (sequence as number) > 0
      ) result[conversationId] = sequence as number
    }
    return result
  } catch {
    return {}
  }
}

/**
 * Stores only UUIDs and sequence numbers. Losing the value is safe: the next
 * drain simply starts from the beginning of server retention again.
 */
export class LocalRetentionDrainCursor implements RetentionDrainCursor {
  constructor(private readonly storage: Pick<Storage, 'getItem' | 'setItem'> | null = (
    typeof localStorage === 'undefined' ? null : localStorage
  )) {}

  load(storageScope: string, conversationId: string): number {
    try {
      return parse(this.storage?.getItem(STORAGE_PREFIX + storageScope) ?? null)[conversationId] ?? 0
    } catch {
      return 0
    }
  }

  save(storageScope: string, conversationId: string, processedThrough: number): void {
    if (!Number.isSafeInteger(processedThrough) || processedThrough <= 0) return
    try {
      const key = STORAGE_PREFIX + storageScope
      const current = parse(this.storage?.getItem(key) ?? null)
      if ((current[conversationId] ?? 0) >= processedThrough) return
      // Re-append the updated conversation so the bound evicts the oldest entries.
      const entries = Object.entries(current).filter(([id]) => id !== conversationId)
      entries.push([conversationId, processedThrough])
      const bounded = Object.fromEntries(entries.slice(-MAX_CONVERSATIONS_PER_SCOPE))
      this.storage?.setItem(key, JSON.stringify(bounded))
    } catch {
      // Quota or privacy-mode failures only make the next drain less incremental.
    }
  }
}
