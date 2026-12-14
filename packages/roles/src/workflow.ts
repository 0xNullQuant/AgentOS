import type { Role, TaskSpec } from './types.ts'

export const SEVEN_ROLES: Role[] = [
  'Manager',
  'Researcher',
  'Product',
  'Designer',
  'Developer',
  'Tester',
  'Reviewer',
]

export const ALGORITHM_ROLES: Role[] = ['Manager', 'Developer', 'Tester', 'Reviewer']

export function workflowForTask(task: TaskSpec): Role[] {
  return (task.kind ?? 'game') === 'algorithm' ? ALGORITHM_ROLES : SEVEN_ROLES
}

export function requiredFor(workflow: Role[], role: Role): Role[] {
  const index = workflow.indexOf(role)
  if (index < 0) throw new Error(`role not in workflow: ${role}`)
  return workflow.slice(0, index)
}

export function isSkipped(workflow: Role[], role: Role): boolean {
  return !workflow.includes(role)
}
