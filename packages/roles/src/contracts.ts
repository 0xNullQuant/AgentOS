import { z } from 'zod'
import { roles, taskSchema } from '../../../src/p1/roles.ts'

const role = z.enum(roles)
const model = z.string().max(128).regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/)
  .refine(name => !Object.hasOwn(Object.prototype, name))
const count = z.int().nonnegative()
const tokens = {
  input_tokens: count, cached_input_tokens: count, output_tokens: count, reasoning_output_tokens: count,
}
const usage = { ...tokens, cache_write_input_tokens: count }
const calls = { calls: count, failedCalls: count }

// Keep the legacy task ID and requirement checks. Algorithm routing exists,
// but no executor can yet produce a verified algorithm result.
export const webInput = z.strictObject({
  task: taskSchema.safeExtend({ kind: z.literal('game').optional() }),
  models: z.partialRecord(role, model).optional(),
  fallbackModels: z.partialRecord(role, model).optional(),
  efforts: z.partialRecord(role, z.enum(['none', 'minimal', 'low', 'medium', 'high', 'xhigh'])).optional(),
  maxAttemptsPerRole: z.int().min(1).max(5).optional(),
  maxRounds: z.int().min(1).max(10).optional(),
  timeoutMs: z.int().min(1).max(3_600_000).optional(),
  minRemainingMs: count.max(86_400_000).optional(),
  deadline: z.iso.datetime({ offset: true }).optional(),
})

export const webOutput = z.strictObject({
  verdict: z.enum(['pass', 'block']).nullable(),
  rounds: count,
  rolesCompleted: count.max(roles.length),
  usageTotal: z.strictObject(usage),
  cost: z.strictObject({
    ...calls, ...usage, uncached_input_tokens: count, retryCalls: count, reworkCalls: count, truncatedRuns: count,
    byModel: z.record(model, z.strictObject({ ...calls, ...tokens })),
  }),
  routing: z.strictObject({
    kind: z.literal('game'),
    roles: z.array(role),
    skipped: z.array(z.strictObject({ role, reason: z.string() })),
    dependencies: z.partialRecord(role, z.array(role)),
    inputVersions: z.strictObject({
      taskHash: z.string(),
      skills: z.partialRecord(role, z.strictObject({ version: z.string(), skillSha256: z.string() })),
    }),
  }),
  reconciliation: z.strictObject({
    validEntries: count, invalidatedFrom: count.nullable(), reasons: z.array(z.string()),
  }).nullable(),
  artifactCommit: z.string().min(1).nullable(),
  reason: z.string().min(1).nullable(),
  workspace: z.string().min(1),
}).refine(report => report.verdict === 'pass'
  ? report.reason === null && report.artifactCommit !== null && report.rolesCompleted === roles.length
  : report.reason !== null)
export { roles, type Role } from '../../../src/p1/roles.ts'
