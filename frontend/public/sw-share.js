/*
 * Web Share Target: text and files shared from other apps into the installed PWA.
 * The share is held in this worker's memory only, until the page it opens claims it:
 * nothing is written to a cache or database, and the POST never reaches the server.
 */
const YV_SHARE_PATH = '/share-target'
const YV_SHARE_HOLD_MS = 60_000
const YV_SHARES = new Map()

function yvHoldShare(share) {
  const id = self.crypto.randomUUID()
  const settled = new Promise(resolve => {
    const release = () => {
      clearTimeout(timeout)
      YV_SHARES.delete(id)
      resolve()
    }
    const timeout = setTimeout(release, YV_SHARE_HOLD_MS)
    YV_SHARES.set(id, { share, release })
  })
  return { id, settled }
}

function yvSharedText(form, name) {
  const value = form.get(name)
  return typeof value === 'string' ? value : ''
}

async function yvAcceptShare(event) {
  let id = 'unavailable'
  try {
    const form = await event.request.formData()
    const held = yvHoldShare({
      title: yvSharedText(form, 'title'),
      text: yvSharedText(form, 'text'),
      url: yvSharedText(form, 'url'),
      files: form.getAll('files').filter(item => typeof item !== 'string'),
    })
    id = held.id
    // Keeps the worker alive while the page starts and asks for the share.
    event.waitUntil(held.settled)
  } catch {
    // The page explains that nothing arrived.
  }
  return Response.redirect(new URL(`/chat?share=${id}`, self.location.origin).href, 303)
}

self.addEventListener('fetch', event => {
  if (event.request.method !== 'POST') return
  const url = new URL(event.request.url)
  if (url.origin !== self.location.origin || url.pathname !== YV_SHARE_PATH) return
  event.respondWith(yvAcceptShare(event))
})

self.addEventListener('message', event => {
  if (event.data?.type !== 'yv-share-claim') return
  const held = YV_SHARES.get(event.data.id)
  event.ports[0]?.postMessage({ type: 'yv-share', share: held?.share ?? null })
  held?.release()
})
