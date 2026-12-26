import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  appendEvent,
  claimNext,
  finishClaim,
  createTask,
  getTask,
  listArtifacts,
  listEvents,
  listRuns,
  listTransitions,
  openDatabase,
  recordArtifact,
  reclaimExpiredLeases,
  transitionTask,
  upsertCompetition,
  upsertWorkerHeartbeat,
  migrate,
  listWorkerHeartbeats,
} from '@agentos/db'

function dbPath() {
  return join(mkdtempSync(join(tmpdir(), 'agentos-db-')), 'agentos.db')
}

test('T10 SQLite 使用 WAL 与外键，迁移可重复执行', () => {
  const path = dbPath()
  const db = openDatabase(path)
  try {
    const journal = db.prepare('PRAGMA journal_mode').get() as { journal_mode: string }
    const fk = db.prepare('PRAGMA foreign_keys').get() as { foreign_keys: number }
    assert.equal(journal.journal_mode.toLowerCase(), 'wal')
    assert.equal(Number(fk.foreign_keys), 1)
    assert.equal(migrate(db), 0)
    const rows = db.prepare('SELECT version FROM schema_migrations ORDER BY version').all() as {
      version: number
    }[]
    assert.deepEqual(
      rows.map((r) => Number(r.version)),
      [1, 2, 3, 4],
    )
  } finally {
    db.close()
  }
  const reopened = openDatabase(path)
  try {
    assert.equal(migrate(reopened), 0)
  } finally {
    reopened.close()
  }
})

test('T10 比赛、任务、运行、事件、产物可持久化且重启后一致', () => {
  const path = dbPath()
  let db = openDatabase(path)
  const created = createTask(db, {
    platform: 'make.fun',
    competitionSlug: 'comp-a',
    title: 'Competition A',
    maxAttempts: 2,
  })
  const taskId = created.task.id
  assert.equal(created.created, true)
  upsertCompetition(db, {
    platform: 'make.fun',
    slug: 'comp-a',
    title: 'Competition A',
    status: 'open',
    feeStatus: 'free',
    dataFetchedAt: '2026-12-14T12:00:00.000Z',
    eligibilityVerdict: 'eligible',
  })
  const claimed = claimNext(db, {
    workerId: 'worker-1',
    leaseMs: 60_000,
    now: '2026-12-14T12:00:00.000Z',
  })
  assert.ok(claimed)
  appendEvent(db, {
    taskId,
    now: claimed.run.startedAt,
    runId: claimed.run.id,
    kind: 'executor.stdout',
    payload: { line: 'hello' },
  })
  const artifact = recordArtifact(db, {
    taskId,
    now: claimed.run.startedAt,
    runId: claimed.run.id,
    kind: 'commit',
    path: 'repo/index.html',
    sha256: 'a'.repeat(64),
    commitSha: 'b'.repeat(40),
    sizeBytes: 123,
  })
  assert.equal(artifact.path, 'repo/index.html')
  const finished = finishClaim(
    db,
    { taskId, runId: claimed.run.id, attempt: claimed.attempt, workerId: 'worker-1' },
    claimed.run.startedAt,
    { to: 'completed', result: { commit: artifact.commitSha } },
  )
  assert.equal(finished.state, 'completed')
  upsertWorkerHeartbeat(db, { workerId: 'worker-1', pid: 123, state: 'idle' })
  db.close()

  db = openDatabase(path)
  try {
    const task = getTask(db, taskId)
    assert.equal(task?.state, 'completed')
    assert.equal(task?.attemptCount, 1)
    assert.equal(task?.resultJson, `{"commit":"${'b'.repeat(40)}"}`)
    assert.equal(listRuns(db, taskId)[0].status, 'completed')
    assert.equal(listEvents(db, taskId).length, 5)
    assert.equal(listArtifacts(db, taskId).length, 1)
    assert.equal(listTransitions(db, taskId).length, 3)
    assert.equal(listWorkerHeartbeats(db)[0].worker_id, 'worker-1')
  } finally {
    db.close()
  }
})

test('T10 外键拒绝孤儿运行/事件/产物', () => {
  const db = openDatabase(':memory:')
  try {
    assert.throws(() => appendEvent(db, { taskId: 'missing', kind: 'x' }), /FOREIGN KEY|constraint/i)
    assert.throws(
      () =>
        recordArtifact(db, {
          taskId: 'missing',
          kind: 'commit',
          path: 'a',
          sha256: 'a'.repeat(64),
        }),
      /requires runId/i,
    )
    // FK 约束直接校验：孤儿 task_id 即使 run_id 为 NULL 也不得入表
    assert.throws(
      () =>
        db
          .prepare(
            'INSERT INTO artifacts(task_id, run_id, kind, path, sha256, created_at) VALUES (?, ?, ?, ?, ?, ?)',
          )
          .run('missing', null, 'commit', 'a', 'a'.repeat(64), '2026-12-15T00:00:00.000Z'),
      /FOREIGN KEY|constraint/i,
    )
  } finally {
    db.close()
  }
})

