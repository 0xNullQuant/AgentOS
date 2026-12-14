import { digest, type Role, type TaskSpec } from './types.ts'
import { loadRole } from './skills.ts'
import { requiredFor, workflowForTask, SEVEN_ROLES } from './workflow.ts'

export type RoutingSkip = { role: Role; reason: string }

export type RoutingPlan = {
  kind: 'game' | 'algorithm'
  roles: Role[]
  skipped: RoutingSkip[]
  dependencies: Partial<Record<Role, Role[]>>
  inputVersions: {
    taskHash: string
    skills: Partial<Record<Role, { version: string; skillSha256: string }>>
  }
}

const SKIP_REASONS: Partial<Record<Role, string>> = {
  Researcher: '算法题只需要公开赛题材料，不启用独立调研角色',
  Product: '算法题以程序输入输出为验收目标，不启用产品方案角色',
  Designer: '算法题无界面交付，不启用设计角色',
}

export function buildRoutingPlan(task: TaskSpec): RoutingPlan {
  const kind = task.kind ?? 'game'
  const roles = workflowForTask(task)
  if (roles.length === 0) throw new Error('routing plan has no roles')
  const skipped: RoutingSkip[] = SEVEN_ROLES.filter((role) => !roles.includes(role)).map((role) => ({
    role,
    reason: SKIP_REASONS[role] ?? '该任务类型不需要此角色',
  }))
  const dependencies: Partial<Record<Role, Role[]>> = {}
  const skills: Partial<Record<Role, { version: string; skillSha256: string }>> = {}
  for (const role of roles) {
    dependencies[role] = requiredFor(roles, role)
    const def = loadRole(role)
    skills[role] = { version: def.version, skillSha256: def.skillSha256 }
  }
  return {
    kind,
    roles,
    skipped,
    dependencies,
    inputVersions: {
      taskHash: digest(JSON.stringify(task)),
      skills,
    },
  }
}
