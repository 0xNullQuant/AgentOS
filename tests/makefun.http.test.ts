import { test } from 'node:test'
import assert from 'node:assert/strict'
import { getJson, HttpError, isRateLimited } from '../src/makefun/http.ts'

test('HTTP 429 遵循 Retry-After 重试后成功', async () => {
  const original = globalThis.fetch
  let calls = 0
  globalThis.fetch = (async () => {
    calls += 1
    if (calls === 1) {
      return new Response('rate limited', {
        status: 429,
        headers: { 'retry-after': '0' },
      })
    }
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }) as typeof fetch
  try {
    const data = await getJson<{ ok: boolean }>('/api/test', { retries: 1 })
    assert.equal(data.ok, true)
    assert.equal(calls, 2)
  } finally {
    globalThis.fetch = original
  }
})

test('HTTP 429 超出重试次数时抛出携带 Retry-After 的限流错误', async () => {
  const original = globalThis.fetch
  globalThis.fetch = (async () =>
    new Response('rate limited', {
      status: 429,
      headers: { 'retry-after': '7' },
    })) as typeof fetch
  try {
    await assert.rejects(
      () => getJson('/api/test', { retries: 0 }),
      (err: unknown) =>
        isRateLimited(err) &&
        err instanceof HttpError &&
        err.status === 429 &&
        err.retryAfterMs === 7000,
    )
  } finally {
    globalThis.fetch = original
  }
})

test('HTTP 200 但非 JSON 响应不会被当作有效数据', async () => {
  const original = globalThis.fetch
  globalThis.fetch = (async () => new Response('<html>oops</html>', { status: 200 })) as typeof fetch
  try {
    await assert.rejects(() => getJson('/api/test', { retries: 0 }), /invalid JSON/)
  } finally {
    globalThis.fetch = original
  }
})

test('HTTP 超时会中止请求并按重试次数失败', async () => {
  const original = globalThis.fetch
  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    return await new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new Error('aborted')))
    })
  }) as typeof fetch
  try {
    await assert.rejects(() => getJson('/api/test', { timeoutMs: 20, retries: 0 }), /aborted/)
  } finally {
    globalThis.fetch = original
  }
})
