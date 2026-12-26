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
import { sandboxCommand } from './sandbox.ts'
import { applications } from './applications.ts'
import { planExecution, cliOutput, type CliPlan } from './execution.ts'
import { toolPolicy, type Authorize, ContractError, TaskScheduler, validateOutput, type TaskPayload } from '@agentos/engine'
import { loadCheckpoint, runPipeline, summarizeCost } from '@agentos/roles'
import { PermissionDenied, assertNoCredentials, containsCredential, PACKAGE_VERSION, SERVICE_NAME, nowIso } from '@agentos/shared'
import { assertNoSymlinkComponents, WorkspacePathError, createWorkspace, type WorkspaceInfo } from '@agentos/workspaces'

const root = process.env.AGENTOS_ROOT || resolve(import.meta.dirname, '../../..')
const dbPath = process.env.AGENTOS_DB_PATH || resolve(root, 'data/agentos.db')
const workspacesRoot = process.env.AGENTOS_WORKSPACES_DIR || resolve(root, 'workspaces')
const workerId = process.env.AGENTOS_WORKER_ID || `${hostname()}-${process.pid}`
const pollMs = Number.parseInt(process.env.AGENTOS_WORKER_POLL_MS || '1000', 10)
const leaseMs = Number.parseInt(process.env.AGENTOS_WORKER_LEASE_MS || '30000', 10)
const maxActivePerScope = Number.parseInt(
  process.env.AGENTOS_MAX_ACTIVE_PER_SCOPE || process.env.AGENTOS_MAX_ACTIVE_PER_PLATFORM || '1', 10,
)
const startedAt = nowIso()
const instanceId = randomUUID()
const once = process.argv.includes('--once')

const db = openDatabase(dbPath)
const scheduler = new TaskScheduler(db, {
  workerId,
  leaseMs,
  maxActivePerScope,
  allowedSources: [...applications.keys()],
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

function effectiveDeadline(c: ClaimedTask, payload: Record<string, unknown>) {
  const app = applications.get(c.task.source)
  if (!app) throw new Error('task source disabled')
  const dates = [app.deadline?.(db, c.task), payload.deadline].filter((x) => x != null)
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
  assertNoCredentials(summary)
  assertNoSymlinkComponents(workspace.root, workspace.outputsDir)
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
  let p3 = false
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
    const plan = planExecution(claimed.task)
    const authorize = toolPolicy(claimed.task, plan.type)
    authorize('workspace.read')
    authorize('workspace.write')
    authorize('process.run')
    if (plan.type === 'legacy.cli' && plan.allowFork) authorize('process.fork')
    if (plan.type === 'legacy.cli') assertNoCredentials(plan.job)
    p3 = plan.type === 'web.pipeline'
    workspace = scheduler.guarded(claimed, () => createWorkspace(workspacesRoot, taskId))
    if (plan.type === 'web.pipeline') await executeP3(claimed, plan.input, workspace, controller, authorize)
    else await executeCli(claimed, plan, workspace, controller)
  } catch (error) {
    if (stopRequested) {
      scheduler.release(claimed)
      return
    }
    // Lease loss or operator cancellation: no more writes from this process.
    if (controller.signal.aborted) return
    if (error instanceof PermissionDenied || error instanceof WorkspacePathError) {
      const denial = error instanceof PermissionDenied ? error : new PermissionDenied('workspace.path')
      scheduler.fail(claimed, { failureCode: 'permission_denied', error: 'permission_denied' }, undefined, {
        event: { kind: 'permission.denied', payload: { version: 1, actor: denial.actor, action: denial.action } },
      })
      return
    }
    if (error instanceof ContractError) {
      const kind = error.code === 'execution_spec_missing' ? 'executor.spec_missing' : 'executor.rejected'
      scheduler.fail(claimed, { failureCode: error.code, error: error.code }, undefined, {
        event: { kind, payload: { version: 1, code: error.code } },
      })
      return
    }
    const message = p3 ? 'pipeline failed' : 'executor failed'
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
  plan: CliPlan,
  workspace: WorkspaceInfo,
  controller: AbortController,
) {
  const taskId = claimed.task.id
  const runId = claimed.run.id
  const spec = plan.job
  const attempt = scheduler.guarded(claimed, () => createWorkspace(join(workspace.dir, 'attempts'), runId))
  if (!scheduler.renew(claimed)) throw new Error('lease lost before launch')
  const result = await runCli({
    cwd: attempt.repoDir,
    ...sandboxCommand(plan, attempt.repoDir),
    input: spec.input,
    timeoutMs: spec.timeoutMs ?? 60_000,
    killGraceMs: spec.killGraceMs ?? 1000,
    signal: controller.signal,
    onEvent: (event) => {
      try {
        appendEvent(db, {
          taskId,
          runId,
          kind: `executor.${event.kind}`,
          payload: {
            seq: event.seq,
            code: event.code ?? null,
            signal: event.signal ?? null,
          },
        })
      } catch (error) {
        log('event_rejected', { runId, error: String(error) })
      }
    },
  })
  if (result.status === 'failed' && /\b(?:EPERM|EACCES)\b|operation not permitted|permission denied/i.test(result.stderr)) {
    throw new PermissionDenied('process.sandbox')
  }
  const artifactRel = `outputs/execution-${claimed.attempt}.json`
  const output = result.status === 'completed' ? cliOutput(plan.type, result.stdout) : null
  const envelope = { version: 1, type: plan.type, output }
  const summary = {
    ...envelope,
    status: result.status,
    exitCode: result.exitCode,
    signal: result.signal,
    durationMs: result.durationMs,
    eventCount: result.eventCount,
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
        version: 1, type: plan.type,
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
        ...envelope,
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

async function executeP3(
  claimed: ClaimedTask,
  payload: Extract<TaskPayload, { type: 'web.pipeline' }>['input'],
  workspace: WorkspaceInfo,
  controller: AbortController,
  authorize: Authorize,
) {
  const taskId = claimed.task.id
  const runId = claimed.run.id
  const task = payload.task
  appendEvent(db, {
    taskId,
    runId,
    kind: 'p3.started',
    payload: { title: task.title, kind: task.kind ?? 'game' },
  })
  const result = await runPipeline({
    authorize,
    workspace,
    task,
    models: payload.models,
    fallbackModels: payload.fallbackModels,
    efforts: payload.efforts,
    maxRounds: payload.maxRounds,
    maxAttemptsPerRole: payload.maxAttemptsPerRole,
    timeoutMs: payload.timeoutMs,
    deadline: effectiveDeadline(claimed, payload),
    runId,
    guard: (write) => scheduler.guarded(claimed, write),
    minRemainingMs: payload.minRemainingMs,
    signal: controller.signal,
    onEvent: (kind, eventPayload) => {
      try {
        const safe = containsCredential(JSON.stringify(eventPayload) ?? '') ? { redacted: true } : eventPayload
        appendEvent(db, { taskId, runId, kind, payload: safe })
      } catch (error) {
        log('event_rejected', { runId, error: String(error) })
      }
    },
  })
  if (result.ok !== (result.verdict === 'pass')) throw new ContractError('execution_output_invalid')
  const output = validateOutput('web.pipeline', {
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
  })
  const summary = { version: 1, type: 'web.pipeline', ...output }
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
