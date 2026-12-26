import { isAbsolute, resolve } from 'node:path'
import type { TaskRecord } from '@agentos/db'
import { ContractError, validateOutput, validatePayload, type TaskPayload } from '@agentos/engine'
import { z } from 'zod'

const argument = z.string().refine(v => !v.includes('\0'))
const exactCommand = z.strictObject({
  command: argument.refine(isAbsolute),
  args: z.array(argument),
  input: z.string().max(256_000).optional(),
})
const legacySpec = exactCommand.extend({
  timeoutMs: z.int().min(1).max(3_600_000).optional(),
  killGraceMs: z.int().min(1).max(30_000).optional(),
})
const rules = z.array(exactCommand.extend({
  source: z.string().min(1), scope: z.string().min(1),
  allowFork: z.boolean().optional(),
  readScript: argument.refine(isAbsolute).optional(),
}).refine(rule => !rule.readScript || (rule.args[0] === rule.readScript && /\.[cm]?js$/.test(rule.readScript))))

function legacyPolicy() {
  try {
    return rules.parse(JSON.parse(process.env.AGENTOS_LEGACY_CLI_ALLOWLIST ?? '[]'))
  } catch {
    console.warn('Invalid legacy CLI policy. No custom commands enabled.')
    return []
  }
}
const allowed = legacyPolicy()

export type CliPlan = {
  type: 'markdown.headings' | 'node.version' | 'legacy.cli'
  job: z.infer<typeof legacySpec>
  allowFork?: boolean
  readScript?: string
}
type WebPlan = Extract<TaskPayload, { type: 'web.pipeline' }>

function resolveTask(spec: TaskPayload): CliPlan | WebPlan {
  switch (spec.type) {
    case 'web.pipeline': return spec
    case 'markdown.headings':
      return {
        type: spec.type,
        job: {
          command: process.execPath, args: [resolve(import.meta.dirname, 'count-headings.mjs')],
          input: spec.input.text, timeoutMs: spec.input.timeoutMs,
        },
      }
    case 'node.version':
      return { type: spec.type, job: { command: process.execPath, args: ['--version'], timeoutMs: spec.input.timeoutMs } }
  }
}

export function planExecution(task: TaskRecord): CliPlan | WebPlan {
  if (task.payloadJson === null) throw new ContractError('execution_spec_missing')
  let value: unknown
  try {
    value = JSON.parse(task.payloadJson)
  } catch {
    throw new ContractError('execution_spec_invalid')
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ContractError('execution_spec_invalid')
  const raw = value as Record<string, unknown>
  // A version marker always selects the strict contract. Never fall through
  // to legacy command execution on unknown types or validation errors.
  if (Object.hasOwn(raw, 'version')) return resolveTask(validatePayload(raw))
  if (Object.hasOwn(raw, 'type')) {
    const { type, ...input } = raw
    if (type !== 'p3') throw new ContractError('execution_type_unknown')
    if (!input.task) throw new ContractError('execution_spec_missing')
    const plan = resolveTask(validatePayload({ version: 1, type: 'web.pipeline', input }))
    // Legacy checkpoint hashes use the original JSON field order.
    if (plan.type === 'web.pipeline') plan.input.task = input.task as WebPlan['input']['task']
    return plan
  }
  if (!Object.hasOwn(raw, 'command')) throw new ContractError('execution_spec_missing')
  const parsed = legacySpec.safeParse(raw)
  if (!parsed.success) throw new ContractError('execution_spec_invalid')
  const job = parsed.data
  if (job.command === process.execPath && job.args.length === 1 &&
      ['-v', '--version'].includes(job.args[0]) && job.input === undefined) {
    return { type: 'node.version', job }
  }
  const match = allowed.find(rule =>
    rule.source === task.source && rule.scope === task.scope && rule.command === job.command &&
    rule.input === job.input && rule.args.length === job.args.length &&
    rule.args.every((arg, index) => arg === job.args[index]))
  if (!match) throw new ContractError('execution_command_denied')
  return { type: 'legacy.cli', job, allowFork: match.allowFork, readScript: match.readScript }
}

export function cliOutput(type: CliPlan['type'], stdout: string) {
  switch (type) {
    case 'node.version': return validateOutput(type, { node: stdout.trim() })
    case 'markdown.headings': {
      let output: unknown
      try {
        output = JSON.parse(stdout)
      } catch {
        throw new ContractError('execution_output_invalid')
      }
      return validateOutput(type, output)
    }
    case 'legacy.cli': return { completed: true }
  }
}
