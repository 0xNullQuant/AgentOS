import { createHash } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { join, resolve } from 'node:path'
import { runCli } from '@agentos/codex'
import {
  appendEvent,
  getTask,
  openDatabase,
  recordArtifact,
  upsertWorkerHeartbeat,
  type ClaimedTask,
} from '@agentos/db'
import { TaskScheduler } from '@agentos/engine'
import { loadCheckpoint, runPipeline, summarizeCost, type TaskSpec } from '@agentos/roles'
import { PACKAGE_VERSION, SERVICE_NAME, nowIso } from '@agentos/shared'
import { createWorkspace } from '@agentos/workspaces'

type ExecutionSpec = {
  command: string
  args?: string[]
  input?: string
  timeoutMs?: number
  killGraceMs?: number
  env?: Record<string, string>
}

const root = process.env.AGENTOS_ROOT || resolve(import.meta.dirname, '../../..')
const dbPath = process.env.AGENTOS_DB_PATH || resolve(root, 'data/agentos.db')
const workspacesRoot = process.env.AGENTOS_WORKSPACES_DIR || resolve(root, 'workspaces')
const workerId = process.env.AGENTOS_WORKER_ID || `${hostname()}-${process.pid}`
const pollMs = Number.parseInt(process.env.AGENTOS_WORKER_POLL_MS || '1000', 10)
const leaseMs = Number.parseInt(process.env.AGENTOS_WORKER_LEASE_MS || '30000', 10)
const maxActivePerPlatform = Number.parseInt(process.env.AGENTOS_MAX_ACTIVE_PER_PLATFORM || '1', 10)
const startedAt = nowIso()
const once = process.argv.includes('--once')

const db = openDatabase(dbPath)
const scheduler = new TaskScheduler(db, {
  workerId,
  leaseMs,
  maxActivePerPlatform,
})

let stopRequested = false
let timer: NodeJS.Timeout | null = null
let current: { claimed: ClaimedTask; controller: AbortController } | null = null
let finished = false

function heartbeat(state: string, meta: Record<string, unknown> = {}) {
  upsertWorkerHeartbeat(db, {
    workerId,
    pid: process.pid,
    state,
    startedAt,
    meta: { version: PACKAGE_VERSION, ...meta },
  })
}

function log(event: string, extra: Record<string, unknown> = {}) {
  console.log(
    JSON.stringify({
      service: SERVICE_NAME,
      component: 'worker',
      event,
      workerId,
      time: nowIso(),
      ...extra,
    }),
  )
}

function parseExecutionSpec(payloadJson: string | null): ExecutionSpec | null {
  if (!payloadJson) return null
  let raw: unknown
  try {
    raw = JSON.parse(payloadJson)
  } catch {
    return null
  }
  if (!raw || typeof raw !== 'object') return null
  const value = raw as Record<string, unknown>
  if (typeof value.command !== 'string' || !value.command) return null
  const args =
    Array.isArray(value.args) && value.args.every((item) => typeof item === 'string')
      ? (value.args as string[])
      : undefined
  if (value.args !== undefined && args === undefined) return null
  const env =
    value.env && typeof value.env === 'object' && !Array.isArray(value.env)
      ? Object.fromEntries(
          Object.entries(value.env as Record<string, unknown>).filter(
            (entry): entry is [string, string] => typeof entry[1] === 'string',
          ),
        )
      : undefined
  return {
    command: value.command,
    args,
    input: typeof value.input === 'string' ? value.input : undefined,
    timeoutMs: typeof value.timeoutMs === 'number' ? value.timeoutMs : undefined,
    killGraceMs: typeof value.killGraceMs === 'number' ? value.killGraceMs : undefined,
    env,
  }
}

