import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { runCli } from '@agentos/codex'

const FIXTURE = join(process.cwd(), 'tests/fixtures/p2-exec-fixture.mjs')

function cwd() {
  return mkdtempSync(join(tmpdir(), 'agentos-exec-'))
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code !== 'ESRCH'
  }
}

async function waitDead(pids: number[], timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (pids.every((pid) => !isAlive(pid))) return
    await pause(50)
  }
  assert.deepEqual(
    pids.filter(isAlive),
    [],
    `processes still alive: ${pids.filter(isAlive).join(',')}`,
  )
}

test('T13 执行器传递 stdin、解析分块 JSONL 事件并返回退出码', async () => {
  const dir = cwd()
  const result = await runCli({
    cwd: dir,
    command: process.execPath,
    args: [FIXTURE, 'echo-input'],
    input: 'hello-worker',
    timeoutMs: 5000,
  })
  assert.equal(result.status, 'completed')
  assert.equal(result.exitCode, 0)
  assert.ok(result.events.some((e) => e.kind === 'jsonl' && e.type === 'input'))
  assert.ok(result.events.some((e) => e.kind === 'jsonl' && e.type === 'done'))
  assert.ok(result.events.some((e) => e.kind === 'process.started'))
  assert.ok(result.events.some((e) => e.kind === 'process.exit'))

  const chunked = await runCli({
    cwd: dir,
    command: process.execPath,
    args: [FIXTURE, 'chunked'],
    timeoutMs: 5000,
  })
  assert.equal(chunked.status, 'completed')
  assert.deepEqual(
    chunked.events.filter((e) => e.kind === 'jsonl').map((e) => e.type),
    ['chunked', 'done'],
  )
})

test('T13 非零退出标记为 failed，不丢失退出码与事件', async () => {
  const result = await runCli({
    cwd: cwd(),
    command: process.execPath,
    args: [FIXTURE, 'exit', '3'],
    timeoutMs: 5000,
  })
  assert.equal(result.status, 'failed')
  assert.equal(result.exitCode, 3)
  assert.ok(result.events.some((e) => e.kind === 'jsonl' && e.type === 'step'))
})

test('T13 超时强制清理整个进程树，忽略 SIGTERM 的子进程也被 SIGKILL', async () => {
  const dir = cwd()
  const pidFile = join(dir, 'pids.json')
  const result = await runCli({
    cwd: dir,
    command: process.execPath,
    args: [FIXTURE, 'hang-tree', pidFile],
    timeoutMs: 500,
    killGraceMs: 100,
  })
  assert.equal(result.status, 'timeout')
  assert.ok(result.events.some((e) => e.kind === 'process.timeout'))
  const pids = JSON.parse(readFileSync(pidFile, 'utf8')) as { parent: number; child: number }
  await waitDead([pids.parent, pids.child])
})

test('T13 取消信号终止进程组，不留孤儿进程', async () => {
  const dir = cwd()
  const pidFile = join(dir, 'pids.json')
  const controller = new AbortController()
  const result = await runCli({
    cwd: dir,
    command: process.execPath,
    args: [FIXTURE, 'hang-tree', pidFile],
    timeoutMs: 10_000,
    killGraceMs: 100,
    signal: controller.signal,
    onEvent: (event) => {
      if (event.kind === 'jsonl' && event.type === 'pids') controller.abort()
    },
  })
  assert.equal(result.status, 'cancelled')
  assert.ok(result.events.some((e) => e.kind === 'process.cancelled'))
  const pids = JSON.parse(readFileSync(pidFile, 'utf8')) as { parent: number; child: number }
  await waitDead([pids.parent, pids.child])
})

test('T13 父进程先退出时后台子进程仍被清理，环境变量不泄露宿主密钥', async () => {
  const dir = cwd()
  const pidFile = join(dir, 'pids.json')
  const orphan = await runCli({
    cwd: dir,
    command: process.execPath,
    args: [FIXTURE, 'spawn-orphan', pidFile],
    timeoutMs: 5000,
  })
  assert.equal(orphan.status, 'completed')
  const pids = JSON.parse(readFileSync(pidFile, 'utf8')) as { parent: number; child: number }
  await waitDead([pids.child])

  const previous = process.env.AGENTOS_TEST_SECRET
  process.env.AGENTOS_TEST_SECRET = 'host-secret'
  try {
    const envResult = await runCli({
      cwd: dir,
      command: process.execPath,
      args: [FIXTURE, 'env'],
      env: { SAFE_FLAG: 'yes', OPENAI_API_KEY: 'must-not-pass' },
      timeoutMs: 5000,
    })
    const line = envResult.stdout
      .split('\n')
      .find((x) => x.includes('"type":"env"'))
    assert.ok(line)
    const meta = JSON.parse(line) as {
      hostSecret: string
      apiKey: string
      safeFlag: string
      home: string
    }
    assert.equal(meta.hostSecret, 'undefined')
    assert.equal(meta.apiKey, 'undefined')
    assert.equal(meta.safeFlag, 'yes')
    assert.equal(meta.home, dir)
  } finally {
    if (previous === undefined) delete process.env.AGENTOS_TEST_SECRET
    else process.env.AGENTOS_TEST_SECRET = previous
  }
})
