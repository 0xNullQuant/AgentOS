import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { globSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { createTask, getTask, listArtifacts, listEvents, listRuns, openDatabase } from '@agentos/db'

const WORKER = join(process.cwd(), 'apps/worker/src/worker.ts')
const FIXTURE = join(process.cwd(), 'tests/fixtures/p2-exec-fixture.mjs')

// Grant only the exact fixture invocation in this worker's temporary queue.
function fixtureRule(scope: string, mode: string, pidFile?: string, input?: string) {
  return JSON.stringify([{
    source: 'competition', scope, command: process.execPath, readScript: FIXTURE, allowFork: !!pidFile,
    args: pidFile ? [FIXTURE, mode, pidFile] : [FIXTURE, mode], input,
  }])
}

function pidPath(root: string, name: string) {
  if (!existsSync(root)) return ''
  const found = globSync('*/attempts/*/repo/' + name, { cwd: root })[0]
  return found ? join(root, found) : ''
}

function setup() {
  const base = mkdtempSync(join(tmpdir(), 'agentos-worker-'))
  return {
    base,
    dbPath: join(base, 'agentos.db'),
    workspaces: join(base, 'workspaces'),
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code !== 'ESRCH'
  }
}

async function waitDead(pids: number[], timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (pids.every((pid) => !isAlive(pid))) return
    await pause(50)
  }
  assert.deepEqual(pids.filter(isAlive), [])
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

test('T13 worker 领取任务后在独立工作空间执行 CLI 并记录事件、产物与完成态', async () => {
  const { base, dbPath, workspaces } = setup()
  try {
    const db = openDatabase(dbPath)
    const { task } = createTask(db, {
      platform: 'make.fun',
      competitionSlug: 'worker-success',
      title: 'Worker Success',
      maxAttempts: 2,
      payload: {
        command: process.execPath,
        args: [FIXTURE, 'echo-input'],
        input: 'worker-input',
        timeoutMs: 5000,
      },
    })
    db.close()

    const result = await runWorkerOnce({
      AGENTOS_DB_PATH: dbPath,
      AGENTOS_WORKSPACES_DIR: workspaces,
      AGENTOS_WORKER_ID: 'worker-e2e',
      AGENTOS_LEGACY_CLI_ALLOWLIST: fixtureRule('make.fun', 'echo-input', undefined, 'worker-input'),
    })
    assert.equal(result.code, 0, result.stderr)

    const check = openDatabase(dbPath)
    try {
      const current = getTask(check, task.id)!
      assert.equal(current.state, 'completed')
      const payload = JSON.parse(current.resultJson!)
      assert.equal(payload.status, 'completed')
      assert.equal(payload.exitCode, 0)
      assert.equal(payload.workspace, task.id)
      const runs = listRuns(check, task.id)
      assert.equal(runs.length, 1)
      assert.equal(runs[0].status, 'completed')
      assert.equal(payload.repository, `attempts/${runs[0].id}/repo`)
      assert.ok(existsSync(join(workspaces, task.id, payload.repository, '.git')))
      const artifacts = listArtifacts(check, task.id)
      assert.equal(artifacts.length, 1)
      assert.equal(artifacts[0].path, 'outputs/execution-1.json')
      const kinds = listEvents(check, task.id).map((e) => e.kind)
      assert.ok(kinds.includes('task.claimed'))
      assert.ok(kinds.includes('executor.process.started'))
      assert.ok(kinds.includes('executor.jsonl'))
      assert.ok(kinds.includes('executor.result'))
      assert.ok(kinds.includes('task.completed'))
      assert.equal(existsSync(join(workspaces, task.id, 'repo', '.git')), true)
      const summary = JSON.parse(
        readFileSync(join(workspaces, task.id, 'outputs', 'execution-1.json'), 'utf8'),
      )
      assert.equal(summary.status, 'completed')
    } finally {
      check.close()
    }
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('T13 worker 将执行超时记为明确失败，不进入无限重试', async () => {
  const { base, dbPath, workspaces } = setup()
  try {
    const pidFile = 'pids.json'
    const db = openDatabase(dbPath)
    const { task } = createTask(db, {
      platform: 'make.fun',
      competitionSlug: 'worker-timeout',
      title: 'Worker Timeout',
      maxAttempts: 3,
      payload: {
        command: process.execPath,
        args: [FIXTURE, 'hang-tree', pidFile],
        timeoutMs: 8000,
        killGraceMs: 100,
      },
    })
    db.close()

    const result = await runWorkerOnce({
      AGENTOS_DB_PATH: dbPath,
      AGENTOS_WORKSPACES_DIR: workspaces,
      AGENTOS_WORKER_ID: 'worker-timeout',
      AGENTOS_LEGACY_CLI_ALLOWLIST: fixtureRule('make.fun', 'hang-tree', pidFile),
    })
    assert.equal(result.code, 0, result.stderr)
    const check = openDatabase(dbPath)
    try {
      const current = getTask(check, task.id)!
      assert.equal(current.state, 'failed')
      assert.equal(current.failureCode, 'executor_timeout')
      assert.equal(current.attemptCount, 1)
      assert.equal(listRuns(check, task.id)[0].status, 'timeout')
    } finally {
      check.close()
    }
    const pids = JSON.parse(readFileSync(pidPath(workspaces, pidFile), 'utf8')) as { parent: number; child: number }
    await waitDead([pids.parent, pids.child])
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('T13 worker 优雅停止会中止执行、清理进程树并将任务释放回队列', async () => {
  const { base, dbPath, workspaces } = setup()
  try {
    const pidFile = 'pids.json'
    const db = openDatabase(dbPath)
    const { task } = createTask(db, {
      platform: 'make.fun',
      competitionSlug: 'worker-shutdown',
      title: 'Worker Shutdown',
      maxAttempts: 2,
      payload: {
        command: process.execPath,
        args: [FIXTURE, 'hang-tree', pidFile],
        timeoutMs: 10_000,
        killGraceMs: 100,
      },
    })
    db.close()

    const child = spawn(process.execPath, [WORKER], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        AGENTOS_DB_PATH: dbPath,
        AGENTOS_WORKSPACES_DIR: workspaces,
        AGENTOS_WORKER_ID: 'worker-shutdown',
        AGENTOS_LEGACY_CLI_ALLOWLIST: fixtureRule('make.fun', 'hang-tree', pidFile),
        AGENTOS_WORKER_POLL_MS: '100',
        AGENTOS_WORKER_LEASE_MS: '5000',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stderr = ''
    child.stderr.setEncoding('utf8').on('data', (d) => (stderr += d))

    const deadline = Date.now() + 5000
    while (Date.now() < deadline) {
      if (existsSync(pidPath(workspaces, pidFile))) {
        const check = openDatabase(dbPath)
        const current = getTask(check, task.id)
        check.close()
        if (current?.state === 'running') break
      }
      await pause(50)
    }
    assert.equal(existsSync(pidPath(workspaces, pidFile)), true, `worker did not start fixture: ${stderr}`)
    child.kill('SIGTERM')
    const exit = await new Promise<number | null>((resolve) => child.once('exit', resolve))
    assert.equal(exit, 0, stderr)

    const check = openDatabase(dbPath)
    try {
      const current = getTask(check, task.id)!
      assert.equal(current.state, 'queued')
      assert.equal(current.attemptCount, 1)
      assert.equal(current.leaseOwner, null)
      const runs = listRuns(check, task.id)
      assert.equal(runs[0].status, 'cancelled')
      assert.equal(runs[0].errorCode, 'worker_shutdown')
    } finally {
      check.close()
    }
    const pids = JSON.parse(readFileSync(pidPath(workspaces, pidFile), 'utf8')) as { parent: number; child: number }
    await waitDead([pids.parent, pids.child])
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('T13 缺少执行规格时明确失败而不重试', async () => {
  const { base, dbPath, workspaces } = setup()
  try {
    const db = openDatabase(dbPath)
    const { task } = createTask(db, {
      platform: 'make.fun',
      competitionSlug: 'worker-no-spec',
      title: 'No Spec',
      maxAttempts: 3,
    })
    db.close()
    const result = await runWorkerOnce({
      AGENTOS_DB_PATH: dbPath,
      AGENTOS_WORKSPACES_DIR: workspaces,
      AGENTOS_WORKER_ID: 'worker-nospec',
    })
    assert.equal(result.code, 0, result.stderr)
    const check = openDatabase(dbPath)
    try {
      const current = getTask(check, task.id)!
      assert.equal(current.state, 'failed')
      assert.equal(current.failureCode, 'execution_spec_missing')
      assert.equal(current.attemptCount, 1)
    } finally {
      check.close()
    }
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

for (const mode of ['cancel', 'takeover'] as const) {
  test('R02/R03 live process tree ' + mode, { timeout: 25000 }, async () => {
    const { base, dbPath, workspaces } = setup()
    const db = openDatabase(dbPath)
    const { TaskScheduler } = await import('@agentos/engine')
    const s = new TaskScheduler(db, { workerId: 'reuse', leaseMs: 30000 })
    const pidFile = 'tree.json'
    const { task } = createTask(db, {
      platform: 'test',
      competitionSlug: mode,
      title: mode,
      maxAttempts: 2,
      payload: {
        command: process.execPath,
        args: [FIXTURE, 'hang-tree', pidFile],
        timeoutMs: 14000,
        killGraceMs: 100,
      },
    })
    const child = spawn(process.execPath, [WORKER, '--once'], {
      env: {
        ...process.env,
        AGENTOS_DB_PATH: dbPath,
        AGENTOS_WORKER_ID: 'reuse',
        AGENTOS_LEGACY_CLI_ALLOWLIST: fixtureRule('test', 'hang-tree', pidFile),
        AGENTOS_WORKSPACES_DIR: workspaces,
        AGENTOS_WORKER_LEASE_MS: '2500',
      },
      stdio: 'ignore',
    })
    const done = new Promise((resolve) => child.once('exit', resolve))
    try {
      for (let i = 0; i < 120 && !existsSync(pidPath(workspaces, pidFile)); i++) await pause(50)
      const pids = JSON.parse(readFileSync(pidPath(workspaces, pidFile), 'utf8'))
      if (mode === 'cancel') s.transition(task.id, 'cancelled')
      else {
        child.kill('SIGSTOP')
        await pause(2850)
        assert.equal(s.reclaimExpired().length, 1)
        const next = s.claim()!
        assert.equal(next.attempt, 2)
        child.kill('SIGCONT')
      }
      assert.equal(await done, 0)
      await waitDead([pids.parent, pids.child])
      assert.equal(listArtifacts(db, task.id).length, 0)
      assert.equal(
        listEvents(db, task.id).some((e) => e.kind === 'executor.result'),
        false,
      )
      assert.equal(getTask(db, task.id)?.state, mode === 'cancel' ? 'cancelled' : 'running')
      assert.deepEqual(
        listRuns(db, task.id).map((r) => r.status),
        mode === 'cancel' ? ['cancelled'] : ['failed', 'running'],
      )
    } finally {
      if (child.exitCode === null) {
        child.kill('SIGCONT')
        child.kill('SIGTERM')
        await done
      }
      db.close()
      rmSync(base, { recursive: true, force: true })
    }
  })
}
