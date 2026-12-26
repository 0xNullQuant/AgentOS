import { assertNoCredentials } from '@agentos/shared'
import type { DatabaseSync } from 'node:sqlite'
import { createTask as persist, type CreateTaskInput as StorageInput } from '@agentos/db'
import { webInput, webOutput } from '@agentos/roles/contracts'
import { z } from 'zod'

const timeoutMs = z.int().min(1).max(3_600_000).optional()
export const executors = Object.freeze({
  'markdown.headings': {
    input: z.strictObject({ text: z.string().max(256_000), timeoutMs }),
    output: z.strictObject({ headings: z.int().nonnegative() }),
  },
  'node.version': {
    input: z.strictObject({ timeoutMs }),
    output: z.strictObject({ node: z.string().regex(/^v\d+\.\d+\.\d+$/) }),
  },
  'web.pipeline': { input: webInput, output: webOutput },
})

export type ExecutorType = keyof typeof executors
export type TaskPayload = {
  [T in ExecutorType]: { version: 1; type: T; input: z.infer<(typeof executors)[T]['input']> }
}[ExecutorType]

export class ContractError extends Error {
  readonly code: string
  constructor(code: string) {
    super(code)
    this.code = code
  }
}

// Never put untrusted field names, command lines, or validation details into events.
const envelope = z.strictObject({ version: z.literal(1), type: z.string(), input: z.unknown() })
export function validatePayload(value: unknown): TaskPayload {
  const parsed = envelope.safeParse(value)
  if (!parsed.success) throw new ContractError('execution_spec_invalid')
  const { type, input } = parsed.data
  if (!Object.hasOwn(executors, type)) throw new ContractError('execution_type_unknown')
  const checked = executors[type as ExecutorType].input.safeParse(input)
  if (!checked.success) throw new ContractError('execution_input_invalid')
  assertNoCredentials(checked.data)
  return { version: 1, type, input: checked.data } as TaskPayload
}

export function validateOutput<T extends ExecutorType>(type: T, output: unknown) {
  const parsed = executors[type].output.safeParse(output)
  if (!parsed.success) throw new ContractError('execution_output_invalid')
  return parsed.data as z.infer<(typeof executors)[T]['output']>
}

// Public enqueue always stores the validated copy. Low-level DB records and
// queues from previous releases are checked again by the consuming Worker.
export type CreateTaskInput = Omit<StorageInput, 'payload'> & { payload: TaskPayload }

export function createTask(db: DatabaseSync, input: CreateTaskInput) {
  assertNoCredentials([input.title, input.taskKey, input.scope])
  return persist(db, { ...input, payload: validatePayload(input.payload) })
}
