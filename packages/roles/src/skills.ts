import { digest, snapshot, type Role, type RoleDefinition } from './types.ts'

export function loadRole(role: Role): RoleDefinition {
  const def = snapshot(role)
  return { ...def, skillSha256: digest(def.skill) }
}

export function loadRoles(workflow: Role[]): RoleDefinition[] {
  return workflow.map(loadRole)
}

export function roleDefinitionsDigest(workflow: Role[]): string {
  return digest(JSON.stringify(workflow.map((role) => snapshot(role))))
}
