import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { run, reason } from '../src/runner.ts'
import {
  RoleExecutionError,
  artifactFile,
  loadCheckpoint,
  runPipeline,
} from '@agentos/roles'
import {
  appendEvent,
  claimNext,
  createTask,
  listEvents,
  listWorkerHeartbeats,
  openDatabase,
  registerWorkerHeartbeat,
  reclaimExpiredLeases,
  recordArtifact,
  updateWorkerHeartbeat,
} from '@agentos/db'
import { createWorkspace } from '@agentos/workspaces'
import { createTestInvoker } from './p3-invoker.ts'
import { webTask } from './p3-fixtures.ts'

function tempDir(prefix: string) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  return dir
}

test('F01 runner 将 limit/quota/model_paused 归一为不可重试，且不被后续普通错误覆盖', async () => {
  assert.equal(reason('usage_limit_reached'), 'limit')
  assert.equal(reason('quota exceeded'), 'limit')
  assert.equal(reason('model_paused'), 'limit')
  assert.equal(reason('request failed'), 'cli')

  const dir = tempDir('agentos-f01-')
  try {
    const state = await run({
      root: dir,
      cwd: dir,
      prompt: 'limit-then-generic',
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

test('F01 模拟 CLI 覆盖 stderr、通用失败与正常可重试错误', async () => {
  const dir = tempDir('agentos-f01b-')
  try {
    const stderr = await run({
      root: dir,
      cwd: dir,
      prompt: 'stderr-fail',
      role: 'manager',
      fixture: true,
      model: 'flash',
    })
    assert.equal(stderr.status, 'failed')
    assert.equal(stderr.reason, 'network')

    const generic = await run({
      root: dir,
      cwd: dir,
      prompt: 'generic-fail',
      role: 'manager',
      fixture: true,
      model: 'flash',
    })
    assert.equal(generic.status, 'failed')
    assert.equal(generic.reason, 'cli')

    const paused = await run({
      root: dir,
      cwd: dir,
      prompt: 'model-paused',
      role: 'manager',
      fixture: true,
      model: 'flash',
    })
    assert.equal(paused.status, 'paused')
    assert.equal(paused.reason, 'limit')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('F01 额度/暂停错误不升级模型，仅停止流水线', async () => {
  const dir = tempDir('agentos-f01c-')
  try {
    const workspace = createWorkspace(dir, 'limit-pipeline')
    const invoker = createTestInvoker({
      onAttempt: ({ role }) => {
        if (role === 'Manager') {
          throw new RoleExecutionError('Manager', 'paused', 'limit', {
            model: 'flash',
            usage: { input_tokens: 1, output_tokens: 1 },
          })
        }
      },
    })
    const result = await runPipeline({
      workspace,
      task: webTask,
      models: { Manager: 'flash' },
      fallbackModels: { Manager: 'pro' },
      maxAttemptsPerRole: 2,
      invoke: invoker.invoke,
    })
    assert.equal(result.ok, false)
    assert.equal(result.reason, 'quota')
    assert.equal(invoker.calls.length, 1)
    assert.equal(invoker.calls[0].model, 'flash')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('F02 检查点失效后连续中断恢复不得退回轮次', async () => {
  const dir = tempDir('agentos-f02-')
  try {
    const workspace = createWorkspace(dir, 'round-regression')
    // 第一轮：Designer 完成，Developer 中断
    const first = createTestInvoker({
      onAttempt: ({ role }) => {
        if (role === 'Developer') throw new Error('interrupt-1')
      },
    })
    await assert.rejects(
      runPipeline({ workspace, task: webTask, invoke: first.invoke }),
      /interrupt-1/,
    )
    const manifest1 = loadCheckpoint(workspace)!
    assert.deepEqual(
      manifest1.entries.map((e) => e.role),
      ['Manager', 'Researcher', 'Product', 'Designer'],
    )

    // 使 Designer 产物失效，触发第二轮 Designer 重跑
    const designerFile = artifactFile(workspace, 'Designer')
    const designer = JSON.parse(readFileSync(designerFile, 'utf8'))
    designer.layout = designer.layout + '（失效变更）'
    writeFileSync(designerFile, JSON.stringify(designer, null, 2) + '\n')

    // 第二轮：Designer 再次中断，尚未写回 Designer 检查点
    const second = createTestInvoker({
      onAttempt: ({ role }) => {
        if (role === 'Designer') throw new Error('interrupt-2')
      },
    })
    await assert.rejects(
      runPipeline({ workspace, task: webTask, invoke: second.invoke }),
      /interrupt-2/,
    )
    assert.deepEqual(
      loadCheckpoint(workspace)!.entries.map((e) => e.role),
      ['Manager', 'Researcher', 'Product'],
    )

    // 第三次启动应继续第二轮，而不是退回第一轮
    const third = createTestInvoker({
      onAttempt: ({ role }) => {
        if (role === 'Developer') throw new Error('stop-after-designer')
      },
    })
    await assert.rejects(
      runPipeline({ workspace, task: webTask, invoke: third.invoke }),
      /stop-after-designer/,
    )
    const restored = loadCheckpoint(workspace)!
    const designerEntry = restored.entries.find((e) => e.role === 'Designer')!
    assert.equal(designerEntry.round, 2)
    assert.equal(restored.round, 2)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('F03 Worker 心跳按实例隔离：旧实例不得覆盖当前实例', () => {
  const db = openDatabase(':memory:')
  try {
    registerWorkerHeartbeat(db, {
      workerId: 'same',
      instanceId: 'a',
      pid: 111,
      state: 'running',
      startedAt: '2026-12-15T00:00:00.000Z',
      now: '2026-12-15T00:00:01.000Z',
    })
    registerWorkerHeartbeat(db, {
      workerId: 'same',
      instanceId: 'b',
      pid: 222,
      state: 'running',
      startedAt: '2026-12-15T00:00:02.000Z',
      now: '2026-12-15T00:00:03.000Z',
    })
    const current = () => listWorkerHeartbeats(db)[0]
    assert.equal(current().instance_id, 'b')
    assert.equal(current().pid, 222)
    assert.equal(current().state, 'running')

    // 旧实例 A 延迟退出，不能覆盖 B
    assert.equal(
      updateWorkerHeartbeat(db, {
        workerId: 'same',
        instanceId: 'a',
        pid: 111,
        state: 'stopped',
        now: '2026-12-15T00:00:04.000Z',
      }),
      false,
    )
    assert.equal(current().instance_id, 'b')
    assert.equal(current().pid, 222)
    assert.equal(current().state, 'running')

    // 当前实例 B 自己的心跳更新成功
    assert.equal(
      updateWorkerHeartbeat(db, {
        workerId: 'same',
        instanceId: 'b',
        pid: 222,
        state: 'running',
        now: '2026-12-15T00:00:05.000Z',
      }),
      true,
    )

    // 更新实例 C 正常接管
    registerWorkerHeartbeat(db, {
      workerId: 'same',
      instanceId: 'c',
      pid: 333,
      state: 'running',
      startedAt: '2026-12-15T00:00:05.000Z',
      now: '2026-12-15T00:00:06.000Z',
    })
    assert.equal(current().instance_id, 'c')
    assert.equal(current().pid, 333)
  } finally {
    db.close()
  }
})

test('F04 运行级事件与产物必须绑定有效运行身份，任务级事件保留', () => {
  const db = openDatabase(':memory:')
  try {
    const { task } = createTask(db, {
      platform: 'test',
      competitionSlug: 'f04',
      title: 'F04',
    })
    const t0 = new Date('2026-12-15T00:00:00.000Z')
    const claimed = claimNext(db, { workerId: 'w', leaseMs: 1000, now: t0 })!

    // 任务级事件允许无 runId
    appendEvent(db, { taskId: task.id, kind: 'task.note', payload: { n: 1 } })

    // 运行级事件省略 runId 被拒绝
    assert.throws(
      () => appendEvent(db, { taskId: task.id, kind: 'executor.result', payload: {} }),
      /requires runId/,
    )
    assert.throws(
      () => appendEvent(db, { taskId: task.id, kind: 'result', payload: {} }),
      /requires runId/,
    )

    // 运行级产物省略 runId 被拒绝
    assert.throws(
      () =>
        recordArtifact(db, {
          taskId: task.id,
          kind: 'summary',
          path: 'out.json',
          sha256: 'a'.repeat(64),
        }),
      /requires runId/,
    )

    // 错误任务绑定被拒绝
    assert.throws(
      () =>
        appendEvent(db, {
          taskId: 'wrong-task',
          runId: claimed.run.id,
          kind: 'executor.result',
          payload: {},
        }),
      /stale or expired run/,
    )

    // 合法运行级写入
    appendEvent(db, {
      taskId: task.id,
      runId: claimed.run.id,
      kind: 'executor.result',
      payload: { ok: true },
      now: t0,
    })
    recordArtifact(db, {
      taskId: task.id,
      runId: claimed.run.id,
      kind: 'summary',
      path: 'ok.json',
      sha256: 'c'.repeat(64),
      now: t0,
    })

    // 过期租约回收后，旧运行身份写入被拒绝；同名接管后新运行可写入
    reclaimExpiredLeases(db, { now: new Date(t0.getTime() + 2000) })
    assert.throws(
      () =>
        appendEvent(db, {
          taskId: task.id,
          runId: claimed.run.id,
          kind: 'executor.result',
          payload: {},
        }),
      /stale or expired run/,
    )
    const successor = claimNext(db, {
      workerId: 'w',
      leaseMs: 60000,
      now: new Date(t0.getTime() + 2100),
    })!
    appendEvent(db, {
      taskId: task.id,
      runId: successor.run.id,
      kind: 'executor.result',
      payload: { winner: true },
          now: new Date(t0.getTime() + 2100),
    })
    const kinds = listEvents(db, task.id).map((e) => e.kind)
    assert.ok(kinds.includes('task.note'))
    assert.ok(kinds.includes('executor.result'))
    assert.ok(kinds.includes('task.queued'))
  } finally {
    db.close()
  }
})
