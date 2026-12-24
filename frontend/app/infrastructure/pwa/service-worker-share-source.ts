import type { IncomingShareSource, RawIncomingShare } from '../../application/ports/incoming-share'

const CLAIM_TIMEOUT_MS = 5_000

function parseShare(value: unknown): RawIncomingShare | null {
  if (typeof value !== 'object' || value === null) return null
  const { type, share } = value as { type?: unknown, share?: unknown }
  if (type !== 'yv-share' || typeof share !== 'object' || share === null) return null
  const { title, text, url, files } = share as Record<string, unknown>
  if (typeof title !== 'string' || typeof text !== 'string' || typeof url !== 'string') return null
  return {
    title,
    text,
    url,
    files: Array.isArray(files) ? files.filter((file): file is File => file instanceof File) : [],
  }
}

/** Counterpart of `public/sw-share.js`, which holds a share until the page asks for it. */
export class ServiceWorkerShareSource implements IncomingShareSource {
  async claim(shareId: string): Promise<RawIncomingShare | null> {
    const worker = 'serviceWorker' in navigator ? navigator.serviceWorker.controller : null
    if (!worker) return null
    return new Promise(resolve => {
      const channel = new MessageChannel()
      const finish = (share: RawIncomingShare | null): void => {
        clearTimeout(timeout)
        channel.port1.close()
        resolve(share)
      }
      const timeout = setTimeout(() => finish(null), CLAIM_TIMEOUT_MS)
      channel.port1.onmessage = event => finish(parseShare(event.data))
      worker.postMessage({ type: 'yv-share-claim', id: shareId }, [channel.port2])
    })
  }
}
