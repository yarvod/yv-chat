import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'

import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  MESSAGE_TEXT_LIMIT,
  ReceiveIncomingShare,
} from '../app/application/messaging/incoming-share'
import type { RawIncomingShare } from '../app/application/ports/incoming-share'
import { ServiceWorkerShareSource } from '../app/infrastructure/pwa/service-worker-share-source'

const ORIGIN = 'https://chat.example'

type Listener = (event: unknown) => void

/** Runs the real worker script with just the globals it uses. */
function shareWorker() {
  const listeners = new Map<string, Listener>()
  const timers: (() => void)[] = []
  let ids = 0
  runInNewContext(readFileSync(resolve(process.cwd(), 'public/sw-share.js'), 'utf8'), {
    self: {
      location: { origin: ORIGIN },
      crypto: { randomUUID: () => `share-${++ids}` },
      addEventListener: (type: string, listener: Listener) => listeners.set(type, listener),
    },
    URL,
    Response: { redirect: (url: string, status: number) => ({ url, status }) },
    setTimeout: (callback: () => void) => timers.push(callback),
    clearTimeout: () => undefined,
  })
  const held: Promise<unknown>[] = []
  return {
    held,
    expire: () => { for (const timer of timers) timer() },
    async post(path: string, formData: () => Promise<FormData>, method = 'POST') {
      let response: Promise<{ url: string, status: number }> | null = null
      listeners.get('fetch')?.({
        request: { method, url: `${ORIGIN}${path}`, formData },
        respondWith: (value: typeof response) => { response = value },
        waitUntil: (value: Promise<unknown>) => { held.push(value) },
      })
      return response === null ? null : await (response as Promise<{ url: string, status: number }>)
    },
    claim(id: string): unknown {
      const port = { postMessage: vi.fn() }
      listeners.get('message')?.({ data: { type: 'yv-share-claim', id }, ports: [port] })
      return port.postMessage.mock.calls[0]?.[0]
    },
    message: (event: unknown) => listeners.get('message')?.(event),
  }
}

function form(fields: Record<string, string>, files: File[] = []): () => Promise<FormData> {
  const data = new FormData()
  for (const [name, value] of Object.entries(fields)) data.append(name, value)
  for (const file of files) data.append('files', file)
  return async () => data
}

describe('share target worker', () => {
  it('holds a share in memory and hands it out exactly once', async () => {
    const worker = shareWorker()
    const photo = new File(['x'], 'photo.jpg', { type: 'image/jpeg' })

    const response = await worker.post('/share-target', form({ title: 'T', text: 'hello' }, [photo]))

    expect(response).toEqual({ url: `${ORIGIN}/chat?share=share-1`, status: 303 })
    expect(worker.held).toHaveLength(1)
    expect(worker.claim('share-1')).toMatchObject({
      type: 'yv-share', share: { title: 'T', text: 'hello', url: '', files: [photo] },
    })
    await worker.held[0]
    expect(worker.claim('share-1')).toEqual({ type: 'yv-share', share: null })
  })

  it('forgets an unclaimed share, survives a broken one and ignores other requests', async () => {
    const worker = shareWorker()
    await worker.post('/share-target', form({ text: 'secret' }))
    worker.expire()
    await worker.held[0]
    expect(worker.claim('share-1')).toEqual({ type: 'yv-share', share: null })

    expect(await worker.post('/share-target', async () => { throw new TypeError('bad body') }))
      .toEqual({ url: `${ORIGIN}/chat?share=unavailable`, status: 303 })
    expect(await worker.post('/api/v1/auth/login', form({}))).toBeNull()
    expect(await worker.post('/share-target', form({}), 'GET')).toBeNull()
  })

  it('never writes shared plaintext to storage', () => {
    const source = readFileSync(resolve(process.cwd(), 'public/sw-share.js'), 'utf8')
    expect(source).not.toMatch(/caches|indexedDB|fetch\(|console/u)
  })
})

describe('receiving a share', () => {
  afterEach(() => vi.unstubAllGlobals())

  function receive(raw: Partial<RawIncomingShare> | null) {
    const share = raw === null ? null : { title: '', text: '', url: '', files: [], ...raw }
    return new ReceiveIncomingShare({ claim: async () => share }).execute('id')
  }

  it('composes one draft without repeating what apps put into several fields', async () => {
    const link = 'https://example.org/a'
    expect((await receive({ title: 'Page', text: link }))?.text).toBe(`Page\n${link}`)
    expect((await receive({ title: 'Page', text: `Page ${link}`, url: link }))?.text).toBe(`Page ${link}`)
    expect((await receive({ text: link, url: link }))?.text).toBe(link)
  })

  it('limits the text to one message and reports an empty share as nothing', async () => {
    expect(await receive({ text: 'x'.repeat(MESSAGE_TEXT_LIMIT + 1) })).toMatchObject({
      text: 'x'.repeat(MESSAGE_TEXT_LIMIT), truncated: true,
    })
    expect(await receive({ text: '  ' })).toBeNull()
    expect(await receive(null)).toBeNull()
  })

  it('claims from the controlling worker and rejects anything malformed', async () => {
    const reply = vi.fn<() => unknown>()
    vi.stubGlobal('MessageChannel', class {
      port1 = { onmessage: null as ((event: { data: unknown }) => void) | null, close: vi.fn() }
      port2 = { postMessage: (data: unknown) => this.port1.onmessage?.({ data }) }
    })
    const postMessage = vi.fn((message: unknown, [port]: { postMessage(data: unknown): void }[]) => {
      port?.postMessage(reply())
    })
    vi.stubGlobal('navigator', { serviceWorker: { controller: { postMessage } } })
    const source = new ServiceWorkerShareSource()
    const photo = new File(['x'], 'photo.jpg')

    reply.mockReturnValueOnce({ type: 'yv-share', share: { title: '', text: 't', url: '', files: [photo, 'x'] } })
    expect(await source.claim('id')).toEqual({ title: '', text: 't', url: '', files: [photo] })
    expect(postMessage.mock.calls[0]?.[0]).toEqual({ type: 'yv-share-claim', id: 'id' })
    reply.mockReturnValueOnce({ type: 'yv-share', share: { text: 1 } })
    expect(await source.claim('id')).toBeNull()

    vi.stubGlobal('navigator', {})
    expect(await source.claim('id')).toBeNull()
  })
})
