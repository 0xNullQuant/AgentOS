import { BASE_URL } from './types.ts'

export type GetOptions = {
  timeoutMs?: number
  accept?: string
  retries?: number
  userAgent?: string
}

export class HttpError extends Error {
  status: number
  retryAfterMs: number | null
  body: string
  constructor(status: number, message: string, body = '', retryAfterMs: number | null = null) {
    super(message)
    this.name = 'HttpError'
    this.status = status
    this.body = body
    this.retryAfterMs = retryAfterMs
  }
}

export function isRateLimited(err: unknown): err is HttpError & { status: 429 } {
  return err instanceof HttpError && err.status === 429
}

function retryAfterSeconds(res: Response): number | null {
  const raw = res.headers.get('retry-after')
  if (!raw) return null
  const n = Number.parseInt(raw, 10)
  return Number.isFinite(n) && n >= 0 ? n : null
}

export async function getText(path: string, options: GetOptions = {}): Promise<string> {
  const { timeoutMs = 30000, accept = 'application/json', retries = 2, userAgent = 'AgentOS-p1-readonly/0.1' } = options
  const url = path.startsWith('http') ? path : BASE_URL + path
  let last: Error = new Error('unreachable')
  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const res = await fetch(url, {
        headers: { accept, 'user-agent': userAgent },
        signal: controller.signal,
        redirect: 'follow',
      })
      if (res.status === 429) {
        throw new HttpError(429, `rate limited: ${url}`, '', retryAfterSeconds(res))
      }
      if (!res.ok) {
        const body = (await res.text().catch(() => '')).slice(0, 2000)
        throw new HttpError(res.status, `HTTP ${res.status} for ${url}`, body)
      }
      return await res.text()
    } catch (err) {
      last = err instanceof Error ? err : new Error(String(err))
      if (isRateLimited(last)) {
        const waitMs = Math.min((last.retryAfterMs ?? 1) * 1000, 120_000)
        if (attempt < retries) await new Promise((r) => setTimeout(r, waitMs))
      } else if (attempt < retries) {
        await new Promise((r) => setTimeout(r, 500 * 2 ** attempt))
      }
    } finally {
      clearTimeout(timer)
    }
  }
  throw last
}

export async function getJson<T>(path: string, options: GetOptions = {}): Promise<T> {
  const text = await getText(path, options)
  try {
    return JSON.parse(text) as T
  } catch {
    throw new Error(`invalid JSON from ${path}`)
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}
