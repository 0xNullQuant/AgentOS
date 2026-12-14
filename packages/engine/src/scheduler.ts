import type { DatabaseSync } from 'node:sqlite'
import {
  claimNext,
  completeRun,
  getTask,
  reclaimExpiredLeases,
  renewLease,
  transitionTask,
  type ClaimedTask,
  type ReclaimAction,
  type RunRecord,
  type TaskRecord,
} from '@agentos/db'
import { assertTransition, type TaskState } from '@agentos/shared'

export type SchedulerOptions = {
  workerId: string
  leaseMs?: number
  maxActivePerPlatform?: number
  role?: string
  now?: () => Date
}

export class TaskScheduler {
  db: DatabaseSync
  workerId: string
  leaseMs: number
  maxActivePerPlatform: number
  role: string
  now: () => Date

  constructor(db: DatabaseSync, options: SchedulerOptions) {
    if (!options.workerId) throw new Error('workerId required')
    this.db = db
    this.workerId = options.workerId
    this.leaseMs = options.leaseMs ?? 30_000
    this.maxActivePerPlatform = options.maxActivePerPlatform ?? 1
    this.role = options.role ?? 'executor'
    this.now = options.now ?? (() => new Date())
  }

  reclaimExpired(now: Date = this.now()): ReclaimAction[] {
    return reclaimExpiredLeases(this.db, { now })
  }

  claim(now: Date = this.now()): ClaimedTask | null {
    return claimNext(this.db, {
      workerId: this.workerId,
      leaseMs: this.leaseMs,
      maxActivePerPlatform: this.maxActivePerPlatform,
      role: this.role,
      now,
    })
  }

  tick(now: Date = this.now()): { reclaimed: ReclaimAction[]; claimed: ClaimedTask | null } {
    const reclaimed = this.reclaimExpired(now)
    const claimed = this.claim(now)
    return { reclaimed, claimed }
  }

  renew(taskId: string, now: Date = this.now()): boolean {
    return renewLease(this.db, {
      taskId,
      workerId: this.workerId,
      leaseMs: this.leaseMs,
      now,
    }).renewed
  }

  complete(claimed: ClaimedTask, result: unknown, now: Date = this.now()): TaskRecord {
    const task = transitionTask(this.db, {
      taskId: claimed.task.id,
      to: 'completed',
      actor: this.workerId,
      leaseOwner: this.workerId,
      result,
      now,
    })
    completeRun(this.db, {
      runId: claimed.run.id,
      status: 'completed',
      exitCode: 0,
      now,
    })
    return task
  }

  fail(
    claimed: ClaimedTask,
    input: {
      failureCode: string
      error: string
      runStatus?: RunRecord['status']
      exitCode?: number | null
    },
    now: Date = this.now(),
  ): TaskRecord {
    const task = transitionTask(this.db, {
      taskId: claimed.task.id,
      to: 'failed',
      actor: this.workerId,
      leaseOwner: this.workerId,
      reason: input.failureCode,
      failureCode: input.failureCode,
      lastError: input.error,
      now,
    })
    completeRun(this.db, {
      runId: claimed.run.id,
      status: input.runStatus ?? 'failed',
      exitCode: input.exitCode ?? null,
      errorCode: input.failureCode,
      errorMessage: input.error,
      now,
    })
    return task
  }

  release(claimed: ClaimedTask, reason = 'worker_shutdown', now: Date = this.now()): TaskRecord {
    completeRun(this.db, {
      runId: claimed.run.id,
      status: 'cancelled',
      errorCode: reason,
      errorMessage: reason,
      now,
    })
    if (claimed.task.attemptCount >= claimed.task.maxAttempts) {
      return transitionTask(this.db, {
        taskId: claimed.task.id,
        to: 'failed',
        actor: this.workerId,
        leaseOwner: this.workerId,
        reason,
        failureCode: 'max_attempts',
        lastError: `${reason}; max attempts reached`,
        now,
      })
    }
    return transitionTask(this.db, {
      taskId: claimed.task.id,
      to: 'queued',
      actor: this.workerId,
      leaseOwner: this.workerId,
      reason,
      now,
    })
  }

  transition(taskId: string, to: TaskState, reason?: string, actor = 'system', now: Date = this.now()): TaskRecord {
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
