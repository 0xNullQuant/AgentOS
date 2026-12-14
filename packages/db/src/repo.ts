import { createHash, randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import {
  assertTransition,
  isIsoWithZone,
  type TaskState,
} from '@agentos/shared'
import { withTransaction } from './database.ts'

export type TaskRecord = {
  id: string
  platform: string
  competitionSlug: string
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
    platform: asString(row.platform),
    competitionSlug: asString(row.competition_slug),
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
  const value = now === undefined ? new Date().toISOString() : typeof now === 'string' ? now : now.toISOString()
  if (!isIsoWithZone(value)) throw new Error(`invalid timestamp: ${value}`)
  return value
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
    .prepare('INSERT INTO events(task_id, run_id, seq, kind, payload_json, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(taskId, runId, seq, kind, jsonOrNull(payload), now)
  const rowDb = db.prepare('SELECT * FROM events WHERE id = ?').get(result.lastInsertRowid) as Row
  return rowToEvent(rowDb)
}

export type CreateTaskInput = {
  id?: string
  platform: string
  competitionSlug: string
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
  const row = db
    .prepare('SELECT * FROM tasks WHERE platform = ? AND competition_slug = ?')
    .get(platform, competitionSlug) as Row | undefined
  return row ? rowToTask(row) : null
}

export function listTasks(db: DatabaseSync): TaskRecord[] {
  return (db.prepare('SELECT * FROM tasks ORDER BY created_at ASC, id ASC').all() as Row[]).map(rowToTask)
}

export function createTask(
  db: DatabaseSync,
  input: CreateTaskInput,
): { task: TaskRecord; created: boolean } {
  if (!input.platform || !input.competitionSlug || !input.title) {
    throw new Error('platform, competitionSlug and title are required')
  }
  const maxAttempts = input.maxAttempts ?? 2
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1) throw new Error('maxAttempts must be >= 1')
  const priority = input.priority ?? 0
  if (!Number.isInteger(priority)) throw new Error('priority must be an integer')
  const now = isoNow(input.now)

  return withTransaction(db, () => {
    const existing = getTaskByCompetition(db, input.platform, input.competitionSlug)
    if (existing) return { task: existing, created: false }
    const id = input.id ?? randomUUID()
    db.prepare(
      `INSERT INTO tasks(
        id, platform, competition_slug, title, state, priority, max_attempts, attempt_count,
        payload_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, 'queued', ?, ?, 0, ?, ?, ?)`,
    ).run(
      id,
      input.platform,
      input.competitionSlug,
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
    appendEventTx(db, id, null, 'task.created', {
      platform: input.platform,
      competitionSlug: input.competitionSlug,
    }, now)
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
    resultSha256 = createHash('sha256').update(resultJson ?? '').digest('hex')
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
  appendEventTx(db, task.id, null, `task.${input.to}`, {
    from: task.state,
    to: input.to,
    reason: input.reason ?? null,
    failureCode: input.failureCode ?? null,
  }, now)
  return getTask(db, task.id)!
}

export function transitionTask(db: DatabaseSync, input: TransitionInput): TaskRecord {
  return withTransaction(db, () => applyTransitionTx(db, input))
}

export type ClaimInput = {
  workerId: string
  leaseMs: number
  maxActivePerPlatform?: number
  role?: string
  now?: string | Date
}

export type ClaimedTask = { task: TaskRecord; run: RunRecord; attempt: number }

export function claimNext(db: DatabaseSync, input: ClaimInput): ClaimedTask | null {
  if (!input.workerId) throw new Error('workerId required')
  if (!Number.isFinite(input.leaseMs) || input.leaseMs <= 0) throw new Error('leaseMs must be > 0')
  const maxActive = input.maxActivePerPlatform ?? 1
  if (!Number.isInteger(maxActive) || maxActive < 1) throw new Error('maxActivePerPlatform must be >= 1')
  const nowDate = input.now === undefined ? new Date() : typeof input.now === 'string' ? new Date(input.now) : input.now
  const now = isoNow(nowDate)
  const leaseUntil = new Date(nowDate.getTime() + input.leaseMs).toISOString()

  return withTransaction(db, () => {
    const runningRows = db
      .prepare("SELECT platform, COUNT(*) AS count FROM tasks WHERE state = 'running' GROUP BY platform")
      .all() as Row[]
    const runningByPlatform = new Map<string, number>()
    for (const row of runningRows) runningByPlatform.set(asString(row.platform), asNumber(row.count))

    const queued = db
      .prepare(
        `SELECT * FROM tasks
         WHERE state = 'queued' AND attempt_count < max_attempts
         ORDER BY priority DESC, created_at ASC, id ASC`,
      )
      .all() as Row[]
    const selected = queued
      .map(rowToTask)
      .find((task) => (runningByPlatform.get(task.platform) ?? 0) < maxActive)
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

export function renewLease(
  db: DatabaseSync,
  input: { taskId: string; workerId: string; leaseMs: number; now?: string | Date },
): { renewed: boolean; leaseUntil: string | null } {
  const nowDate = input.now === undefined ? new Date() : typeof input.now === 'string' ? new Date(input.now) : input.now
  const now = isoNow(nowDate)
  const leaseUntil = new Date(nowDate.getTime() + input.leaseMs).toISOString()
  const result = db
    .prepare(
      `UPDATE tasks SET lease_until = ?, updated_at = ?
       WHERE id = ? AND state = 'running' AND lease_owner = ?`,
    )
    .run(leaseUntil, now, input.taskId, input.workerId)
  return { renewed: Number(result.changes) === 1, leaseUntil: Number(result.changes) === 1 ? leaseUntil : null }
}

export type ReclaimAction = {
  taskId: string
  action: 'requeued' | 'failed'
  attemptCount: number
  reason: string
}

export function reclaimExpiredLeases(
  db: DatabaseSync,
  input: { now?: string | Date } = {},
): ReclaimAction[] {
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

export function completeRun(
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
  const now = isoNow(input.now)
  return withTransaction(db, () =>
    appendEventTx(db, input.taskId, input.runId ?? null, input.kind, input.payload, now),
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
  return (
    db.prepare('SELECT * FROM runs WHERE task_id = ? ORDER BY attempt ASC').all(taskId) as Row[]
  ).map(rowToRun)
}

export function listTransitions(db: DatabaseSync, taskId: string): Row[] {
  return db
    .prepare('SELECT * FROM task_transitions WHERE task_id = ? ORDER BY id ASC')
    .all(taskId) as Row[]
}

export function recordArtifact(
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
  return (
    db.prepare('SELECT * FROM artifacts WHERE task_id = ? ORDER BY id ASC').all(taskId) as Row[]
  ).map(rowToArtifact)
}

export function upsertWorkerHeartbeat(
  db: DatabaseSync,
  input: { workerId: string; pid: number; state: string; now?: string | Date; startedAt?: string; meta?: unknown },
): void {
  const now = isoNow(input.now)
  db.prepare(
    `INSERT INTO worker_heartbeats(worker_id, pid, state, last_seen_at, started_at, meta_json)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(worker_id) DO UPDATE SET
       pid = excluded.pid, state = excluded.state, last_seen_at = excluded.last_seen_at,
       meta_json = excluded.meta_json`,
  ).run(input.workerId, input.pid, input.state, now, input.startedAt ?? now, jsonOrNull(input.meta))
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