async function executeClaimed(claimed: ClaimedTask) {
  const taskId = claimed.task.id
  const runId = claimed.run.id
  const payload = parsePayload(claimed.task.payloadJson)
  if (payload && payload.type === 'p3') {
    await executeP3(claimed, payload)
    return
  }
  const spec = parseExecutionSpec(claimed.task.payloadJson)
  if (!spec) {
    appendEvent(db, {
      taskId,
      runId,
      kind: 'executor.spec_missing',
      payload: { message: 'task payload has no valid command specification' },
    })
    scheduler.fail(claimed, {
      failureCode: 'execution_spec_missing',
      error: 'task payload has no valid command specification',
      runStatus: 'failed',
    })
    return
  }
  const workspace = createWorkspace(workspacesRoot, taskId)
  const controller = new AbortController()
  current = { claimed, controller }
  const renewTimer = setInterval(() => {
    if (!scheduler.renew(taskId)) {
      controller.abort()
      appendEvent(db, { taskId, runId, kind: 'lease.lost', payload: {} })
    }
  }, Math.max(100, Math.floor(leaseMs / 3)))
  renewTimer.unref()
  try {
    const result = await runCli({
      cwd: workspace.repoDir,
      command: spec.command,
      args: spec.args,
      input: spec.input,
      timeoutMs: spec.timeoutMs ?? 60_000,
      killGraceMs: spec.killGraceMs ?? 1000,
      env: spec.env,
      signal: controller.signal,
      onEvent: (event) => {
        try {
          appendEvent(db, {
            taskId,
            runId,
            kind: `executor.${event.kind}`,
            payload: {
              seq: event.seq,
              type: event.type,
              code: event.code ?? null,
              signal: event.signal ?? null,
            },
          })
        } catch {}
      },
    })
    const artifactRel = `outputs/execution-${claimed.attempt}.json`
    const summary = {
      status: result.status,
      exitCode: result.exitCode,
      signal: result.signal,
      durationMs: result.durationMs,
      eventCount: result.eventCount,
      stdoutTail: result.stdout.slice(-2000),
      stderrTail: result.stderr.slice(-2000),
    }
    const content = JSON.stringify(summary, null, 2) + '\n'
    writeFileSync(join(workspace.outputsDir, `execution-${claimed.attempt}.json`), content, {
      mode: 0o600,
    })
    const sha256 = createHash('sha256').update(content).digest('hex')
    recordArtifact(db, {
      taskId,
      runId,
      kind: 'execution_summary',
      path: artifactRel,
      sha256,
      sizeBytes: Buffer.byteLength(content),
    })
    appendEvent(db, {
      taskId,
      runId,
      kind: 'executor.result',
      payload: {
        status: result.status,
        exitCode: result.exitCode,
        durationMs: result.durationMs,
        artifact: artifactRel,
      },
    })
    const taskNow = getTask(db, taskId)
    const stillOwned =
      taskNow?.state === 'running' && taskNow.leaseOwner === workerId
    if (result.status === 'completed') {
      scheduler.complete(claimed, {
        status: result.status,
        exitCode: result.exitCode,
        artifact: artifactRel,
        sha256,
        workspace: taskId,
      })
    } else if (result.status === 'timeout') {
      if (stillOwned) {
        scheduler.fail(claimed, {
          failureCode: 'executor_timeout',
          error: 'executor timed out',
          runStatus: 'timeout',
          exitCode: result.exitCode,
        })
      }
    } else if (result.status === 'cancelled') {
      if (stillOwned) {
        if (stopRequested) scheduler.release(claimed, 'worker_shutdown')
        else {
          scheduler.fail(claimed, {
            failureCode: 'executor_cancelled',
            error: 'executor cancelled',
            runStatus: 'cancelled',
            exitCode: result.exitCode,
          })
        }
      }
    } else if (stillOwned) {
      scheduler.fail(claimed, {
        failureCode: 'executor_failed',
        error: `executor exited with code ${result.exitCode}`,
        runStatus: 'failed',
        exitCode: result.exitCode,
      })
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    try {
      appendEvent(db, { taskId, runId, kind: 'executor.error', payload: { message } })
    } catch {}
    const taskNow = getTask(db, taskId)
    if (taskNow?.state === 'running' && taskNow.leaseOwner === workerId) {
      try {
        if (stopRequested) scheduler.release(claimed, 'worker_shutdown')
        else scheduler.fail(claimed, { failureCode: 'executor_internal_error', error: message })
      } catch {}
    }
  } finally {
    clearInterval(renewTimer)
    current = null
  }
}

function parsePayload(payloadJson: string | null): Record<string, unknown> | null {
  if (!payloadJson) return null
  try {
    const value = JSON.parse(payloadJson)
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
  } catch {
    return null
  }
}

async function executeP3(claimed: ClaimedTask, payload: Record<string, unknown>) {
  const taskId = claimed.task.id
  const runId = claimed.run.id
  const task = payload.task as TaskSpec | undefined
  if (!task || typeof task !== 'object') {
    scheduler.fail(claimed, {
      failureCode: 'execution_spec_missing',
      error: 'p3 payload missing task specification',
      runStatus: 'failed',
    })
    return
  }
  const workspace = createWorkspace(workspacesRoot, taskId)
  const controller = new AbortController()
  current = { claimed, controller }
  const renewTimer = setInterval(() => {
    if (!scheduler.renew(taskId)) {
      controller.abort()
      appendEvent(db, { taskId, runId, kind: 'lease.lost', payload: {} })
    }
  }, Math.max(100, Math.floor(leaseMs / 3)))
  renewTimer.unref()
  appendEvent(db, { taskId, runId, kind: 'p3.started', payload: { title: task.title, kind: task.kind ?? 'game' } })
  try {
    const result = await runPipeline({
      workspace,
      task,
      maxRounds: typeof payload.maxRounds === 'number' ? payload.maxRounds : undefined,
      models: asRoleMap(payload.models),
      fallbackModels: asRoleMap(payload.fallbackModels),
      efforts: asRoleMap(payload.efforts),
      maxAttemptsPerRole:
        typeof payload.maxAttemptsPerRole === 'number' ? payload.maxAttemptsPerRole : undefined,
      timeoutMs: typeof payload.timeoutMs === 'number' ? payload.timeoutMs : undefined,
      deadline: typeof payload.deadline === 'string' ? payload.deadline : undefined,
      minRemainingMs: typeof payload.minRemainingMs === 'number' ? payload.minRemainingMs : undefined,
      signal: controller.signal,
      onEvent: (kind, eventPayload) => {
        try {
          appendEvent(db, { taskId, runId, kind, payload: eventPayload })
        } catch {}
      },
    })
    const summary = {
      verdict: result.verdict,
      rounds: result.rounds,
      rolesCompleted: result.rolesCompleted,
      usageTotal: result.usageTotal,
      cost: result.cost,
      routing: result.routing,
      reconciliation: result.reconciliation,
      artifactCommit: result.artifactCommit,
      reason: result.reason,
      workspace: taskId,
    }
    const content = JSON.stringify(summary, null, 2) + '\n'
    writeFileSync(join(workspace.outputsDir, 'p3-result.json'), content, { mode: 0o600 })
    const sha256 = createHash('sha256').update(content).digest('hex')
    recordArtifact(db, {
      taskId,
      runId,
      kind: 'p3_result',
      path: 'p3-result.json',
      sha256,
      sizeBytes: Buffer.byteLength(content),
    })
    appendEvent(db, { taskId, runId, kind: 'p3.result', payload: summary })
    if (result.ok) scheduler.complete(claimed, summary)
    else {
      scheduler.fail(claimed, {
        failureCode: result.reason || 'pipeline_not_passed',
        error: `pipeline finished without pass: ${result.verdict ?? 'unknown'} ${result.reason ?? ''}`.trim(),
        runStatus: 'failed',
      })
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    let cost = null
    try {
      const manifest = loadCheckpoint(workspace)
      if (manifest) cost = summarizeCost(manifest)
    } catch {}
    try {
      appendEvent(db, { taskId, runId, kind: 'p3.error', payload: { message, cost } })
    } catch {}
    const taskNow = getTask(db, taskId)
    if (taskNow?.state === 'running' && taskNow.leaseOwner === workerId) {
      try {
        if (stopRequested) scheduler.release(claimed, 'worker_shutdown')
        else scheduler.fail(claimed, { failureCode: 'pipeline_failed', error: message, runStatus: 'failed' })
      } catch {}
    }
  } finally {
    clearInterval(renewTimer)
    current = null
  }
}

function asRoleMap(value: unknown): Record<string, string> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string',
    ),
  )
}