test('T10 重复创建同一比赛任务返回同一记录，不重复入库', () => {
  const db = openDatabase(':memory:')
  try {
    const first = createTask(db, { platform: 'make.fun', competitionSlug: 'dup', title: 'Dup' })
    const second = createTask(db, { platform: 'make.fun', competitionSlug: 'dup', title: 'Dup 2' })
    assert.equal(first.created, true)
    assert.equal(second.created, false)
    assert.equal(second.task.id, first.task.id)
    assert.equal(second.task.title, 'Dup')
    const count = db.prepare('SELECT COUNT(*) AS c FROM tasks').get() as { c: number }
    assert.equal(Number(count.c), 1)
  } finally {
    db.close()
  }
})

test('T10 非法状态转换与终态覆盖被拒绝', () => {
  const db = openDatabase(':memory:')
  try {
    const { task } = createTask(db, { platform: 'make.fun', competitionSlug: 'state', title: 'State' })
    assert.throws(() => transitionTask(db, { taskId: task.id, to: 'completed' }), /invalid task transition/)
    const claimed = claimNext(db, {
      workerId: 'w1',
      leaseMs: 60_000,
      now: '2026-12-14T12:00:00.000Z',
    })!
    assert.throws(
      () =>
        transitionTask(db, {
          taskId: task.id,
          to: 'completed',
          leaseOwner: 'other-worker',
          result: { commit: 'x' },
        }),
      /lease owner mismatch/,
    )
    const completed = finishClaim(
      db,
      { taskId: task.id, runId: claimed.run.id, attempt: claimed.attempt, workerId: 'w1' },
      claimed.run.startedAt,
      { to: 'completed', result: { commit: 'abc' } },
    )
    assert.equal(completed.state, 'completed')
    assert.equal(completed.resultSha256?.length, 64)
    assert.throws(
      () =>
        transitionTask(db, {
          taskId: task.id,
          to: 'completed',
          leaseOwner: 'w1',
          result: { commit: 'overwritten' },
        }),
      /invalid task transition/,
    )
    assert.throws(
      () => db.prepare("UPDATE tasks SET result_json = '{}' WHERE id = ?").run(task.id),
      /terminal task is immutable/,
    )
    assert.equal(getTask(db, task.id)?.resultJson, '{"commit":"abc"}')
    assert.equal(getTask(db, task.id)?.leaseOwner, null)
    assert.ok(listRuns(db, task.id).length === 1)
  } finally {
    db.close()
  }
})

test('T10 事件与状态历史追加写入，不允许改写', () => {
  const db = openDatabase(':memory:')
  try {
    const { task } = createTask(db, { platform: 'make.fun', competitionSlug: 'events', title: 'Events' })
    appendEvent(db, { taskId: task.id, kind: 'note', payload: { n: 1 } })
    const events = listEvents(db, task.id)
    assert.deepEqual(
      events.map((e) => e.seq),
      [1, 2],
    )
    assert.throws(
      () => db.prepare('UPDATE events SET kind = ? WHERE id = ?').run('changed', events[0].id),
      /append-only/,
    )
    assert.throws(
      () => db.prepare('UPDATE task_transitions SET reason = ? WHERE task_id = ?').run('x', task.id),
      /append-only/,
    )
  } finally {
    db.close()
  }
})

test('T10 租约过期回收与运行记录保持一致', () => {
  const db = openDatabase(':memory:')
  try {
    const { task } = createTask(db, {
      platform: 'make.fun',
      competitionSlug: 'lease',
      title: 'Lease',
      maxAttempts: 2,
    })
    claimNext(db, { workerId: 'w1', leaseMs: 1000, now: '2026-12-14T12:00:00.000Z' })
    const actions = reclaimExpiredLeases(db, { now: '2026-12-14T12:00:02.000Z' })
    assert.equal(actions.length, 1)
    assert.equal(actions[0].action, 'requeued')
    const runs = listRuns(db, task.id)
    assert.equal(runs.length, 1)
    assert.equal(runs[0].status, 'failed')
    assert.equal(runs[0].errorCode, 'lease_expired')
    assert.equal(getTask(db, task.id)?.state, 'queued')
  } finally {
    db.close()
  }
})
