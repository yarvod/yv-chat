/**
 * Per-conversation async mutex for MLS application-message processing.
 *
 * The OpenMLS sender ratchet keeps only a bounded window of skipped keys, so
 * concurrent loaders (poll, latest page, older page, epoch drain) must not
 * interleave their decrypt passes for the same conversation. One instance is
 * shared by every `ConversationHistory` of the authenticated runtime.
 */
export class ConversationDecryptLock {
  private readonly tails = new Map<string, Promise<void>>()

  async run<T>(conversationId: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(conversationId) ?? Promise.resolve()
    let release: () => void = () => undefined
    const current = new Promise<void>((resolve) => { release = resolve })
    const tail = previous.then(() => current)
    this.tails.set(conversationId, tail)
    await previous
    try {
      return await operation()
    } finally {
      release()
      if (this.tails.get(conversationId) === tail) this.tails.delete(conversationId)
    }
  }
}
