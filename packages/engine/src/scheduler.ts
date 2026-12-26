import type { DatabaseSync } from 'node:sqlite'
import {
  claimNext,
  finishClaim,
  withActiveRun,
  type Publication,
  getTask,
  reclaimExpiredLeases,
  renewLease,
  transitionTask,
  type ClaimedTask,
  type ReclaimAction,
  type TaskRecord,
} from '@agentos/db'
import { assertTransition, type TaskState } from '@agentos/shared'

export type SchedulerOptions = {
  workerId: string
  leaseMs?: number
  allowedSources?: readonly string[]
  maxActivePerScope?: number
  maxActivePerPlatform?: number
  role?: string
  now?: () => Date
}

export class TaskScheduler {
  db: DatabaseSync
  workerId: string
  leaseMs: number
  allowedSources?: readonly string[]
  maxActivePerScope: number
  role: string
  now: () => Date

  constructor(db: DatabaseSync, options: SchedulerOptions) {
    if (!options.workerId) throw new Error('workerId required')
    this.db = db
    this.workerId = options.workerId
    this.leaseMs = options.leaseMs ?? 30_000
    this.allowedSources = options.allowedSources
    this.maxActivePerScope = options.maxActivePerScope ?? options.maxActivePerPlatform ?? 1
    this.role = options.role ?? 'executor'
    this.now = options.now ?? (() => new Date())
  }

  reclaimExpired(now: Date = this.now()): ReclaimAction[] {
    return reclaimExpiredLeases(this.db, { now })
  }

  claim(now?: Date): ClaimedTask | null {
    return claimNext(this.db, {
      workerId: this.workerId,
      leaseMs: this.leaseMs,
      allowedSources: this.allowedSources,
      maxActivePerScope: this.maxActivePerScope,
      role: this.role,
      now: now ?? this.now,
    })
  }

  tick(now?: Date): { reclaimed: ReclaimAction[]; claimed: ClaimedTask | null } {
    const reclaimed = this.reclaimExpired(now)
    const claimed = this.claim(now)
    return { reclaimed, claimed }
  }

  private key(c: ClaimedTask) {
    return { taskId: c.task.id, workerId: this.workerId, runId: c.run.id, attempt: c.attempt }
  }

  renew(c: ClaimedTask, now?: Date): boolean {
    return renewLease(this.db, { ...this.key(c), leaseMs: this.leaseMs, now: now ?? this.now }).renewed
  }

  guarded<T>(c: ClaimedTask, action: () => T): T {
    return withActiveRun(this.db, this.key(c), this.now, action)
  }

  complete(c: ClaimedTask, result: unknown, now?: Date, publication?: Publication): TaskRecord {
    return finishClaim(this.db, this.key(c), now ?? this.now, { to: 'completed', result }, publication)
  }

  fail(
    c: ClaimedTask,
    input: {
      failureCode: string
      error: string
      runStatus?: 'failed' | 'timeout' | 'cancelled'
      exitCode?: number | null
    },
    now?: Date,
    publication?: Publication,
  ): TaskRecord {
    return finishClaim(
      this.db,
      this.key(c),
      now ?? this.now,
      {
        to: 'failed',
        code: input.failureCode,
        error: input.error,
        status: input.runStatus,
        exitCode: input.exitCode,
      },
      publication,
    )
  }

  pause(c: ClaimedTask, reason: string, now?: Date, publication?: Publication): TaskRecord {
    return finishClaim(this.db, this.key(c), now ?? this.now, { to: 'paused', code: reason }, publication)
  }

  release(c: ClaimedTask, reason = 'worker_shutdown', now?: Date): TaskRecord {
    return finishClaim(this.db, this.key(c), now ?? this.now, { to: 'queued', code: reason })
  }

  transition(
    taskId: string,
    to: TaskState,
    reason?: string,
    actor = 'system',
    now: Date = this.now(),
  ): TaskRecord {
    const task = getTask(this.db, taskId)
    if (!task) throw new Error(`task not found: ${taskId}`)
    assertTransition(task.state, to)
    return transitionTask(this.db, {
      taskId,
      to,
      actor,
      reason,
      now,
    })
  }
}
