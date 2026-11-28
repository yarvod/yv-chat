import { ApplicationError } from '../../application/errors'

export interface BinaryUploadProgress {
  uploadedBytes: number
  totalBytes: number
}

export type BinaryUploadProgressHandler = (progress: BinaryUploadProgress) => void

export interface ApiRequest {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  body?: unknown
}

export type CsrfTokenReader = () => string | null | Promise<string | null>

function csrfToken(): string | null {
  const prefix = '__Host-yv_csrf='
  const item = document.cookie.split(';').map(value => value.trim()).find(value => value.startsWith(prefix))
  return item ? decodeURIComponent(item.slice(prefix.length)) : null
}

const MAX_ERROR_REASON_LENGTH = 200

/**
 * Read only a short FastAPI `detail` string. It drives typed client policy
 * (for example stale MLS generation vs idempotency conflict); bodies of other
 * shapes are ignored instead of being surfaced or logged.
 */
async function errorReason(response: Response): Promise<string | null> {
  try {
    const body: unknown = await response.json()
    if (typeof body !== 'object' || body === null || Array.isArray(body)) return null
    const detail = (body as Record<string, unknown>).detail
    return typeof detail === 'string' && detail.length > 0
      && detail.length <= MAX_ERROR_REASON_LENGTH
      ? detail
      : null
  } catch {
    return null
  }
}

export function resolveApiUrl(path: string, apiOrigin: string): string {
  if (!path.startsWith('/')) throw new TypeError('API path must be absolute')
  return apiOrigin ? new URL(path, apiOrigin).toString() : path
}

export class ApiClient {
  constructor(
    private readonly apiOrigin = '',
    private readonly readCsrfToken: CsrfTokenReader = csrfToken,
    private readonly requestOrigin = '',
  ) {}

  private headers(accept: string): Headers {
    const headers = new Headers({ Accept: accept })
    if (this.requestOrigin) headers.set('X-YV-Native-Origin', this.requestOrigin)
    return headers
  }

  async request(path: string, request: ApiRequest = {}): Promise<unknown> {
    const method = request.method ?? 'GET'
    const headers = this.headers('application/json')
    if (request.body !== undefined) headers.set('Content-Type', 'application/json')
    if (method !== 'GET') {
      const token = await this.readCsrfToken()
      if (token) headers.set('X-CSRF-Token', token)
    }

    let response: Response
    try {
      response = await fetch(resolveApiUrl(path, this.apiOrigin), {
        method,
        headers,
        credentials: 'include',
        body: request.body === undefined ? undefined : JSON.stringify(request.body),
      })
    } catch {
      throw new ApplicationError(null, 'network', 'network unavailable')
    }
    if (!response.ok) {
      throw new ApplicationError(
        response.status,
        'http',
        `request failed: ${response.status}`,
        await errorReason(response),
      )
    }
    if (response.status === 204) return null
    try {
      return await response.json()
    } catch {
      throw new ApplicationError(response.status, 'invalid-response', 'invalid server response')
    }
  }

  async upload(
    path: string,
    body: Blob,
    onProgress?: BinaryUploadProgressHandler,
  ): Promise<unknown> {
    const headers = this.headers('application/json')
    headers.set('Content-Type', 'application/octet-stream')
    const token = await this.readCsrfToken()
    if (token) headers.set('X-CSRF-Token', token)
    return await new Promise<unknown>((resolve, reject) => {
      const request = new XMLHttpRequest()
      let settled = false

      const rejectNetwork = (): void => {
        if (settled) return
        settled = true
        reject(new ApplicationError(null, 'network', 'network unavailable'))
      }

      request.open('PUT', resolveApiUrl(path, this.apiOrigin))
      request.withCredentials = true
      for (const [name, value] of headers.entries()) request.setRequestHeader(name, value)
      request.upload.onprogress = event => {
        const uploadedBytes = Math.max(0, Math.min(body.size, event.loaded))
        onProgress?.({ uploadedBytes, totalBytes: body.size })
      }
      request.onerror = rejectNetwork
      request.onabort = rejectNetwork
      request.ontimeout = rejectNetwork
      request.onload = () => {
        if (settled) return
        settled = true
        if (request.status < 200 || request.status >= 300) {
          reject(new ApplicationError(
            request.status,
            'http',
            `request failed: ${request.status}`,
          ))
          return
        }
        let result: unknown
        try {
          result = JSON.parse(request.responseText) as unknown
        } catch {
          reject(new ApplicationError(
            request.status,
            'invalid-response',
            'invalid server response',
          ))
          return
        }
        onProgress?.({ uploadedBytes: body.size, totalBytes: body.size })
        resolve(result)
      }
      onProgress?.({ uploadedBytes: 0, totalBytes: body.size })
      request.send(body)
    })
  }

  async download(path: string): Promise<Blob> {
    let response: Response
    try {
      response = await fetch(resolveApiUrl(path, this.apiOrigin), {
        method: 'GET',
        headers: this.headers('application/octet-stream,image/*,video/*'),
        credentials: 'include',
      })
    } catch {
      throw new ApplicationError(null, 'network', 'network unavailable')
    }
    if (!response.ok) {
      throw new ApplicationError(response.status, 'http', `request failed: ${response.status}`)
    }
    try {
      return await response.blob()
    } catch {
      throw new ApplicationError(response.status, 'invalid-response', 'invalid binary response')
    }
  }
}
