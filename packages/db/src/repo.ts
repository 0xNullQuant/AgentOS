import { createHash, randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { assertTransition, isIsoWithZone, type TaskState } from '@agentos/shared'
import { withTransaction } from './database.ts'

export type TaskRecord = {
  id: string
  source: string
  scope: string
  taskKey: string | null
  /** Legacy read aliases, absent on non-competition tasks. */
  platform?: string
  competitionSlug?: string
  title: string
  state: TaskState
  priority: number
  maxAttempts: number
  attemptCount: number
  leaseOwner: string | null
  leaseUntil: string | null
  payloadJson: string | null
  resultJson: string | null
  resultSha256: string | null
  failureCode: string | null
  lastError: string | null
  createdAt: string
  updatedAt: string
  startedAt: string | null
  finishedAt: string | null
}

export type RunRecord = {
  id: string
  taskId: string
  role: string
  attempt: number
  workerId: string | null
  status: 'running' | 'completed' | 'failed' | 'cancelled' | 'timeout' | 'paused'
  sessionId: string | null
  skillHash: string | null
  exitCode: number | null
  errorCode: string | null
  errorMessage: string | null
  startedAt: string
  endedAt: string | null
}

export type EventRecord = {
  id: number
  taskId: string
  runId: string | null
  seq: number
  kind: string
  payloadJson: string | null
  createdAt: string
}

export type ArtifactRecord = {
  id: number
  taskId: string
  runId: string | null
  kind: string
  path: string
  sha256: string
  commitSha: string | null
  sizeBytes: number | null
  createdAt: string
}

type Row = Record<string, unknown>

function asString(v: unknown): string {
  return String(v)
}
function asNullableString(v: unknown): string | null {
  return v === null || v === undefined ? null : String(v)
}
function asNumber(v: unknown): number {
  return Number(v)
}
function asNullableNumber(v: unknown): number | null {
  return v === null || v === undefined ? null : Number(v)
}

function rowToTask(row: Row): TaskRecord {
  return {
    id: asString(row.id),
    source: asString(row.source),
    scope: asString(row.scope),
    taskKey: asNullableString(row.task_key),
    ...(row.source === 'competition' ? { platform: asString(row.scope), competitionSlug: asString(row.task_key) } : {}),
    title: asString(row.title),
    state: asString(row.state) as TaskState,
    priority: asNumber(row.priority),
    maxAttempts: asNumber(row.max_attempts),
    attemptCount: asNumber(row.attempt_count),
    leaseOwner: asNullableString(row.lease_owner),
    leaseUntil: asNullableString(row.lease_until),
    payloadJson: asNullableString(row.payload_json),
    resultJson: asNullableString(row.result_json),
    resultSha256: asNullableString(row.result_sha256),
    failureCode: asNullableString(row.failure_code),
    lastError: asNullableString(row.last_error),
    createdAt: asString(row.created_at),
    updatedAt: asString(row.updated_at),
    startedAt: asNullableString(row.started_at),
    finishedAt: asNullableString(row.finished_at),
  }
}

function rowToRun(row: Row): RunRecord {
  return {
    id: asString(row.id),
    taskId: asString(row.task_id),
    role: asString(row.role),
    attempt: asNumber(row.attempt),
    workerId: asNullableString(row.worker_id),
    status: asString(row.status) as RunRecord['status'],
    sessionId: asNullableString(row.session_id),
    skillHash: asNullableString(row.skill_hash),
    exitCode: asNullableNumber(row.exit_code),
    errorCode: asNullableString(row.error_code),
    errorMessage: asNullableString(row.error_message),
    startedAt: asString(row.started_at),
    endedAt: asNullableString(row.ended_at),
  }
}

function rowToEvent(row: Row): EventRecord {
  return {
    id: asNumber(row.id),
    taskId: asString(row.task_id),
    runId: asNullableString(row.run_id),
    seq: asNumber(row.seq),
    kind: asString(row.kind),
    payloadJson: asNullableString(row.payload_json),
    createdAt: asString(row.created_at),
  }
}

function rowToArtifact(row: Row): ArtifactRecord {
  return {
    id: asNumber(row.id),
    taskId: asString(row.task_id),
    runId: asNullableString(row.run_id),
    kind: asString(row.kind),
    path: asString(row.path),
    sha256: asString(row.sha256),
    commitSha: asNullableString(row.commit_sha),
    sizeBytes: asNullableNumber(row.size_bytes),
    createdAt: asString(row.created_at),
  }
}

function isoNow(now?: string | Date): string {
  const value =
    now === undefined ? new Date().toISOString() : typeof now === 'string' ? now : now.toISOString()
  if (!isIsoWithZone(value)) throw new Error(`invalid timestamp: ${value}`)
  return new Date(value).toISOString()
}

function jsonOrNull(value: unknown): string | null {
  return value === undefined ? null : JSON.stringify(value)
}

function appendEventTx(
  db: DatabaseSync,
  taskId: string,
  runId: string | null,
  kind: string,
  payload: unknown,
  now: string,
): EventRecord {
  const row = db
    .prepare('SELECT COALESCE(MAX(seq), 0) AS max_seq FROM events WHERE task_id = ?')
    .get(taskId) as Row
  const seq = asNumber(row.max_seq) + 1
  const result = db
    .prepare(
      'INSERT INTO events(task_id, run_id, seq, kind, payload_json, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(taskId, runId, seq, kind, jsonOrNull(payload), now)
  const rowDb = db.prepare('SELECT * FROM events WHERE id = ?').get(result.lastInsertRowid) as Row
  return rowToEvent(rowDb)
}

export type CreateTaskInput = {
  id?: string
  source?: string
  scope?: string
  taskKey?: string
  /** @deprecated Use source, scope and taskKey together. */
  platform?: string
  competitionSlug?: string
  title: string
  priority?: number
  maxAttempts?: number
  payload?: unknown
  now?: string | Date
}

export function getTask(db: DatabaseSync, id: string): TaskRecord | null {
  const row = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as Row | undefined
  return row ? rowToTask(row) : null
}

export function getTaskByCompetition(
  db: DatabaseSync,
  platform: string,
  competitionSlug: string,
): TaskRecord | null {
  return getTaskByKey(db, 'competition', platform, competitionSlug)
}

export function getTaskByKey(db: DatabaseSync, source: string, scope: string, taskKey: string): TaskRecord | null {
  const row = db
    .prepare('SELECT * FROM tasks WHERE source = ? AND scope = ? AND task_key = ?')
    .get(source, scope, taskKey) as Row | undefined
  return row ? rowToTask(row) : null
}

export function listTasks(db: DatabaseSync): TaskRecord[] {
  return (db.prepare('SELECT * FROM tasks ORDER BY created_at ASC, id ASC').all() as Row[]).map(rowToTask)
}

export function createTask(db: DatabaseSync, input: CreateTaskInput): { task: TaskRecord; created: boolean } {
  const legacy = input.platform !== undefined || input.competitionSlug !== undefined
  if (legacy && (input.source !== undefined || input.scope !== undefined || input.taskKey !== undefined)) {
    throw new Error('cannot mix legacy and generic task identity')
  }
  const { source: requestedSource = 'local', scope: requestedScope = 'default' } = input
  const source = legacy ? 'competition' : requestedSource
  const scope = legacy ? input.platform : requestedScope
  const taskKey = legacy ? input.competitionSlug : input.taskKey
  if (typeof input.title !== 'string' || !input.title.trim()) throw new Error('title is required')
  if (typeof source !== 'string' || !source.trim() || typeof scope !== 'string' || !scope.trim()) {
    throw new Error('source and scope are required')
  }
  if ((source === 'competition' || taskKey !== undefined) && (typeof taskKey !== 'string' || !taskKey.trim())) {
    throw new Error('invalid or missing taskKey')
  }
  const maxAttempts = input.maxAttempts ?? 2
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1) throw new Error('maxAttempts must be >= 1')
  const priority = input.priority ?? 0
  if (!Number.isInteger(priority)) throw new Error('priority must be an integer')
  const now = isoNow(input.now)

  return withTransaction(db, () => {
    const existing = taskKey && getTaskByKey(db, source, scope, taskKey)
    if (existing) return { task: existing, created: false }
    const id = input.id ?? randomUUID()
    db.prepare(
      `INSERT INTO tasks(
        id, source, scope, task_key, title, state, priority, max_attempts, attempt_count,
        payload_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 'queued', ?, ?, 0, ?, ?, ?)`,
    ).run(
      id,
      source,
      scope,
      taskKey ?? null,
      input.title,
      priority,
      maxAttempts,
      jsonOrNull(input.payload),
      now,
      now,
    )
    db.prepare(
      'INSERT INTO task_transitions(task_id, from_state, to_state, reason, actor, created_at) VALUES (?, NULL, ?, ?, ?, ?)',
    ).run(id, 'queued', 'created', 'system', now)
    appendEventTx(
      db,
      id,
      null,
      'task.created',
      {
        source, scope, taskKey: taskKey ?? null,
        ...(source === 'competition' ? { platform: scope, competitionSlug: taskKey } : {}),
      },
      now,
    )
    return { task: getTask(db, id)!, created: true }
  })
}

export type TransitionInput = {
  taskId: string
  to: TaskState
  actor?: string
  reason?: string
  expectedFrom?: TaskState
  leaseOwner?: string | null
  result?: unknown
  failureCode?: string | null
  lastError?: string | null
  now?: string | Date
}

function applyTransitionTx(db: DatabaseSync, input: TransitionInput): TaskRecord {
  const task = getTask(db, input.taskId)
  if (!task) throw new Error(`task not found: ${input.taskId}`)
  if (input.expectedFrom && task.state !== input.expectedFrom) {
    throw new Error(`unexpected task state: expected ${input.expectedFrom}, got ${task.state}`)
  }
  assertTransition(task.state, input.to)
  if (input.leaseOwner !== undefined && task.leaseOwner !== input.leaseOwner) {
    throw new Error('lease owner mismatch')
  }
  const now = isoNow(input.now)
  let resultJson = task.resultJson
  let resultSha256 = task.resultSha256
  if (input.to === 'completed') {
    resultJson = jsonOrNull(input.result ?? {})
    resultSha256 = createHash('sha256')
      .update(resultJson ?? '')
      .digest('hex')
  }
  const clearLease = input.to !== 'running'
  const terminal = ['completed', 'failed', 'cancelled'].includes(input.to)
  const update = db
    .prepare(
      `UPDATE tasks SET
        state = ?,
        lease_owner = ?,
        lease_until = ?,
        result_json = ?,
        result_sha256 = ?,
        failure_code = ?,
        last_error = ?,
        updated_at = ?,
        finished_at = ?
       WHERE id = ? AND state = ?`,
    )
    .run(
      input.to,
      clearLease ? null : (input.leaseOwner ?? task.leaseOwner),
      clearLease ? null : task.leaseUntil,
      resultJson,
      resultSha256,
      input.failureCode ?? (input.to === 'failed' ? task.failureCode : null),
      input.lastError ?? null,
      now,
      terminal ? now : task.finishedAt,
      task.id,
      task.state,
    )
  if (Number(update.changes) !== 1) throw new Error('task state changed concurrently')
  db.prepare(
    'INSERT INTO task_transitions(task_id, from_state, to_state, reason, actor, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(task.id, task.state, input.to, input.reason ?? null, input.actor ?? 'system', now)
  appendEventTx(
    db,
    task.id,
    null,
    `task.${input.to}`,
    {
      from: task.state,
      to: input.to,
      reason: input.reason ?? null,
      failureCode: input.failureCode ?? null,
    },
    now,
  )
  return getTask(db, task.id)!
}

export function transitionTask(db: DatabaseSync, input: TransitionInput): TaskRecord {
  return withTransaction(db, () => {
    const task = getTask(db, input.taskId)
    if (!task) throw new Error('task not found')
    assertTransition(task.state, input.to)
    if (input.leaseOwner !== undefined && input.leaseOwner !== task.leaseOwner)
      throw new Error('lease owner mismatch')
    // Control plane only. Workers must supply the exact claim to finishClaim.
    if (
      input.to !== 'paused' &&
      input.to !== 'cancelled' &&
      !(task.state === 'paused' && input.to === 'queued')
    ) {
      throw new Error('use claim or finishClaim for execution transitions')
    }
    const now = isoNow(input.now)
    if (task.state === 'running') {
      const run = db
        .prepare("SELECT id FROM runs WHERE task_id=? AND attempt=? AND status='running'")
        .get(task.id, task.attemptCount)
      if (
        !run ||
        !completeRunTx(db, {
          runId: String(run.id),
          status: input.to === 'paused' ? 'paused' : 'cancelled',
          now,
          errorCode: input.reason,
        })
      ) {
        throw new Error('active run missing')
      }
    }
    // Only an explicit operator resume can extend an exhausted budget; never automatic recovery.
    if (input.to === 'queued' && task.attemptCount >= task.maxAttempts) {
      db.prepare('UPDATE tasks SET max_attempts=attempt_count+1 WHERE id=?').run(task.id)
      appendEventTx(
        db,
        task.id,
        null,
        'task.resume_granted',
        { actor: input.actor, attempt: task.attemptCount + 1 },
        now,
      )
    }
    return applyTransitionTx(db, { ...input, now })
  })
}

export type ClaimInput = {
  workerId: string
  leaseMs: number
  allowedSources?: readonly string[]
  maxActivePerScope?: number
  maxActivePerPlatform?: number
  role?: string
  now?: Clock
}

export type ClaimedTask = { task: TaskRecord; run: RunRecord; attempt: number }

export function claimNext(db: DatabaseSync, input: ClaimInput): ClaimedTask | null {
  if (!input.workerId) throw new Error('workerId required')
  if (!Number.isSafeInteger(input.leaseMs) || input.leaseMs <= 0) throw new Error('leaseMs must be > 0')
  const maxActive = input.maxActivePerScope ?? input.maxActivePerPlatform ?? 1
  if (!Number.isInteger(maxActive) || maxActive < 1) throw new Error('maxActivePerScope must be >= 1')
  return withTransaction(db, () => {
    const now = timestamp(input.now)
    const leaseUntil = new Date(Date.parse(now) + input.leaseMs).toISOString()
    const sources = input.allowedSources
    if (sources?.length === 0) return null
    const filter = sources ? 'AND t.source IN (' + sources.map(() => '?').join(',') + ')' : ''
    const row = db.prepare(
      `SELECT t.* FROM tasks t
       WHERE t.state = 'queued' AND t.attempt_count < t.max_attempts ${filter}
       AND (SELECT COUNT(*) FROM tasks r
            WHERE r.state = 'running' AND r.source = t.source AND r.scope = t.scope) < ?
       ORDER BY t.priority DESC, t.created_at ASC, t.id ASC LIMIT 1`,
    ).get(...(sources ?? []), maxActive)
    const selected = row && rowToTask(row)
    if (!selected) return null

    const attempt = selected.attemptCount + 1
    const updated = db
      .prepare(
        `UPDATE tasks SET
          state = 'running',
          lease_owner = ?,
          lease_until = ?,
          attempt_count = ?,
          updated_at = ?,
          started_at = COALESCE(started_at, ?)
         WHERE id = ? AND state = 'queued' AND attempt_count = ?`,
      )
      .run(input.workerId, leaseUntil, attempt, now, now, selected.id, selected.attemptCount)
    if (Number(updated.changes) !== 1) throw new Error('task claim lost race')

    const runId = randomUUID()
    db.prepare(
      `INSERT INTO runs(id, task_id, role, attempt, worker_id, status, started_at)
       VALUES (?, ?, ?, ?, ?, 'running', ?)`,
    ).run(runId, selected.id, input.role ?? 'executor', attempt, input.workerId, now)
    db.prepare(
      'INSERT INTO task_transitions(task_id, from_state, to_state, reason, actor, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(selected.id, 'queued', 'running', 'claimed', input.workerId, now)
    appendEventTx(db, selected.id, runId, 'task.claimed', { workerId: input.workerId, attempt, runId }, now)
    appendEventTx(db, selected.id, runId, 'run.started', { role: input.role ?? 'executor', attempt }, now)
    const run = db.prepare('SELECT * FROM runs WHERE id = ?').get(runId) as Row
    return { task: getTask(db, selected.id)!, run: rowToRun(run), attempt }
  })
}

type LeaseKey = { taskId: string; workerId: string; runId: string; attempt: number }
type Clock = Date | string | (() => Date)

function timestamp(clock?: Clock) {
  return isoNow(typeof clock === 'function' ? clock() : clock)
}

function checkRun(db: DatabaseSync, taskId: string, runId: string, now: string, key?: LeaseKey) {
  const row = db
    .prepare(
      `SELECT r.worker_id, r.attempt FROM runs r JOIN tasks t ON t.id=r.task_id
    WHERE t.id=? AND r.id=? AND r.status='running' AND t.state='running'
      AND r.attempt=t.attempt_count AND r.worker_id=t.lease_owner AND t.lease_until>?`,
    )
    .get(taskId, runId, now)
  if (!row || (key && (key.workerId !== row.worker_id || key.attempt !== row.attempt))) {
    throw new Error('stale or expired run')
  }
}

// Sample the clock after acquiring the write lock. Only synchronous mutations belong here.
export function withActiveRun<T>(
  db: DatabaseSync,
  key: LeaseKey,
  clock: Clock,
  mutate: (now: string) => T,
): T {
  return withTransaction(db, () => {
    const now = timestamp(clock)
    checkRun(db, key.taskId, key.runId, now, key)
    const result = mutate(now)
    if (result instanceof Promise) throw new Error('async mutation in lease transaction')
    return result
  })
}

export function renewLease(db: DatabaseSync, input: LeaseKey & { leaseMs: number; now?: Clock }) {
  if (!Number.isSafeInteger(input.leaseMs) || input.leaseMs < 1) throw new Error('invalid lease')
  return withTransaction(db, () => {
    const now = timestamp(input.now)
    const leaseUntil = new Date(Date.parse(now) + input.leaseMs).toISOString()
    const result = db
      .prepare(
        `UPDATE tasks SET lease_until=?, updated_at=?
      WHERE id=? AND state='running' AND lease_owner=? AND attempt_count=? AND lease_until>?
        AND EXISTS (SELECT 1 FROM runs WHERE id=? AND task_id=tasks.id AND attempt=tasks.attempt_count
          AND worker_id=tasks.lease_owner AND status='running')`,
      )
      .run(leaseUntil, now, input.taskId, input.workerId, input.attempt, now, input.runId)
    return { renewed: result.changes === 1, leaseUntil: result.changes === 1 ? leaseUntil : null }
  })
}

export type Publication = {
  artifact?: { kind: string; path: string; sha256: string; sizeBytes: number }
  event: { kind: string; payload: unknown }
}

export function finishClaim(
  db: DatabaseSync,
  key: LeaseKey,
  clock: Clock,
  outcome:
    | { to: 'completed'; result: unknown }
    | {
        to: 'failed'
        code: string
        error: string
        status?: 'failed' | 'cancelled' | 'timeout'
        exitCode?: number | null
      }
    | { to: 'paused' | 'queued'; code: string },
  publication?: Publication,
): TaskRecord {
  return withActiveRun(db, key, clock, (now) => {
    const { taskId, runId, workerId } = key
    const task = getTask(db, taskId)!
    const exhausted = outcome.to === 'queued' && task.attemptCount >= task.maxAttempts
    const code = outcome.to === 'completed' ? null : outcome.code
    const error = outcome.to === 'failed' ? outcome.error : code
    const status =
      outcome.to === 'failed'
        ? (outcome.status ?? 'failed')
        : outcome.to === 'queued'
          ? 'cancelled'
          : outcome.to
    if (publication) {
      if (publication.artifact) recordArtifactTx(db, { ...publication.artifact, taskId, runId, now })
      appendEventTx(db, taskId, runId, publication.event.kind, publication.event.payload, now)
    }
    const updated = applyTransitionTx(db, {
      taskId,
      actor: workerId,
      leaseOwner: workerId,
      expectedFrom: 'running',
      now,
      to: exhausted ? 'failed' : outcome.to,
      reason: code ?? undefined,
      result: outcome.to === 'completed' ? outcome.result : undefined,
      failureCode: exhausted ? 'max_attempts' : outcome.to === 'queued' ? null : code,
      lastError: outcome.to === 'queued' && !exhausted ? null : error,
    })
    if (
      !completeRunTx(db, {
        runId,
        status,
        now,
        errorCode: code,
        errorMessage: error,
        exitCode: outcome.to === 'completed' ? 0 : outcome.to === 'failed' ? outcome.exitCode : null,
      })
    ) {
      throw new Error('run close failed')
    }
    return updated
  })
}

export type ReclaimAction = {
  taskId: string
  action: 'requeued' | 'failed'
  attemptCount: number
  reason: string
}

export function reclaimExpiredLeases(db: DatabaseSync, input: { now?: string | Date } = {}): ReclaimAction[] {
  const now = isoNow(input.now)
  return withTransaction(db, () => {
    const expired = (
      db
        .prepare(
          `SELECT * FROM tasks
           WHERE state = 'running' AND (lease_until IS NULL OR lease_until <= ?)
           ORDER BY id ASC`,
        )
        .all(now) as Row[]
    ).map(rowToTask)
    const actions: ReclaimAction[] = []
    for (const task of expired) {
      db.prepare(
        `UPDATE runs SET status = 'failed', error_code = 'lease_expired',
          error_message = 'worker lease expired', ended_at = ?
         WHERE task_id = ? AND status = 'running'`,
      ).run(now, task.id)
      if (task.attemptCount >= task.maxAttempts) {
        applyTransitionTx(db, {
          taskId: task.id,
          to: 'failed',
          actor: 'system',
          reason: 'lease_expired_max_attempts',
          failureCode: 'max_attempts',
          lastError: 'lease expired; max attempts reached',
          now,
        })
        actions.push({
          taskId: task.id,
          action: 'failed',
          attemptCount: task.attemptCount,
          reason: 'max_attempts',
        })
      } else {
        applyTransitionTx(db, {
          taskId: task.id,
          to: 'queued',
          actor: 'system',
          reason: 'lease_expired',
          now,
        })
        actions.push({
          taskId: task.id,
          action: 'requeued',
          attemptCount: task.attemptCount,
          reason: 'lease_expired',
        })
      }
    }
    return actions
  })
}

function completeRunTx(
  db: DatabaseSync,
  input: {
    runId: string
    status: RunRecord['status']
    exitCode?: number | null
    errorCode?: string | null
    errorMessage?: string | null
    sessionId?: string | null
    now?: string | Date
  },
): boolean {
  const now = isoNow(input.now)
  const result = db
    .prepare(
      `UPDATE runs SET status = ?, exit_code = ?, error_code = ?, error_message = ?,
        session_id = COALESCE(?, session_id), ended_at = ?
       WHERE id = ? AND status = 'running'`,
    )
    .run(
      input.status,
      input.exitCode ?? null,
      input.errorCode ?? null,
      input.errorMessage ?? null,
      input.sessionId ?? null,
      now,
      input.runId,
    )
  return Number(result.changes) === 1
}

export function appendEvent(
  db: DatabaseSync,
  input: { taskId: string; runId?: string | null; kind: string; payload?: unknown; now?: string | Date },
): EventRecord {
  return withTransaction(db, () => {
    const at = isoNow(input.now)
    const runScoped = input.runId != null || isRunLevelEventKind(input.kind)
    if (runScoped) {
      if (input.runId == null) throw new Error(`run-level event '${input.kind}' requires runId`)
      checkRun(db, input.taskId, input.runId, at)
    }
    return appendEventTx(db, input.taskId, input.runId ?? null, input.kind, input.payload, at)
  })
}

// 运行级事件统一使用前缀登记；role.* 与 pipeline.* 覆盖七角色流水线全部运行事件，
// 任务级事件（task.created/task.gate_verified/task.note/task.<state> 等）不属于这些前缀。
function isRunLevelEventKind(kind: string): boolean {
  return (
    kind === 'task.claimed' ||
    kind === 'result' ||
    ['executor.', 'p3.', 'run.', 'role.', 'pipeline.', 'permission.'].some((prefix) => kind.startsWith(prefix))
  )
}

export function listEvents(db: DatabaseSync, taskId: string, afterSeq = 0): EventRecord[] {
  return (
    db
      .prepare('SELECT * FROM events WHERE task_id = ? AND seq > ? ORDER BY seq ASC')
      .all(taskId, afterSeq) as Row[]
  ).map(rowToEvent)
}

export function listRuns(db: DatabaseSync, taskId: string): RunRecord[] {
  return (db.prepare('SELECT * FROM runs WHERE task_id = ? ORDER BY attempt ASC').all(taskId) as Row[]).map(
    rowToRun,
  )
}

export function listTransitions(db: DatabaseSync, taskId: string): Row[] {
  return db.prepare('SELECT * FROM task_transitions WHERE task_id = ? ORDER BY id ASC').all(taskId) as Row[]
}

export function recordArtifact(
  db: DatabaseSync,
  input: Parameters<typeof recordArtifactTx>[1],
): ArtifactRecord {
  return withTransaction(db, () => {
    const now = isoNow(input.now)
    if (input.runId == null) throw new Error('run-level artifact requires runId')
    checkRun(db, input.taskId, input.runId, now)
    return recordArtifactTx(db, { ...input, now })
  })
}

function recordArtifactTx(
  db: DatabaseSync,
  input: {
    taskId: string
    runId?: string | null
    kind: string
    path: string
    sha256: string
    commitSha?: string | null
    sizeBytes?: number | null
    now?: string | Date
  },
): ArtifactRecord {
  const now = isoNow(input.now)
  db.prepare(
    `INSERT INTO artifacts(task_id, run_id, kind, path, sha256, commit_sha, size_bytes, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(task_id, path, sha256) DO NOTHING`,
  ).run(
    input.taskId,
    input.runId ?? null,
    input.kind,
    input.path,
    input.sha256,
    input.commitSha ?? null,
    input.sizeBytes ?? null,
    now,
  )
  const row = db
    .prepare('SELECT * FROM artifacts WHERE task_id = ? AND path = ? AND sha256 = ?')
    .get(input.taskId, input.path, input.sha256) as Row
  return rowToArtifact(row)
}

export function listArtifacts(db: DatabaseSync, taskId: string): ArtifactRecord[] {
  return (db.prepare('SELECT * FROM artifacts WHERE task_id = ? ORDER BY id ASC').all(taskId) as Row[]).map(
    rowToArtifact,
  )
}

export function registerWorkerHeartbeat(
  db: DatabaseSync,
  input: {
    workerId: string
    instanceId?: string
    pid: number
    state: string
    now?: string | Date
    startedAt?: string
    meta?: unknown
  },
): void {
  const now = isoNow(input.now)
  const instanceId = input.instanceId ?? randomUUID()
  db.prepare(
    `INSERT INTO worker_heartbeats(worker_id, instance_id, pid, state, last_seen_at, started_at, meta_json)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(worker_id) DO UPDATE SET
       instance_id = excluded.instance_id,
       pid = excluded.pid,
       state = excluded.state,
       last_seen_at = excluded.last_seen_at,
       started_at = excluded.started_at,
       meta_json = excluded.meta_json`,
  ).run(
    input.workerId,
    instanceId,
    input.pid,
    input.state,
    now,
    input.startedAt ?? now,
    jsonOrNull(input.meta),
  )
}

export function updateWorkerHeartbeat(
  db: DatabaseSync,
  input: {
    workerId: string
    instanceId: string
    pid: number
    state: string
    now?: string | Date
    meta?: unknown
  },
): boolean {
  const now = isoNow(input.now)
  const result = db
    .prepare(
      `UPDATE worker_heartbeats SET pid = ?, state = ?, last_seen_at = ?, meta_json = ?
       WHERE worker_id = ? AND instance_id = ?`,
    )
    .run(input.pid, input.state, now, jsonOrNull(input.meta), input.workerId, input.instanceId)
  return Number(result.changes) === 1
}

// 兼容旧调用：注册语义（启动时替换当前实例）
export function upsertWorkerHeartbeat(
  db: DatabaseSync,
  input: Parameters<typeof registerWorkerHeartbeat>[1],
): void {
  registerWorkerHeartbeat(db, input)
}

export function listWorkerHeartbeats(db: DatabaseSync): Row[] {
  return db.prepare('SELECT * FROM worker_heartbeats ORDER BY worker_id ASC').all() as Row[]
}

export type CompetitionInput = {
  platform: string
  slug: string
  title: string
  status: string
  publishedAt?: string | null
  deadline?: string | null
  feeStatus: 'free' | 'paid' | 'unknown'
  feeUsd?: number | null
  ruleVersion?: string | null
  ruleSha256?: string | null
  dataFetchedAt: string
  boardStale?: boolean
  eligibilityVerdict: string
  requirementsDigest?: string | null
  now?: string | Date
}

export function upsertCompetition(db: DatabaseSync, input: CompetitionInput): void {
  const now = isoNow(input.now)
  db.prepare(
    `INSERT INTO competitions(
      platform, slug, title, status, published_at, deadline, fee_status, fee_usd,
      rule_version, rule_sha256, data_fetched_at, board_stale, eligibility_verdict,
      requirements_digest, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(platform, slug) DO UPDATE SET
      title = excluded.title, status = excluded.status, published_at = excluded.published_at,
      deadline = excluded.deadline, fee_status = excluded.fee_status, fee_usd = excluded.fee_usd,
      rule_version = excluded.rule_version, rule_sha256 = excluded.rule_sha256,
      data_fetched_at = excluded.data_fetched_at, board_stale = excluded.board_stale,
      eligibility_verdict = excluded.eligibility_verdict, requirements_digest = excluded.requirements_digest,
      updated_at = excluded.updated_at`,
  ).run(
    input.platform,
    input.slug,
    input.title,
    input.status,
    input.publishedAt ?? null,
    input.deadline ?? null,
    input.feeStatus,
    input.feeUsd ?? null,
    input.ruleVersion ?? null,
    input.ruleSha256 ?? null,
    input.dataFetchedAt,
    input.boardStale ? 1 : 0,
    input.eligibilityVerdict,
    input.requirementsDigest ?? null,
    now,
    now,
  )
}
