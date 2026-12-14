import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { SERVICE_NAME } from '@agentos/shared'
import { discoveredDigest } from '@agentos/makefun'
import { buildServer } from '../apps/api/src/server.ts'

test('T09 pnpm 工作区共享包与 P1 适配器可加载', () => {
  assert.equal(SERVICE_NAME, 'agentos')
  assert.equal(typeof discoveredDigest, 'function')
  assert.equal(discoveredDigest([]).length, 64)
})

test('T09 API 健康检查可用', async () => {
  const app = buildServer()
  try {
    const res = await app.inject({ method: 'GET', url: '/health' })
    assert.equal(res.statusCode, 200)
    const body = res.json()
    assert.equal(body.ok, true)
    assert.equal(body.service, 'agentos')
    assert.equal(body.component, 'api')
  } finally {
    await app.close()
  }
})

test('T09 一条命令启动本地 API 与 worker 并可正常停止', () => {
  const child = spawnSync(process.execPath, ['scripts/verify-p2-service.mjs'], {
    cwd: process.cwd(),
    encoding: 'utf8',
    timeout: 30000,
  })
  assert.equal(child.status, 0, child.stderr)
  const summary = JSON.parse(child.stdout)
  assert.equal(summary.ok, true)
  assert.equal(summary.workerReady, true)
  assert.equal(summary.serviceExit.code, 0)
})
