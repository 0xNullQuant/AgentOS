import { createHash, randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { join, resolve } from 'node:path'
import { runCli } from '@agentos/codex'
import {
  appendEvent,
  openDatabase,
  type Publication,
  registerWorkerHeartbeat,
  updateWorkerHeartbeat,
  type ClaimedTask,
} from '@agentos/db'
import { TaskScheduler } from '@agentos/engine'
import { loadCheckpoint, runPipeline, summarizeCost, type TaskSpec } from '@agentos/roles'
import { PACKAGE_VERSION, SERVICE_NAME, nowIso } from '@agentos/shared'
import { createWorkspace, type WorkspaceInfo } from '@agentos/workspaces'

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
const instanceId = randomUUID()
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

function register(state: string) {
  registerWorkerHeartbeat(db, {
    workerId,
    instanceId,
    pid: process.pid,
    state,
    startedAt,
    meta: { version: PACKAGE_VERSION, instanceId },
  })
}

function heartbeat(state: string, meta: Record<string, unknown> = {}) {
  updateWorkerHeartbeat(db, {
    workerId,
    instanceId,
    pid: process.pid,
    state,
    meta: { version: PACKAGE_VERSION, instanceId, ...meta },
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

function effectiveDeadline(c: ClaimedTask, payload: Record<string, unknown>) {
  const row = db
    .prepare('SELECT deadline FROM competitions WHERE platform=? AND slug=?')
    .get(c.task.platform, c.task.competitionSlug)
  const dates = [row?.deadline, payload.deadline].filter((x) => x != null)
  if (dates.some((x) => typeof x !== 'string' || !Number.isFinite(Date.parse(x)))) return 'invalid'
  return dates.length
    ? new Date(Math.min(...dates.map((x) => Date.parse(String(x))))).toISOString()
    : undefined
}

function publication(
  c: ClaimedTask,
  workspace: WorkspaceInfo,
  file: string,
  kind: string,
  summary: unknown,
  event: Publication['event'],
) {
  const content = JSON.stringify(summary, null, 2) + '\n'
  const sha256 = createHash('sha256').update(content).digest('hex')
  // Only the transaction closing this run publishes the pointer. A crash may leave
  // an unreferenced, attempt-specific file, never overwrite another attempt.
  scheduler.guarded(c, () =>
    writeFileSync(join(workspace.outputsDir, file), content, { mode: 0o600, flag: 'wx' }),
  )
  return { artifact: { kind, path: 'outputs/' + file, sha256, sizeBytes: Buffer.byteLength(content) }, event }
}

async function executeClaimed(claimed: ClaimedTask) {
  const taskId = claimed.task.id
  const runId = claimed.run.id
  const payload = parsePayload(claimed.task.payloadJson)
  const p3 = payload?.type === 'p3'
  const controller = new AbortController()
  current = { claimed, controller }
  const renewTimer = setInterval(
    () => {
      try {
        if (scheduler.renew(claimed)) return
      } catch (error) {
        log('renew_failed', { taskId, runId, error: String(error) })
      }
      clearInterval(renewTimer)
      controller.abort()
      log('lease_lost', { taskId, runId })
    },
    Math.max(1, Math.min(500, Math.floor(leaseMs / 3))),
  )
  renewTimer.unref()
  let workspace: WorkspaceInfo | undefined
  try {
    const spec = parseExecutionSpec(claimed.task.payloadJson)
    if (p3 ? !payload.task || typeof payload.task !== 'object' : !spec) {
      const error = 'task payload missing execution specification'
      scheduler.fail(claimed, { failureCode: 'execution_spec_missing', error }, undefined, {
        event: { kind: 'executor.spec_missing', payload: { message: error } },
      })
      return
    }
    workspace = scheduler.guarded(claimed, () => createWorkspace(workspacesRoot, taskId))
    if (p3) await executeP3(claimed, payload, workspace, controller)
    else if (spec) await executeCli(claimed, spec, workspace, controller)
  } catch (error) {
    if (stopRequested) {
      scheduler.release(claimed)
      return
    }
    // Lease loss or operator cancellation: no more writes from this process.
    if (controller.signal.aborted) return
    const message = error instanceof Error ? error.message : String(error)
    const manifest = p3 && workspace ? loadCheckpoint(workspace) : null
    const cost = manifest ? summarizeCost(manifest) : null
    scheduler.fail(
      claimed,
      { failureCode: p3 ? 'pipeline_failed' : 'executor_internal_error', error: message },
      undefined,
      { event: { kind: p3 ? 'p3.error' : 'executor.error', payload: { message, cost } } },
    )
  } finally {
    clearInterval(renewTimer)
    current = null
  }
}

async function executeCli(
  claimed: ClaimedTask,
  spec: ExecutionSpec,
  workspace: WorkspaceInfo,
  controller: AbortController,
) {
  const taskId = claimed.task.id
  const runId = claimed.run.id
  const attempt = scheduler.guarded(claimed, () => createWorkspace(join(workspace.dir, 'attempts'), runId))
  if (!scheduler.renew(claimed)) throw new Error('lease lost before launch')
  const result = await runCli({
    cwd: attempt.repoDir,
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
      } catch (error) {
        log('event_rejected', { runId, error: String(error) })
      }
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
  controller.signal.throwIfAborted()
  const pub = publication(
    claimed,
    workspace,
    `execution-${claimed.attempt}.json`,
    'execution_summary',
    summary,
    {
      kind: 'executor.result',
      payload: {
        status: result.status,
        exitCode: result.exitCode,
        durationMs: result.durationMs,
        artifact: artifactRel,
      },
    },
  )
  if (result.status === 'completed') {
    scheduler.complete(
      claimed,
      {
        status: result.status,
        exitCode: result.exitCode,
        artifact: artifactRel,
        sha256: pub.artifact.sha256,
        workspace: taskId,
        repository: `attempts/${runId}/repo`,
      },
      undefined,
      pub,
    )
  } else {
    scheduler.fail(
      claimed,
      {
        failureCode: 'executor_' + result.status,
        error: `executor ${result.status}`,
        runStatus: result.status,
        exitCode: result.exitCode,
      },
      undefined,
      pub,
    )
  }
}

function parsePayload(payloadJson: string | null): Record<string, unknown> | null {
  if (!payloadJson) return null
  try {
    const value = JSON.parse(payloadJson)
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

async function executeP3(
  claimed: ClaimedTask,
  payload: Record<string, unknown>,
  workspace: WorkspaceInfo,
  controller: AbortController,
) {
  const taskId = claimed.task.id
  const runId = claimed.run.id
  const task = payload.task as TaskSpec
  appendEvent(db, {
    taskId,
    runId,
    kind: 'p3.started',
    payload: { title: task.title, kind: task.kind ?? 'game' },
  })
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
    deadline: effectiveDeadline(claimed, payload),
    runId,
    guard: (write) => scheduler.guarded(claimed, write),
    minRemainingMs: typeof payload.minRemainingMs === 'number' ? payload.minRemainingMs : undefined,
    signal: controller.signal,
    onEvent: (kind, eventPayload) => {
      try {
        appendEvent(db, { taskId, runId, kind, payload: eventPayload })
      } catch (error) {
        log('event_rejected', { runId, error: String(error) })
      }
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
  controller.signal.throwIfAborted()
  const pub = publication(claimed, workspace, `p3-result-${runId}.json`, 'p3_result', summary, {
    kind: 'p3.result',
    payload: summary,
  })
  if (result.ok) scheduler.complete(claimed, summary, undefined, pub)
  else if (
    result.reason &&
    ['no_progress', 'deadline_near', 'quota', 'model_paused', 'limit', 'max_rework_rounds'].includes(result.reason)
  ) {
    scheduler.pause(claimed, result.reason, undefined, pub)
  } else {
    scheduler.fail(
      claimed,
      {
        failureCode: result.reason || 'pipeline_not_passed',
        error: `pipeline finished without pass: ${result.verdict ?? 'unknown'} ${result.reason ?? ''}`,
      },
      undefined,
      pub,
    )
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
    try {
      heartbeat('error', { error: err instanceof Error ? err.message : String(err) })
    } catch (error) {
      log('heartbeat_failed', { error: String(error) })
    }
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

register('starting')
log('ready', { version: PACKAGE_VERSION, dbPath, workspacesRoot, instanceId })
process.once('SIGTERM', requestStop)
process.once('SIGINT', requestStop)
void cycle()
