import type { DatabaseSync } from 'node:sqlite'
import { MAKEFUN_PLATFORM } from '@agentos/shared'
import {
  appendEvent,
  createTask,
  upsertCompetition,
  type TaskRecord,
} from '@agentos/db'
import {
  verifyCompetitionForTask,
  type GateResult,
  type TaskGateOptions,
} from '@agentos/makefun'

export type CreateTaskForCompetitionOptions = TaskGateOptions & {
  platform?: string
  priority?: number
  maxAttempts?: number
  payload?: unknown
}

export async function createTaskForCompetition(
  db: DatabaseSync,
  slug: string,
  options: CreateTaskForCompetitionOptions = {},
): Promise<{ task: TaskRecord; created: boolean; gate: GateResult }> {
  const gate = await verifyCompetitionForTask(slug, options)
  const platform = options.platform ?? MAKEFUN_PLATFORM
  upsertCompetition(db, {
    platform,
    slug: gate.slug,
    title: gate.title,
    status: gate.record.status,
    publishedAt: gate.record.publishedAt ?? null,
    deadline: gate.decision.entriesClose ?? gate.record.deadline ?? null,
    feeStatus: gate.decision.feeStatus,
    feeUsd: gate.decision.feeUsd,
    ruleVersion: gate.rules.version,
    ruleSha256: gate.rules.skillSha256,
    dataFetchedAt: gate.dataFetchedAt,
    boardStale: false,
    eligibilityVerdict: gate.decision.verdict,
    requirementsDigest: gate.decision.requirementsDigest ?? null,
  })
  const { task, created } = createTask(db, {
    platform,
    competitionSlug: gate.slug,
    title: gate.title,
    priority: options.priority,
    maxAttempts: options.maxAttempts,
    payload: options.payload,
  })
  if (created) {
    appendEvent(db, {
      taskId: task.id,
      kind: 'task.gate_verified',
      payload: {
        dataFetchedAt: gate.dataFetchedAt,
        eligibilityFetchedAt: gate.eligibilityFetchedAt,
        refreshAttempts: gate.refreshAttempts,
        rulesVersion: gate.rules.version,
        rulesSha256: gate.rules.skillSha256,
      },
    })
  }
  return { task, created, gate }
}
