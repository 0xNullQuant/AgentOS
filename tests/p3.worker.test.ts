import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createTask, getTask, listEvents, openDatabase } from '@agentos/db'
import { webTask } from './p3-fixtures.ts'

const WORKER = join(process.cwd(), 'apps/worker/src/worker.ts')

function setup() {
  const base = mkdtempSync(join(tmpdir(), 'agentos-p3-worker-'))
  return {
    base,
    dbPath: join(base, 'agentos.db'),
    workspaces: join(base, 'workspaces'),
  }
}

function runWorkerOnce(env: Record<string, string>) {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
    const child = spawn(process.execPath, [WORKER, '--once'], {
      cwd: process.cwd(),
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8').on('data', (d) => (stdout += d))
    child.stderr.setEncoding('utf8').on('data', (d) => (stderr += d))
    const timer = setTimeout(() => child.kill('SIGKILL'), 20_000)
    child.once('exit', (code) => {
      clearTimeout(timer)
      resolve({ code, stdout, stderr })
    })
  })
}

test('T15/T19 worker 识别 p3 payload 并在不支持的任务类型上明确失败', async () => {
  const { base, dbPath, workspaces } = setup()
  try {
    const db = openDatabase(dbPath)
    const { task } = createTask(db, {
      platform: 'make.fun',
      competitionSlug: 'p3-algorithm-unsupported',
      title: 'P3 Unsupported',
      maxAttempts: 2,
      payload: {
        type: 'p3',
        task: {
          kind: 'algorithm',
          title: 'Algo',
          goal: 'x',
          constraints: ['x'],
          sources: [],
          requirements: [],
        },
      },
    })
    db.close()

    const result = await runWorkerOnce({
      AGENTOS_DB_PATH: dbPath,
      AGENTOS_WORKSPACES_DIR: workspaces,
      AGENTOS_WORKER_ID: 'p3-worker',
    })
    assert.equal(result.code, 0, result.stderr)
    const check = openDatabase(dbPath)
    try {
      const current = getTask(check, task.id)!
      assert.equal(current.state, 'failed')
      assert.equal(current.failureCode, 'execution_input_invalid')
      const kinds = listEvents(check, task.id).map((e) => e.kind)
      assert.ok(kinds.includes('executor.rejected'))
      assert.ok(!kinds.includes('p3.started'))
    } finally {
      check.close()
    }
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('T14 worker 在 p3 缺少任务规格时立即失败', async () => {
  const { base, dbPath, workspaces } = setup()
  try {
    const db = openDatabase(dbPath)
    const { task } = createTask(db, {
      platform: 'make.fun',
      competitionSlug: 'p3-no-task',
      title: 'P3 No Task',
      maxAttempts: 2,
      payload: { type: 'p3' },
    })
    db.close()
    const result = await runWorkerOnce({
      AGENTOS_DB_PATH: dbPath,
      AGENTOS_WORKSPACES_DIR: workspaces,
      AGENTOS_WORKER_ID: 'p3-worker-nospec',
    })
    assert.equal(result.code, 0, result.stderr)
    const check = openDatabase(dbPath)
    try {
      assert.equal(getTask(check, task.id)?.failureCode, 'execution_spec_missing')
    } finally {
      check.close()
    }
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('T19 worker 在 P3 流水线未通过时不会把任务标记为 completed', async () => {
  const { base, dbPath, workspaces } = setup()
  try {
    const db = openDatabase(dbPath)
    const { task } = createTask(db, {
      platform: 'make.fun',
      competitionSlug: 'p3-deadline',
      title: 'P3 Deadline',
      maxAttempts: 2,
      payload: {
        type: 'p3',
        task: webTask,
        deadline: '2020-01-01T00:00:00.000Z',
      },
    })
    db.close()
    const result = await runWorkerOnce({
      AGENTOS_DB_PATH: dbPath,
      AGENTOS_WORKSPACES_DIR: workspaces,
      AGENTOS_WORKER_ID: 'p3-worker-deadline',
    })
    assert.equal(result.code, 0, result.stderr)
    const check = openDatabase(dbPath)
    try {
      const current = getTask(check, task.id)!
      assert.equal(current.state, 'failed')
      assert.equal(current.failureCode, 'deadline_passed')
      const kinds = listEvents(check, task.id).map((e) => e.kind)
      assert.ok(kinds.includes('p3.result'))
    } finally {
      check.close()
    }
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('R03 competition cutoff overrides a later payload deadline and pauses before any model call', async () => {
  const { base, dbPath, workspaces } = setup()
  const db = openDatabase(dbPath)
  const { upsertCompetition, listRuns, listArtifacts } = await import('@agentos/db')
  try {
    const deadline = new Date(Date.now() + 90_000).toISOString()
    upsertCompetition(db, {
      platform: 'local',
      slug: 'near',
      title: 'near',
      deadline,
      status: 'open',
      feeStatus: 'free',
      dataFetchedAt: new Date().toISOString(),
      eligibilityVerdict: 'eligible',
    })
    const { task } = createTask(db, {
      platform: 'local',
      competitionSlug: 'near',
      title: 'near',
      payload: { type: 'p3', task: webTask, deadline: new Date(Date.now() + 600_000).toISOString() },
    })
    const result = await runWorkerOnce({
      AGENTOS_DB_PATH: dbPath,
      AGENTOS_WORKSPACES_DIR: workspaces,
      PATH: '/usr/bin:/bin',
    })
    assert.equal(result.code, 0, result.stderr)
    assert.equal(getTask(db, task.id)?.state, 'paused')
    assert.equal(getTask(db, task.id)?.failureCode, 'deadline_near')
    assert.equal(listRuns(db, task.id)[0].status, 'paused')
    assert.equal(
      listEvents(db, task.id).some((e) => e.kind === 'role.started'),
      false,
    )
    assert.equal(listArtifacts(db, task.id).length, 1)
  } finally {
    db.close()
    rmSync(base, { recursive: true, force: true })
  }
})
