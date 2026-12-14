export const SERVICE_NAME = 'agentos'
export const PACKAGE_VERSION = '0.2.0'
export const MAKEFUN_PLATFORM = 'make.fun'

export function nowIso(now: Date = new Date()): string {
  return now.toISOString()
}

export function isIsoWithZone(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) &&
    Number.isFinite(Date.parse(value))
  )
}

export const TASK_STATES = [
  'queued',
  'running',
  'paused',
  'completed',
  'failed',
  'cancelled',
] as const
export type TaskState = (typeof TASK_STATES)[number]

export const TERMINAL_TASK_STATES: readonly TaskState[] = ['completed', 'failed', 'cancelled']

const ALLOWED_TRANSITIONS: Record<TaskState, readonly TaskState[]> = {
  queued: ['running', 'paused', 'cancelled'],
  running: ['queued', 'completed', 'failed', 'paused', 'cancelled'],
  paused: ['queued', 'cancelled'],
  completed: [],
  failed: [],
  cancelled: [],
}

export class InvalidTransitionError extends Error {
  from: TaskState
  to: TaskState
  constructor(from: TaskState, to: TaskState) {
    super(`invalid task transition: ${from} -> ${to}`)
    this.name = 'InvalidTransitionError'
    this.from = from
    this.to = to
  }
}

export function canTransition(from: TaskState, to: TaskState): boolean {
  return ALLOWED_TRANSITIONS[from]?.includes(to) ?? false
}

export function assertTransition(from: TaskState, to: TaskState): void {
  if (!canTransition(from, to)) throw new InvalidTransitionError(from, to)
}
