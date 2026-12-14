import {
  digest,
  files,
  roles,
  schemas,
  snapshot,
  validate,
  type Output,
  type Role,
  type Task,
} from '../../../src/p1/roles.ts'

export { digest, files, roles, schemas, snapshot, validate }
export type { Output, Role, Task }

export type TaskKind = 'game' | 'algorithm'

export type TaskSpec = Task & {
  kind?: TaskKind
}

export type RoleDefinition = ReturnType<typeof snapshot> & {
  skillSha256: string
}

export type RoleModelConfig = Partial<Record<Role, string>>
export type RoleEffortConfig = Partial<Record<Role, string>>

export type UpstreamArtifacts = Partial<Record<Role, unknown>>
