import { afterEach, describe, expect, it, vi } from 'vitest'

import { ApplicationError } from '../app/application/errors'
import { ApiClient } from '../app/infrastructure/http/api-client'

afterEach(() => {
  vi.restoreAllMocks()
})

async function rejection(response: Response): Promise<ApplicationError> {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(response)
  const client = new ApiClient('', () => 'csrf-test')
  try {
    await client.request('/api/v1/conversations/c/messages', { method: 'POST', body: {} })
  } catch (error) {
    if (error instanceof ApplicationError) return error
    throw error
  }
  throw new Error('request unexpectedly succeeded')
}

describe('API error reason', () => {
  it('exposes a short FastAPI detail for typed client policy', async () => {
    const error = await rejection(new Response(
      JSON.stringify({ detail: 'conversation encryption is not ready' }),
      { status: 409, headers: { 'Content-Type': 'application/json' } },
    ))
    expect(error).toMatchObject({
      status: 409,
      kind: 'http',
      reason: 'conversation encryption is not ready',
    })
    expect(error.message).toBe('request failed: 409')
  })

  it('ignores non-string, oversized and non-JSON error bodies', async () => {
    await expect(rejection(new Response(
      JSON.stringify({ detail: [{ msg: 'validation' }] }),
      { status: 422 },
    ))).resolves.toMatchObject({ reason: null })
    await expect(rejection(new Response(
      JSON.stringify({ detail: 'x'.repeat(201) }),
      { status: 409 },
    ))).resolves.toMatchObject({ reason: null })
    await expect(rejection(new Response('<html>bad gateway</html>', { status: 502 })))
      .resolves.toMatchObject({ status: 502, reason: null })
  })
})
