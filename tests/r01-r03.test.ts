import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  createTask,
  openDatabase,
  listRuns,
  getTask,
  listEvents,
  appendEvent,
  recordArtifact,
  listArtifacts,
} from '@agentos/db'
import { TaskScheduler } from '@agentos/engine'
import { createWorkspace } from '@agentos/workspaces'
import { runPipeline, RoleExecutionError, loadCheckpoint } from '@agentos/roles'
import { webTask } from './p3-fixtures.ts'
import { createTestInvoker } from './p3-invoker.ts'

function fixture(t: import('node:test').TestContext, maxAttempts = 2) {
  const db = openDatabase(':memory:')
  t.after(() => db.close())
  const { task } = createTask(db, {
    platform: 'test',
    competitionSlug: 'fixture',
    title: 'demo',
    maxAttempts,
  })
  const s = new TaskScheduler(db, { workerId: 'same', leaseMs: 1000, now: () => new Date(0) })
  return { db, s, id: task.id }
}

for (const action of ['complete', 'fail', 'release'] as const) {
  test('R01 rollback ' + action, (t) => {
    const { s, db, id } = fixture(t)
    const c = s.claim()!
    const before = listEvents(db, id)
    db.exec(
      'CREATE TRIGGER stop BEFORE UPDATE ON ' +
        (action === 'release' ? 'tasks' : 'runs') +
        " BEGIN SELECT RAISE(ABORT,'fault'); END",
    )
    assert.throws(
      () =>
        action === 'complete'
          ? s.complete(c, {})
          : action === 'fail'
            ? s.fail(c, { failureCode: 'bad', error: 'bad' })
            : s.release(c),
      /fault/,
    )
    assert.equal(getTask(db, id)?.state, 'running')
    assert.equal(listRuns(db, id)[0].status, 'running')
    assert.deepEqual(listEvents(db, id), before)
  })
}
test('R01 only claim can enter running', (t) => {
  const { s, id } = fixture(t)
  assert.throws(() => s.transition(id, 'running'))
})
test('R01 cancel closes run', (t) => {
  const { s, db, id } = fixture(t)
  const c = s.claim()!
  s.transition(id, 'cancelled')
  assert.equal(listRuns(db, id)[0].status, 'cancelled')
  assert.throws(() => s.complete(c, {}))
})
test('R03 manual resume at attempt limit grants only one new claim', (t) => {
  const { s, db, id } = fixture(t, 1)
  s.claim()
  s.transition(id, 'paused')
  assert.equal(listRuns(db, id)[0].status, 'paused')
  s.transition(id, 'queued')
  const next = s.claim()!
  assert.equal(next.attempt, 2)
  assert.equal(s.release(next).state, 'failed')
})
test('R02 expired leases cannot renew or publish', (t) => {
  const { s, id } = fixture(t)
  const c = s.claim()!
  assert.equal(s.renew(c, new Date(1000)), false)
  assert.throws(() => s.complete(c, {}, new Date(1001)))
  assert.equal(c.task.id, id)
})
test('R02 delayed same-name worker cannot touch successor', (t) => {
  const { s, db, id } = fixture(t)
  const old = s.claim()!
  const now = new Date(1001)
  s.reclaimExpired(now)
  const next = s.claim(now)!
  assert.throws(() => s.complete(old, {}, now))
  assert.throws(() => s.fail(old, { failureCode: 'late', error: 'late' }, now))
  assert.throws(() => s.release(old, 'late', now))
  assert.equal(s.renew(old, now), false)
  assert.equal(s.renew(next, now), true)
  assert.deepEqual(
    listRuns(db, id).map((r) => r.status),
    ['failed', 'running'],
  )
  assert.equal(s.complete(next, { winner: true }, now).state, 'completed')
})
test('R02 stale events and artifacts refused', (t) => {
  const { s, db, id } = fixture(t)
  const c = s.claim()!
  s.reclaimExpired(new Date(1000))
  s.claim(new Date(1001))
  const input = { taskId: id, runId: c.run.id, kind: 'result', now: new Date(1002) }
  assert.throws(() => appendEvent(db, input))
  assert.throws(() => recordArtifact(db, { ...input, path: 'late', sha256: 'a'.repeat(64) }))
  assert.equal(listArtifacts(db, id).length, 0)
})
function setup(t: import('node:test').TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'round1-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return createWorkspace(dir, 'demo')
}
test('R03 deadline checked before retry', async (t) => {
  const workspace = setup(t)
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const mock = createTestInvoker({
    onAttempt: ({ role }) => {
      now += 5000
      throw new RoleExecutionError(role, 'failed', 'timeout')
    },
  })
  const result = await runPipeline({
    workspace,
    task: webTask,
    deadline: new Date(now + 2000).toISOString(),
    minRemainingMs: 0,
    invoke: mock.invoke,
  })
  assert.equal(result.reason, 'deadline_passed')
  assert.equal(mock.calls.length, 1)
})
test('R03 quota pauses without escalation', async (t) => {
  const workspace = setup(t)
  const mock = createTestInvoker({
    onAttempt: ({ role }) => {
      throw new RoleExecutionError(role, 'paused', 'quota')
    },
  })
  const result = await runPipeline({ workspace, task: webTask, invoke: mock.invoke })
  assert.equal(result.reason, 'quota')
  assert.equal(mock.calls.length, 1)
})
test('R03 late response after cancellation is not a checkpoint', async (t) => {
  const workspace = setup(t)
  const ctrl = new AbortController()
  const mock = createTestInvoker({ onAttempt: () => ctrl.abort() })
  await assert.rejects(runPipeline({ workspace, task: webTask, invoke: mock.invoke, signal: ctrl.signal }))
  assert.equal(loadCheckpoint(workspace)?.entries.length, 0)
})

