import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { WorkspaceInfo } from '@agentos/workspaces'
import {
  digest,
  type Role,
  type RoleEffortConfig,
  type RoleModelConfig,
  type TaskSpec,
} from './types.ts'

export type RoleRunEntry = {
  role: Role
  round: number
  sessionId: string
  model: string
  effort: string | null
  skillVersion: string
  skillSha256: string
  artifactSha256: string
  usage: Record<string, number> | null
  completedAt: string
  commit?: string
}

export type Manifest = {
  schemaVersion: 1
  configHash: string
  taskHash: string
  workflow: Role[]
  entries: RoleRunEntry[]
  history: RoleRunEntry[]
}

export function manifestPath(workspace: WorkspaceInfo): string {
  return join(workspace.dir, '.agentos', 'manifest.json')
}

export function artifactDir(workspace: WorkspaceInfo): string {
  return join(workspace.outputsDir, 'roles')
}

export function artifactFile(workspace: WorkspaceInfo, role: Role): string {
  return join(artifactDir(workspace), `${role}.json`)
}

export function taskDigest(task: TaskSpec): string {
  return digest(JSON.stringify(task))
}

export function configDigest(
  workflow: Role[],
  task: TaskSpec,
  maxRounds: number,
  models: RoleModelConfig,
  efforts: RoleEffortConfig,
): string {
  return digest(JSON.stringify({ workflow, task, maxRounds, models, efforts }))
}

function saveJson(file: string, value: unknown): void {
  mkdirSync(join(file, '..'), { recursive: true, mode: 0o700 })
  const tmp = `${file}.${randomUUID()}`
  writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 })
  renameSync(tmp, file)
}

export function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T
  } catch {
    return null
  }
}

export function initCheckpoint(
  workspace: WorkspaceInfo,
  task: TaskSpec,
  workflow: Role[],
  maxRounds: number,
  models: RoleModelConfig,
  efforts: RoleEffortConfig,
): Manifest {
  const file = manifestPath(workspace)
  const taskHash = taskDigest(task)
  const configHash = configDigest(workflow, task, maxRounds, models, efforts)
  const existing = readJson<Manifest>(file)
  if (existing) {
    if (existing.schemaVersion !== 1 || existing.taskHash !== taskHash || existing.configHash !== configHash) {
      throw new Error('pipeline checkpoint config changed; start a new task or restore the recorded config')
    }
    return existing
  }
  const manifest: Manifest = { schemaVersion: 1, configHash, taskHash, workflow, entries: [], history: [] }
  saveJson(file, manifest)
  return manifest
}

export function loadCheckpoint(workspace: WorkspaceInfo): Manifest | null {
  const manifest = readJson<Manifest>(manifestPath(workspace))
  if (!manifest || manifest.schemaVersion !== 1) return null
  if (!Array.isArray(manifest.history)) manifest.history = []
  return manifest
}

export function writeArtifact(workspace: WorkspaceInfo, role: Role, artifact: unknown): string {
  const file = artifactFile(workspace, role)
  saveJson(file, artifact)
  return digest(readFileSync(file, 'utf8'))
}

export function appendEntry(workspace: WorkspaceInfo, manifest: Manifest, entry: RoleRunEntry): void {
  manifest.entries.push(entry)
  saveJson(manifestPath(workspace), manifest)
}

export function truncateFrom(workspace: WorkspaceInfo, manifest: Manifest, index: number): void {
  manifest.history.push(...manifest.entries.slice(index))
  manifest.entries = manifest.entries.slice(0, index)
  saveJson(manifestPath(workspace), manifest)
}

export function latestEntryFor(manifest: Manifest, role: Role): RoleRunEntry | undefined {
  return [...manifest.entries].reverse().find((e) => e.role === role)
}
