/**
 * Non-secret per device-scope progress of the pre-Commit retention drain: every
 * retained message with `sequence <= processedThrough` was already handled by
 * this device's MLS state (decrypted, deleted or proven permanently
 * unavailable), so the next drain starts after it.
 */
export interface RetentionDrainCursor {
  load(storageScope: string, conversationId: string): number
  save(storageScope: string, conversationId: string, processedThrough: number): void
}