async function cycle() {
  if (stopRequested) return
  try {
    const reclaimed = scheduler.reclaimExpired()
    if (reclaimed.length > 0) log('leases_reclaimed', { actions: reclaimed })
    const claimed = scheduler.claim()
    if (claimed) {
      heartbeat('running', { taskId: claimed.task.id, attempt: claimed.attempt })
      log('task_claimed', { taskId: claimed.task.id, attempt: claimed.attempt })
      await executeClaimed(claimed)
      log('task_finished', { taskId: claimed.task.id })
    }
    heartbeat(stopRequested ? 'stopping' : 'idle', { reclaimed: reclaimed.length })
  } catch (err) {
    heartbeat('error', { error: err instanceof Error ? err.message : String(err) })
    log('tick_failed', { error: err instanceof Error ? err.message : String(err) })
  }
  if (once || stopRequested) finish()
  else timer = setTimeout(cycle, pollMs)
}

function finish() {
  if (finished) return
  finished = true
  if (timer) clearTimeout(timer)
  try {
    heartbeat('stopped')
  } catch {}
  try {
    db.close()
  } catch {}
  process.exit(0)
}

function requestStop() {
  if (stopRequested) return
  stopRequested = true
  if (current) current.controller.abort()
  else if (!once) finish()
}

heartbeat('starting')
log('ready', { version: PACKAGE_VERSION, dbPath, workspacesRoot })
process.once('SIGTERM', requestStop)
process.once('SIGINT', requestStop)
void cycle()