test('R01 publication, events and task roll back together', (t) => {
  const { db, s, id } = fixture(t)
  const c = s.claim()!
  db.exec("CREATE TRIGGER broken AFTER UPDATE ON runs BEGIN SELECT RAISE(ABORT,'cut'); END")
  assert.throws(
    () =>
      s.complete(c, { ok: true }, undefined, {
        event: { kind: 'p3.result', payload: {} },
        artifact: { path: 'outputs/ok', sha256: '0'.repeat(64), kind: 'summary', sizeBytes: 2 },
      }),
    /cut/,
  )
  assert.equal(listArtifacts(db, id).length, 0)
  assert.equal(
    listEvents(db, id).some((e) => e.kind === 'p3.result'),
    false,
  )
  assert.equal(listRuns(db, id)[0].status, 'running')
})
test('R02 same ID takeover while a P3 role is in flight cannot overwrite checkpoint', async (t) => {
  const workspace = setup(t)
  const { s, db, id } = fixture(t)
  const old = s.claim()!
  const mock = createTestInvoker({
    onAttempt: () => {
      s.reclaimExpired(new Date(1001))
      const next = s.claim(new Date(1002))!
      assert.equal(next.attempt, 2)
    },
  })
  await assert.rejects(
    runPipeline({ workspace, task: webTask, invoke: mock.invoke, guard: (fn) => s.guarded(old, fn) }),
    /stale/,
  )
  assert.equal(loadCheckpoint(workspace)?.entries.length, 0)
  assert.equal(loadCheckpoint(workspace)?.attempts.length, 0)
  assert.deepEqual(
    listRuns(db, id).map((x) => x.status),
    ['failed', 'running'],
  )
})
test('R03 restart after rework truncation keeps next round and upstream prefix', async (t) => {
  const workspace = setup(t)
  const { truncateFrom } = await import('@agentos/roles')
  const stop = createTestInvoker({
    onAttempt: ({ role }) => {
      if (role === 'Developer') throw Error('simulated stop')
    },
  })
  await assert.rejects(runPipeline({ workspace, task: webTask, invoke: stop.invoke }), /simulated stop/)
  const manifest = loadCheckpoint(workspace)!
  const design = manifest.entries[3]
  truncateFrom(workspace, manifest, 3, {
    round: 2,
    owner: 'Designer',
    ownerArtifactSha256: design.artifactSha256,
    summary: 'repair',
    blockers: [],
    failedTests: [],
  })
  const resume = createTestInvoker({
    onAttempt: ({ role }) => {
      if (role === 'Developer') throw Error('end')
    },
  })
  await assert.rejects(runPipeline({ workspace, task: webTask, invoke: resume.invoke }), /end/)
  assert.deepEqual(
    resume.calls.map((c) => c.role),
    ['Designer', 'Developer'],
  )
  const restored = loadCheckpoint(workspace)!
  assert.equal(restored.entries[3].round, 2)
  assert.equal(restored.history.length, 1)
  assert.equal(restored.rework.length, 1)
  assert.equal(restored.attempts.at(-1)?.round, 2)
})
