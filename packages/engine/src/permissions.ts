import { z } from 'zod'
import { PermissionDenied, toolActions, type ToolAction } from '@agentos/shared'
import { roles, type Role } from '@agentos/roles/contracts'
import type { TaskRecord } from '@agentos/db'
import type { ExecutorType } from './contracts.ts'

const actions = z.array(z.enum(toolActions))
const project = z.strictObject({
  source: z.string().min(1),
  scope: z.string().min(1),
  allow: actions,
  roles: z.partialRecord(z.enum(roles), actions).optional(),
})

type Executor = ExecutorType | 'legacy.cli'
type Actor = Role | 'Worker'
export type Authorize = (action: ToolAction, actor?: Actor) => void

// A deployment policy can only narrow the built-in grants. No current
// executor or role owns a network request or external-write capability.
function builtIn(executor: Executor, actor: Actor, action: ToolAction) {
  if (actor === 'Worker') {
    return action === 'workspace.read' || action === 'workspace.write' || action === 'process.run' ||
      (executor === 'legacy.cli' && action === 'process.fork')
  }
  return executor === 'web.pipeline' && roles.includes(actor) && (
    action === 'model.invoke' ||
    (actor === 'Developer' && action === 'repository.commit') ||
    (actor === 'Tester' && action === 'browser.offline')
  )
}

export function toolPolicy(
  task: Pick<TaskRecord, 'source' | 'scope'>,
  executor: Executor,
  config = process.env.AGENTOS_TOOL_POLICY,
): Authorize {
  let rule: z.infer<typeof project> | undefined
  if (config !== undefined) {
    try {
      const matches = z.array(project).parse(JSON.parse(config))
        .filter(item => item.source === task.source && item.scope === task.scope)
      if (matches.length > 1) throw new Error()
      rule = matches[0] ?? { source: task.source, scope: task.scope, allow: [] }
    } catch {
      throw new PermissionDenied('policy.invalid')
    }
  }
  return (action, actor = 'Worker') => {
    const subset = actor === 'Worker' ? undefined : rule?.roles?.[actor]
    if (!builtIn(executor, actor, action) || (rule && !rule.allow.includes(action)) ||
        (subset && !subset.includes(action))) {
      throw new PermissionDenied(action, actor)
    }
  }
}
