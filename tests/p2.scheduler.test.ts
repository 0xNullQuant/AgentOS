import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import {
  createTask,
  getTask,
  listEvents,
  listRuns,
  listTasks,
  listTransitions,
  openDatabase,
} from '@agentos/db'
import { TaskScheduler } from '@agentos/engine'

const FIXTURE = join(process.cwd(), 'tests/fixtures/p2-worker-child.mjs')

function dbPath() {
  return join(mkdtempSync(join(tmpdir(), 'agentos-sched-')), 'agentos.db')
}

function runChild(
  mode: string,
  path: string,
  env: Record<string, string> = {},
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [FIXTURE, mode], {
      cwd: process.cwd(),
      env: { ...process.env, AGENTOS_TEST_DB: path, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8').on('data', (d) => (stdout += d))
    child.stderr.setEncoding('utf8').on('data', (d) => (stderr += d))
    child.once('exit', (code) => resolve({ code, stdout, stderr }))
  })
}

function parseSingleJson(stdout: string) {
  const line = stdout
    .split('\n')
    .map((x) => x.trim())
    .filter(Boolean)
    .at(-1)
  assert.ok(line, `expected JSON line, got: ${stdout}`)
  return JSON.parse(line)
}

test('T11 两个真实进程并发领取同一任务仅一个成功', async () => {
  const path = dbPath()
  const db = openDatabase(path)
  const { task } = createTask(db, {
    platform: 'make.fun',
    competitionSlug: 'race',
    title: 'Race',
  })
  db.close()

  const startAt = String(Date.now() + 500)
  const [a, b] = await Promise.all([
    runChild('claim', path, { AGENTOS_TEST_WORKER: 'w-a', AGENTOS_TEST_START_AT: startAt }),
    runChild('claim', path, { AGENTOS_TEST_WORKER: 'w-b', AGENTOS_TEST_START_AT: startAt }),
  ])
  assert.equal(a.code, 0, a.stderr)
  assert.equal(b.code, 0, b.stderr)
  const results = [parseSingleJson(a.stdout), parseSingleJson(b.stdout)]
  const winners = results.filter((r) => r.claimed !== null)
  const losers = results.filter((r) => r.claimed === null)
  assert.equal(winners.length, 1)
  assert.equal(losers.length, 1)
  assert.equal(winners[0].claimed.task.id, task.id)

  const check = openDatabase(path)
  try {
    const current = getTask(check, task.id)
    assert.equal(current?.state, 'running')
    assert.equal(current?.attemptCount, 1)
    assert.equal(listRuns(check, task.id).length, 1)
  } finally {
    check.close()
  }
})

test('T11 两个真实进程并发创建同一比赛任务只产生一条记录', async () => {
  const path = dbPath()
  openDatabase(path).close()
  const startAt = String(Date.now() + 400)
  const env = { AGENTOS_TEST_START_AT: startAt, AGENTOS_TEST_SLUG: 'same-comp' }
  const [a, b] = await Promise.all([runChild('create', path, env), runChild('create', path, env)])
  assert.equal(a.code, 0, a.stderr)
  assert.equal(b.code, 0, b.stderr)
  const ra = parseSingleJson(a.stdout)
  const rb = parseSingleJson(b.stdout)
  assert.equal(ra.taskId, rb.taskId)
  assert.equal([ra.created, rb.created].filter(Boolean).length, 1)
  const db = openDatabase(path)
  try {
    assert.equal(listTasks(db).length, 1)
  } finally {
    db.close()
  }
})

