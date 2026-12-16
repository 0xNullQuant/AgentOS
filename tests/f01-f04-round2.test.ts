import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { run, reason } from '../src/runner.ts'
import {
  appendAttempt,
  artifactFile,
  deriveRound,
  loadCheckpoint,
  runPipeline,
} from '@agentos/roles'
import {
  appendEvent,
  createTask,
  getTask,
  listEvents,
  listWorkerHeartbeats,
  openDatabase,
  registerWorkerHeartbeat,
  updateWorkerHeartbeat,
} from '@agentos/db'
import { TaskScheduler } from '@agentos/engine'
import { createWorkspace } from '@agentos/workspaces'
import { createTestInvoker } from './p3-invoker.ts'
import { webTask } from './p3-fixtures.ts'

const WORKER = join(process.cwd(), 'apps/worker/src/worker.ts')
const FAKE_CODEX = resolve(process.cwd(), 'tests/fixtures/codex-fake.mjs')

function tempDir(prefix: string) {
  return mkdtempSync(join(tmpdir(), prefix))
}

function runWorkerOnce(env: Record<string, string>) {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((done) => {
    const child = spawn(process.execPath, [WORKER, '--once'], {
      cwd: process.cwd(),
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8').on('data', (d) => (stdout += d))
    child.stderr.setEncoding('utf8').on('data', (d) => (stderr += d))
    const timer = setTimeout(() => child.kill('SIGKILL'), 25_000)
    child.once('exit', (code) => {
      clearTimeout(timer)
      done({ code, stdout, stderr })
    })
  })
}

function invalidateDesigner(workspace: ReturnType<typeof createWorkspace>) {
  const file = artifactFile(workspace, 'Designer')
  const designer = JSON.parse(readFileSync(file, 'utf8'))
  designer.layout = `${designer.layout}（失效变更）`
  writeFileSync(file, JSON.stringify(designer, null, 2) + '\n')
}

test('F01 runner stderr 中的额度错误不被 stdout 普通错误覆盖', async () => {
  const dir = tempDir('agentos-f01-r2-')
  try {
    assert.equal(reason('usage_limit_reached'), 'limit')
    const state = await run({
      root: dir,
      cwd: dir,
      prompt: 'stderr-limit',
      role: 'manager',
      fixture: true,
      model: 'flash',
    })
    assert.equal(state.status, 'paused')
    assert.equal(state.reason, 'limit')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('F01 真实 Worker + 本地模拟 CLI：stderr 额度错误暂停且不升级', async () => {
  const base = tempDir('agentos-f01-e2e-limit-')
  const dbPath = join(base, 'agentos.db')
  const workspaces = join(base, 'workspaces')
  try {
    const db = openDatabase(dbPath)
    const { task } = createTask(db, {
      platform: 'make.fun',
      competitionSlug: 'f01-limit',
      title: 'F01 limit',
      maxAttempts: 2,
      payload: {
        type: 'p3',
        task: webTask,
        models: { Manager: 'flash' },
        fallbackModels: { Manager: 'pro' },
        maxAttemptsPerRole: 2,
      },
    })
    db.close()
    const result = await runWorkerOnce({
      AGENTOS_DB_PATH: dbPath,
      AGENTOS_WORKSPACES_DIR: workspaces,
      AGENTOS_WORKER_ID: 'f01-limit-worker',
      AGENTOS_CODEX_BIN: FAKE_CODEX,
      FAKE_CODEX_MODE: 'usage-limit-stderr',
    })
    assert.equal(result.code, 0, result.stderr)
    const check = openDatabase(dbPath)
    try {
      assert.equal(getTask(check, task.id)?.state, 'paused')
      const kinds = listEvents(check, task.id).map((e) => e.kind)
      assert.equal(kinds.filter((k) => k === 'role.started').length, 1)
      assert.equal(kinds.filter((k) => k === 'role.retry').length, 0)
      const started = listEvents(check, task.id).find((e) => e.kind === 'role.started')
      assert.equal((JSON.parse(started?.payloadJson ?? '{}') as { model?: string })?.model, 'flash')
    } finally {
      check.close()
    }
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('F01 真实 Worker：model_not_found 不可重试且不升级', async () => {
  const base = tempDir('agentos-f01-e2e-model-')
  const dbPath = join(base, 'agentos.db')
  const workspaces = join(base, 'workspaces')
  try {
    const db = openDatabase(dbPath)
    const { task } = createTask(db, {
      platform: 'make.fun',
      competitionSlug: 'f01-model',
      title: 'F01 model',
      maxAttempts: 2,
      payload: {
        type: 'p3',
        task: webTask,
        models: { Manager: 'flash' },
        fallbackModels: { Manager: 'pro' },
        maxAttemptsPerRole: 2,
      },
    })
    db.close()
    const result = await runWorkerOnce({
      AGENTOS_DB_PATH: dbPath,
      AGENTOS_WORKSPACES_DIR: workspaces,
      AGENTOS_WORKER_ID: 'f01-model-worker',
      AGENTOS_CODEX_BIN: FAKE_CODEX,
      FAKE_CODEX_MODE: 'model-not-found',
    })
    assert.equal(result.code, 0, result.stderr)
    const check = openDatabase(dbPath)
    try {
      assert.equal(getTask(check, task.id)?.state, 'failed')
      const kinds = listEvents(check, task.id).map((e) => e.kind)
      assert.equal(kinds.filter((k) => k === 'role.started').length, 1)
      assert.equal(kinds.filter((k) => k === 'role.retry').length, 0)
    } finally {
      check.close()
    }
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('F01 真实 Worker：普通网络失败按配置有限重试并可升级', async () => {
  const base = tempDir('agentos-f01-e2e-net-')
  const dbPath = join(base, 'agentos.db')
  const workspaces = join(base, 'workspaces')
  try {
    const db = openDatabase(dbPath)
    const { task } = createTask(db, {
      platform: 'make.fun',
      competitionSlug: 'f01-net',
      title: 'F01 net',
      maxAttempts: 2,
      payload: {
        type: 'p3',
        task: webTask,
        models: { Manager: 'flash' },
        fallbackModels: { Manager: 'pro' },
        maxAttemptsPerRole: 2,
      },
    })
    db.close()
    const result = await runWorkerOnce({
      AGENTOS_DB_PATH: dbPath,
      AGENTOS_WORKSPACES_DIR: workspaces,
      AGENTOS_WORKER_ID: 'f01-net-worker',
      AGENTOS_CODEX_BIN: FAKE_CODEX,
      FAKE_CODEX_MODE: 'network',
    })
    assert.equal(result.code, 0, result.stderr)
    const check = openDatabase(dbPath)
    try {
      assert.equal(getTask(check, task.id)?.state, 'failed')
      const events = listEvents(check, task.id)
      assert.equal(events.filter((e) => e.kind === 'role.started').length, 1)
      const retries = events.filter((e) => e.kind === 'role.retry')
      assert.equal(retries.length, 1)
      assert.equal((JSON.parse(retries[0].payloadJson ?? '{}') as { model?: string })?.model, 'pro')
    } finally {
      check.close()
    }
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('F02 复现A：reconcile 事件处中断不产生部分轮次，重启继续新轮次', async () => {
  const dir = tempDir('agentos-f02-a-')
  try {
    const workspace = createWorkspace(dir, 'reconcile-atomic')
    const first = createTestInvoker({
      onAttempt: ({ role }) => {
        if (role === 'Developer') throw new Error('interrupt-1')
      },
    })
    await assert.rejects(runPipeline({ workspace, task: webTask, invoke: first.invoke }), /interrupt-1/)
    assert.deepEqual(
      loadCheckpoint(workspace)!.entries.map((e) => e.role),
      ['Manager', 'Researcher', 'Product', 'Designer'],
    )
    invalidateDesigner(workspace)

    const second = createTestInvoker({})
    await assert.rejects(
      runPipeline({
        workspace,
        task: webTask,
        invoke: second.invoke,
        onEvent: (kind) => {
          if (kind === 'pipeline.reconcile_invalidated') throw new Error('interrupt-at-reconcile')
        },
      }),
      /interrupt-at-reconcile/,
    )
    const unchanged = loadCheckpoint(workspace)!
    assert.equal(unchanged.round, 1)
    assert.deepEqual(
      unchanged.entries.map((e) => e.role),
      ['Manager', 'Researcher', 'Product', 'Designer'],
    )

    const third = createTestInvoker({
      onAttempt: ({ role }) => {
        if (role === 'Developer') throw new Error('stop-at-developer')
      },
    })
    await assert.rejects(runPipeline({ workspace, task: webTask, invoke: third.invoke }), /stop-at-developer/)
    const restored = loadCheckpoint(workspace)!
    assert.equal(restored.round, 2)
    assert.equal(restored.entries.find((e) => e.role === 'Designer')!.round, 2)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('F02 复现B：旧版 manifest 缺少 round 时从 attempts/history 推导轮次', async () => {
  const dir = tempDir('agentos-f02-b-')
  try {
    const workspace = createWorkspace(dir, 'derive-round')
    const first = createTestInvoker({
      onAttempt: ({ role }) => {
        if (role === 'Developer') throw new Error('interrupt-1')
      },
    })
    await assert.rejects(runPipeline({ workspace, task: webTask, invoke: first.invoke }), /interrupt-1/)
    invalidateDesigner(workspace)

    const second = createTestInvoker({
      onAttempt: ({ role }) => {
        if (role === 'Designer') throw new Error('interrupt-2')
      },
    })
    await assert.rejects(runPipeline({ workspace, task: webTask, invoke: second.invoke }), /interrupt-2/)

    const manifestFile = join(workspace.dir, '.agentos', 'manifest.json')
    const raw = JSON.parse(readFileSync(manifestFile, 'utf8'))
    assert.equal(raw.round, 2)
    delete raw.round
    writeFileSync(manifestFile, JSON.stringify(raw, null, 2) + '\n')

    const restored = loadCheckpoint(workspace)!
    assert.equal(deriveRound(restored), 2)
    assert.equal(restored.round, 2)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('F02 复现C：旧 Worker 失效写入被租约拒绝，不覆盖新 Worker 检查点', async () => {
  const dir = tempDir('agentos-f02-c-')
  try {
    const db = openDatabase(join(dir, 'c.db'))
    const workspace = createWorkspace(dir, 'lease-takeover')
    let now = new Date('2026-12-15T00:00:00.000Z')
    createTask(db, {
      platform: 'test',
      competitionSlug: 'f02c',
      title: 'F02C',
      maxAttempts: 2,
    })
    const sA = new TaskScheduler(db, { workerId: 'A', leaseMs: 1000, now: () => now })
    const claimedA = sA.claim(now)!

    const first = createTestInvoker({
      onAttempt: ({ role }) => {
        if (role === 'Developer') throw new Error('interrupt-1')
      },
    })
    await assert.rejects(
      runPipeline({ workspace, task: webTask, invoke: first.invoke, guard: (fn) => sA.guarded(claimedA, fn) }),
      /interrupt-1/,
    )
    assert.equal(loadCheckpoint(workspace)!.attempts.length, 5)
    invalidateDesigner(workspace)

    const events: string[] = []
    await assert.rejects(
      runPipeline({
        workspace,
        task: webTask,
        invoke: createTestInvoker({}).invoke,
        guard: (fn) => sA.guarded(claimedA, fn),
        onEvent: (kind) => {
          events.push(kind)
          if (kind === 'pipeline.reconcile_invalidated') {
            now = new Date(now.getTime() + 2000)
            sA.reclaimExpired(now)
            const sB = new TaskScheduler(db, { workerId: 'B', leaseMs: 60_000, now: () => now })
            const claimedB = sB.claim(now)!
            const manifestB = loadCheckpoint(workspace)!
            sB.guarded(claimedB, () =>
              appendAttempt(workspace, manifestB, {
                role: 'Designer',
                round: 2,
                attempt: 1,
                model: 'pro',
                effort: null,
                status: 'completed',
                sessionId: 'b-session',
                usage: { input_tokens: 1, output_tokens: 1 },
                errorCode: null,
                errorMessage: null,
                validationError: null,
                completedAt: new Date().toISOString(),
              }),
            )
          }
        },
      }),
      /stale or expired run/,
    )

    const manifest = loadCheckpoint(workspace)!
    assert.equal(manifest.attempts.length, 6)
    assert.equal(manifest.attempts.at(-1)?.sessionId, 'b-session')
    assert.equal(manifest.round, 1)
    assert.equal(manifest.entries.length, 4)
    assert.deepEqual(events, ['pipeline.reconcile_invalidated'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('F03 同毫秒启动的实例按 instance_id 隔离，延迟退出与旧心跳不覆盖', () => {
  const db = openDatabase(':memory:')
  try {
    const startedAt = '2026-12-15T00:00:00.000Z'
    registerWorkerHeartbeat(db, {
      workerId: 'same',
      instanceId: 'a',
      pid: 111,
      state: 'running',
      startedAt,
      now: '2026-12-15T00:00:01.000Z',
    })
    registerWorkerHeartbeat(db, {
      workerId: 'same',
      instanceId: 'b',
      pid: 222,
      state: 'running',
      startedAt,
      now: '2026-12-15T00:00:02.000Z',
    })
    const current = () => listWorkerHeartbeats(db)[0]
    assert.equal(current().instance_id, 'b')
    assert.equal(current().pid, 222)

    assert.equal(
      updateWorkerHeartbeat(db, {
        workerId: 'same',
        instanceId: 'a',
        pid: 111,
        state: 'stopped',
        now: '2026-12-15T00:00:03.000Z',
      }),
      false,
    )
    assert.equal(current().instance_id, 'b')
    assert.equal(current().pid, 222)
    assert.equal(current().state, 'running')

    assert.equal(
      updateWorkerHeartbeat(db, {
        workerId: 'same',
        instanceId: 'a',
        pid: 111,
        state: 'running',
        now: '2026-12-15T00:00:04.000Z',
      }),
      false,
    )
    assert.equal(current().instance_id, 'b')
    assert.equal(current().pid, 222)
  } finally {
    db.close()
  }
})

test('F03 数据库迁移兼容：instance_id 列存在且注册/更新可用', () => {
  const dir = tempDir('agentos-f03-migrate-')
  const path = join(dir, 'agentos.db')
  try {
    const db = openDatabase(path)
    const columns = db.prepare('PRAGMA table_info(worker_heartbeats)').all() as { name: string }[]
    assert.ok(columns.some((c) => c.name === 'instance_id'))
    registerWorkerHeartbeat(db, {
      workerId: 'migrated',
      instanceId: 'x',
      pid: 9,
      state: 'running',
      startedAt: '2026-12-15T00:00:00.000Z',
    })
    db.close()
    const reopened = openDatabase(path)
    try {
      const row = listWorkerHeartbeats(reopened)[0]
      assert.equal(row.instance_id, 'x')
      assert.equal(updateWorkerHeartbeat(reopened, {
        workerId: 'migrated',
        instanceId: 'x',
        pid: 9,
        state: 'idle',
      }), true)
    } finally {
      reopened.close()
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('F04 role.*/pipeline.* 运行事件省略 runId 被拒绝，任务级事件保留', () => {
  const db = openDatabase(':memory:')
  try {
    const { task } = createTask(db, {
      platform: 'test',
      competitionSlug: 'f04-round2',
      title: 'F04 round2',
    })
    for (const kind of [
      'role.started',
      'role.event',
      'role.retry',
      'role.completed',
      'pipeline.rework',
      'pipeline.reconcile_invalidated',
    ]) {
      assert.throws(() => appendEvent(db, { taskId: task.id, kind, payload: {} }), /requires runId/)
    }
    appendEvent(db, { taskId: task.id, kind: 'task.gate_verified', payload: { ok: true } })
    appendEvent(db, { taskId: task.id, kind: 'task.note', payload: { n: 1 } })
    const kinds = listEvents(db, task.id).map((e) => e.kind)
    assert.ok(kinds.includes('task.gate_verified'))
    assert.ok(kinds.includes('task.note'))
    assert.ok(kinds.includes('task.created'))
  } finally {
    db.close()
  }
})

test('F04 错误任务绑定与过期运行身份仍被拒绝', () => {
  const db = openDatabase(':memory:')
  try {
    const { task } = createTask(db, {
      platform: 'test',
      competitionSlug: 'f04-binding',
      title: 'F04 binding',
    })
    const t0 = new Date('2026-12-15T00:00:00.000Z')
    const claimed = new TaskScheduler(db, { workerId: 'w', leaseMs: 1000 }).claim(t0)!
    assert.throws(
      () => appendEvent(db, { taskId: 'wrong-task', runId: claimed.run.id, kind: 'role.started', payload: {} }),
      /stale or expired run/,
    )
  } finally {
    db.close()
  }
})
