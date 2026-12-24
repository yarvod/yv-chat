import type { ShareSheet } from '../../application/ports/share-sheet'

export class BrowserShareSheet implements ShareSheet {
  available(): boolean {
    return typeof navigator.share === 'function'
  }

  async shareLink(link: { title: string, url: string }): Promise<void> {
    try {
      await navigator.share(link)
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return
      throw error
    }
  }
}