test('T11 worker 被强制终止后，租约过期可被新 worker 接管且旧运行标记失败', async () => {
  const path = dbPath()
  const db1 = openDatabase(path)
  const { task } = createTask(db1, {
    platform: 'make.fun',
    competitionSlug: 'takeover',
    title: 'Takeover',
    maxAttempts: 2,
  })
  db1.close()

  const child = spawn(process.execPath, [FIXTURE, 'hold-claim'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      AGENTOS_TEST_DB: path,
      AGENTOS_TEST_WORKER: 'crashed-worker',
      AGENTOS_TEST_LEASE_MS: '300',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stdout = ''
  await new Promise<void>((resolve, reject) => {
    child.stdout.setEncoding('utf8').on('data', (chunk) => {
      stdout += chunk
      if (stdout.includes('\n')) resolve()
    })
    child.once('error', reject)
    setTimeout(() => reject(new Error('child did not claim in time')), 5000).unref()
  })
  const claimed = parseSingleJson(stdout)
  assert.equal(claimed.claimed.task.id, task.id)
  const oldRunId = claimed.claimed.run.id

  child.kill('SIGKILL')
  await new Promise((resolve) => child.once('exit', resolve))
  await pause(50)

  const db2 = openDatabase(path)
  try {
    const takeoverAt = new Date(Date.now() + 1000)
    const scheduler = new TaskScheduler(db2, {
      workerId: 'recovery-worker',
      leaseMs: 60_000,
    })
    const reclaimed = scheduler.reclaimExpired(takeoverAt)
    assert.equal(reclaimed.length, 1)
    assert.equal(reclaimed[0].action, 'requeued')
    const next = scheduler.claim(takeoverAt)
    assert.ok(next)
    assert.equal(next.task.id, task.id)
    assert.equal(next.attempt, 2)
    assert.notEqual(next.run.id, oldRunId)
    const completed = scheduler.complete(next, { recovered: true }, new Date(takeoverAt.getTime() + 1000))
    assert.equal(completed.state, 'completed')

    const runs = listRuns(db2, task.id)
    assert.equal(runs.length, 2)
    assert.equal(runs[0].status, 'failed')
    assert.equal(runs[0].errorCode, 'lease_expired')
    assert.equal(runs[1].status, 'completed')
    const kinds = listEvents(db2, task.id).map((e) => e.kind)
    assert.ok(kinds.includes('task.queued'))
    assert.ok(kinds.includes('task.completed'))
    assert.equal(listTransitions(db2, task.id).length, 5)
  } finally {
    db2.close()
  }
})

test('T11 租约续期有效，租约过期回收有限重试，达到上限明确失败', () => {
  const db = openDatabase(':memory:')
  try {
    const { task } = createTask(db, {
      platform: 'make.fun',
      competitionSlug: 'attempts',
      title: 'Attempts',
      maxAttempts: 2,
    })
    const scheduler = new TaskScheduler(db, { workerId: 'w1', leaseMs: 500 })
    const t0 = new Date('2026-12-14T12:00:00.000Z')
    const first = scheduler.claim(t0)
    assert.ok(first)
    assert.equal(first.attempt, 1)
    assert.equal(scheduler.renew(task.id, new Date(t0.getTime() + 200)), true)

    const other = new TaskScheduler(db, { workerId: 'w2', leaseMs: 500 })
    assert.equal(other.reclaimExpired(new Date(t0.getTime() + 600)).length, 0)
    const reclaimed1 = other.reclaimExpired(new Date(t0.getTime() + 800))
    assert.equal(reclaimed1[0].action, 'requeued')
    const second = other.claim(new Date(t0.getTime() + 900))
    assert.ok(second)
    assert.equal(second.attempt, 2)
    const reclaimed2 = other.reclaimExpired(new Date(t0.getTime() + 3000))
    assert.equal(reclaimed2[0].action, 'failed')
    assert.equal(other.claim(new Date(t0.getTime() + 4000)), null)
    const failed = getTask(db, task.id)!
    assert.equal(failed.state, 'failed')
    assert.equal(failed.failureCode, 'max_attempts')
    assert.equal(failed.attemptCount, 2)
    assert.equal(listRuns(db, task.id).filter((r) => r.status === 'failed').length, 2)
  } finally {
    db.close()
  }
})

test('T11 同一平台活动任务数受限，完成后可继续领取', () => {
  const db = openDatabase(':memory:')
  try {
    const t0 = new Date('2026-12-14T12:00:00.000Z')
    const a = createTask(db, {
      platform: 'make.fun',
      competitionSlug: 'limit-a',
      title: 'A',
      now: t0,
    }).task
    const b = createTask(db, {
      platform: 'make.fun',
      competitionSlug: 'limit-b',
      title: 'B',
      now: new Date(t0.getTime() + 1),
    }).task
    const s1 = new TaskScheduler(db, {
      workerId: 'w1',
      leaseMs: 60_000,
      maxActivePerPlatform: 1,
    })
    const s2 = new TaskScheduler(db, {
      workerId: 'w2',
      leaseMs: 60_000,
      maxActivePerPlatform: 1,
    })
    const first = s1.claim(t0)
    assert.equal(first?.task.id, a.id)
    assert.equal(s2.claim(t0), null)
    s1.complete(first!, { ok: true }, new Date(t0.getTime() + 1000))
    const second = s2.claim(new Date(t0.getTime() + 2000))
    assert.equal(second?.task.id, b.id)
    assert.equal(listTasks(db).filter((t) => t.state === 'running').length, 1)
  } finally {
    db.close()
  }
})
