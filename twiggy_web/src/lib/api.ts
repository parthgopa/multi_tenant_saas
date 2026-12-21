import type { SafeAlternative } from '../types/api'

export const TOKEN_STORAGE_KEY = 'twiggy_genie_jwt'
export const GENIE_BASE_URL = (import.meta.env.VITE_GENIE_AGENT_URL as string | undefined)?.replace(/\/+$/, '') || '/agent'

export class ApiError extends Error {
  status: number
  errorCode: string
  details: Record<string, unknown>

  constructor(status: number, message: string, errorCode = 'API_ERROR', details: Record<string, unknown> = {}) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.errorCode = errorCode
    this.details = details
  }

  get safeAlternatives(): SafeAlternative[] {
    const alts = this.details.safe_alternatives
    return Array.isArray(alts) ? (alts as SafeAlternative[]) : []
  }
}

export function getStoredToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_STORAGE_KEY)
  } catch {
    return null
  }
}

export function setStoredToken(token: string | null): void {
  try {
    if (token) {
      localStorage.setItem(TOKEN_STORAGE_KEY, token)
    } else {
      localStorage.removeItem(TOKEN_STORAGE_KEY)
    }
  } catch {
    // ignore storage errors in restricted contexts
  }
}

interface RequestOptions extends Omit<RequestInit, 'body'> {
  body?: unknown
  token?: string | null
  skipAuth?: boolean
}

export async function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const headers = new Headers(options.headers)
  const effectiveToken = options.skipAuth ? null : (options.token ?? getStoredToken())
  if (effectiveToken) {
    headers.set('Authorization', `Bearer ${effectiveToken}`)
  }

  let body: BodyInit | undefined
  if (options.body !== undefined) {
    if (options.body instanceof FormData) {
      body = options.body
    } else {
      headers.set('Content-Type', 'application/json')
      body = JSON.stringify(options.body)
    }
  }

  const resp = await fetch(path, {
    ...options,
    headers,
    body,
  })

  if (!resp.ok) {
    let errorCode = 'API_ERROR'
    let message = `Request failed (${resp.status})`
    let details: Record<string, unknown> = {}
    try {
      const json = (await resp.json()) as Record<string, unknown>
      if (typeof json.error_code === 'string') errorCode = json.error_code
      if (typeof json.message === 'string') message = json.message
      else if (typeof json.detail === 'string') message = json.detail
      else if (Array.isArray(json.detail) && json.detail[0]?.msg) {
        message = String(json.detail[0].msg)
      }
      if (json.details && typeof json.details === 'object') {
        details = json.details as Record<string, unknown>
      }
    } catch {
      const text = await resp.text().catch(() => '')
      if (text) message = text.slice(0, 200)
    }
    throw new ApiError(resp.status, message, errorCode, details)
  }

  if (resp.status === 204) {
    return undefined as T
  }
  return (await resp.json()) as T
}

export interface SseEvent {
  event: string
  data: Record<string, unknown>
}

export async function streamGenieSse(
  payload: {
    message: string
    session_id?: string | null
    input_mode?: 'text' | 'voice'
    locale?: 'en-IN' | 'hi-IN'
  },
  onEvent: (ev: SseEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const token = getStoredToken()
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'text/event-stream',
  }
  if (token) headers.Authorization = `Bearer ${token}`

  const resp = await fetch(`${GENIE_BASE_URL}/api/genie/stream`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
    signal,
  })

  if (!resp.ok || !resp.body) {
    const errText = await resp.text().catch(() => '')
    throw new ApiError(resp.status, errText || `Stream failed (${resp.status})`, 'SSE_ERROR')
  }

  const reader = resp.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''

  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })

    const chunks = buffer.split('\n\n')
    buffer = chunks.pop() ?? ''

    for (const chunk of chunks) {
      if (!chunk.trim()) continue
      let eventName = 'message'
      const dataLines: string[] = []
      for (const rawLine of chunk.split('\n')) {
        const line = rawLine.trimEnd()
        if (line.startsWith('event:')) {
          eventName = line.slice(6).trim()
        } else if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).trim())
        }
      }
      if (dataLines.length === 0) continue
      const joined = dataLines.join('\n')
      try {
        const parsed = JSON.parse(joined) as Record<string, unknown>
        onEvent({ event: eventName, data: parsed })
      } catch {
        onEvent({ event: eventName, data: { raw: joined } })
      }
    }
  }
}
