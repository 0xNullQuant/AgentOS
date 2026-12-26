import { runtimeEnv } from '@agentos/shared'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import type { WorkspaceInfo } from '@agentos/workspaces'
import { digest, type Role, type RoleEffortConfig, type RoleModelConfig, type TaskSpec } from './types.ts'
import { buildRoutingPlan, type RoutingPlan } from './routing.ts'
import { loadRole } from './skills.ts'

export type RoleAttempt = {
  role: Role
  round: number
  attempt: number
  model: string
  effort: string | null
  status: 'completed' | 'failed'
  sessionId: string | null
  usage: Record<string, number> | null
  errorCode: string | null
  errorMessage: string | null
  validationError: string | null
  completedAt: string
}

export type RoleRunEntry = {
  role: Role
  round: number
  sessionId: string
  model: string
  effort: string | null
  skillVersion: string
  skillSha256: string
  artifactSha256: string
  upstreamDigest: string
  usage: Record<string, number> | null
  completedAt: string
  commit?: string
}

export type ReworkFeedback = {
  round: number
  owner: Role
  ownerArtifactSha256: string | null
  summary: string
  blockers: { owner: Role; location: string; evidence: string; fix: string }[]
  failedTests: { id: string; variant: string; actual: string }[]
}

export type Manifest = {
  schemaVersion: 1
  configHash: string
  taskHash: string
  workflow: Role[]
  round: number
  routing?: RoutingPlan
  entries: RoleRunEntry[]
  history: RoleRunEntry[]
  attempts: RoleAttempt[]
  rework: ReworkFeedback[]
}

export type CostSummary = {
  calls: number
  failedCalls: number
  retryCalls: number
  reworkCalls: number
  truncatedRuns: number
  input_tokens: number
  cached_input_tokens: number
  uncached_input_tokens: number
  cache_write_input_tokens: number
  output_tokens: number
  reasoning_output_tokens: number
  byModel: Record<
    string,
    {
      calls: number
      failedCalls: number
      input_tokens: number
      cached_input_tokens: number
      output_tokens: number
      reasoning_output_tokens: number
    }
  >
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

export function historyDir(workspace: WorkspaceInfo): string {
  return join(artifactDir(workspace), 'history')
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
  const routing = buildRoutingPlan(task)
  if (JSON.stringify(routing.roles) !== JSON.stringify(workflow)) {
    throw new Error('workflow does not match routing plan')
  }
  const file = manifestPath(workspace)
  const taskHash = taskDigest(task)
  const configHash = configDigest(workflow, task, maxRounds, models, efforts)
  const existing = readJson<Manifest>(file)
  if (existing) {
    if (
      existing.schemaVersion !== 1 ||
      existing.taskHash !== taskHash ||
      existing.configHash !== configHash
    ) {
      throw new Error('pipeline checkpoint config changed; start a new task or restore the recorded config')
    }
    if (!Array.isArray(existing.history)) existing.history = []
    if (!Array.isArray(existing.attempts)) existing.attempts = []
    if (!Array.isArray(existing.rework)) existing.rework = []
    const migratedRound = !Number.isInteger(existing.round)
    if (migratedRound) existing.round = deriveRound(existing)
    if (!existing.routing) {
      existing.routing = routing
    }
    if (migratedRound || !existing.routing) {
      saveJson(file, existing)
    }
    return existing
  }
  const manifest: Manifest = {
    schemaVersion: 1,
    configHash,
    taskHash,
    workflow,
    round: 1,
    routing,
    entries: [],
    history: [],
    attempts: [],
    rework: [],
  }
  saveJson(file, manifest)
  return manifest
}

export function loadCheckpoint(workspace: WorkspaceInfo): Manifest | null {
  const manifest = readJson<Manifest>(manifestPath(workspace))
  if (!manifest || manifest.schemaVersion !== 1) return null
  if (!Array.isArray(manifest.history)) manifest.history = []
  if (!Array.isArray(manifest.attempts)) manifest.attempts = []
  if (!Array.isArray(manifest.rework)) manifest.rework = []
  if (!Number.isInteger(manifest.round)) manifest.round = deriveRound(manifest)
  return manifest
}

export function deriveRound(manifest: Manifest): number {
  const reworkRound = manifest.rework?.at(-1)?.round ?? 0
  const seen = Math.max(
    0,
    ...(manifest.entries ?? []).map((e) => e.round),
    ...(manifest.history ?? []).map((e) => e.round),
    ...(manifest.attempts ?? []).map((a) => a.round),
  )
  return Math.max(1, reworkRound, seen)
}

export function setCurrentRound(workspace: WorkspaceInfo, manifest: Manifest, round: number): void {
  manifest.round = round
  saveJson(manifestPath(workspace), manifest)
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

export function appendAttempt(workspace: WorkspaceInfo, manifest: Manifest, attempt: RoleAttempt): void {
  manifest.attempts.push(attempt)
  saveJson(manifestPath(workspace), manifest)
}

function archiveArtifact(workspace: WorkspaceInfo, entry: RoleRunEntry): void {
  const source = artifactFile(workspace, entry.role)
  if (existsSync(source)) {
    mkdirSync(historyDir(workspace), { recursive: true, mode: 0o700 })
    const target = join(
      historyDir(workspace),
      `${entry.role}-r${entry.round}-${entry.artifactSha256.slice(0, 8)}.json`,
    )
    copyFileSync(source, target)
  }
}

// Archive while the old manifest is still usable. Publish the new round, feedback and
// retained prefix in a single rename, then clean obsolete files. No partially reset round.
export function truncateFrom(
  workspace: WorkspaceInfo,
  manifest: Manifest,
  index: number,
  feedback?: ReworkFeedback,
  round?: number,
): void {
  applyTruncation(workspace, manifest, index, feedback, round)
}

export function applyTruncation(
  workspace: WorkspaceInfo,
  manifest: Manifest,
  index: number,
  feedback?: ReworkFeedback,
  round?: number,
): void {
  const removed = manifest.entries.slice(index)
  for (const entry of removed) archiveArtifact(workspace, entry)
  if (feedback) manifest.rework.push(feedback)
  manifest.history.push(...removed)
  manifest.entries = manifest.entries.slice(0, index)
  if (round !== undefined && Number.isInteger(round)) manifest.round = round
  saveJson(manifestPath(workspace), manifest)
  for (const entry of removed) {
    try {
      unlinkSync(artifactFile(workspace, entry.role))
    } catch {}
  }
}

export function latestEntryFor(manifest: Manifest, role: Role): RoleRunEntry | undefined {
  return [...manifest.entries].reverse().find((e) => e.role === role)
}

export function upstreamDigestOf(entries: RoleRunEntry[]): string {
  return digest(
    JSON.stringify(
      entries.map((e) => ({ role: e.role, sha256: e.artifactSha256, commit: e.commit ?? null })),
    ),
  )
}

export type ReconcileResult = {
  validEntries: number
  invalidatedFrom: number | null
  reasons: string[]
}

function commitHtmlDigest(workspace: WorkspaceInfo, commit: string): string | null {
  try {
    const html = execFileSync('git', ['-C', workspace.repoDir, 'show', `${commit}:index.html`], {
      encoding: 'utf8',
      env: { ...runtimeEnv(), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
      timeout: 15000,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    return digest(html)
  } catch {
    return null
  }
}

export function reconcileCheckpoint(workspace: WorkspaceInfo, manifest: Manifest): ReconcileResult {
  let invalidFrom: number | null = null
  const reasons: string[] = []
  for (let i = 0; i < manifest.entries.length; i++) {
    const entry = manifest.entries[i]
    if (entry.role !== manifest.workflow[i]) {
      invalidFrom = i
      reasons.push(`role mismatch at index ${i}`)
      break
    }
    const currentSkill = loadRole(entry.role)
    if (currentSkill.skillSha256 !== entry.skillSha256) {
      invalidFrom = i
      reasons.push(`skill changed for ${entry.role}`)
      break
    }
    const file = artifactFile(workspace, entry.role)
    if (!existsSync(file)) {
      invalidFrom = i
      reasons.push(`artifact missing for ${entry.role}`)
      break
    }
    const artifactSha = digest(readFileSync(file, 'utf8'))
    if (artifactSha !== entry.artifactSha256) {
      invalidFrom = i
      reasons.push(`artifact changed for ${entry.role}`)
      break
    }
    if (entry.upstreamDigest && entry.upstreamDigest !== upstreamDigestOf(manifest.entries.slice(0, i))) {
      invalidFrom = i
      reasons.push(`upstream artifacts changed before ${entry.role}`)
      break
    }
    const artifact = readJson<Record<string, unknown>>(file)
    if (!artifact) {
      invalidFrom = i
      reasons.push(`artifact unreadable for ${entry.role}`)
      break
    }
    if (entry.role === 'Developer') {
      const commit = typeof artifact.commit === 'string' ? artifact.commit : null
      const htmlSha = typeof artifact.sha256 === 'string' ? artifact.sha256 : null
      if (!commit || !htmlSha || commitHtmlDigest(workspace, commit) !== htmlSha) {
        invalidFrom = i
        reasons.push('Developer commit does not match recorded artifact')
        break
      }
    }
    if (entry.role === 'Tester') {
      const developer = latestEntryFor(manifest, 'Developer')
      const devArtifact = developer
        ? readJson<{ commit?: string }>(artifactFile(workspace, 'Developer'))
        : null
      if (!devArtifact?.commit || artifact.commit !== devArtifact.commit) {
        invalidFrom = i
        reasons.push('Tester commit does not match Developer commit')
        break
      }
    }
    if (entry.role === 'Reviewer') {
      const devArtifact = readJson<{ commit?: string }>(artifactFile(workspace, 'Developer'))
      if (devArtifact?.commit && artifact.commit && artifact.commit !== devArtifact.commit) {
        invalidFrom = i
        reasons.push('Reviewer commit does not match Developer commit')
        break
      }
    }
  }
  return {
    validEntries: invalidFrom === null ? manifest.entries.length : invalidFrom,
    invalidatedFrom: invalidFrom,
    reasons,
  }
}

export function summarizeCost(manifest: Manifest): CostSummary {
  const attempts: RoleAttempt[] = manifest.attempts.length
    ? manifest.attempts
    : [...manifest.entries, ...manifest.history].map((entry) => ({
        role: entry.role,
        round: entry.round,
        attempt: 1,
        model: entry.model,
        effort: entry.effort,
        status: 'completed' as const,
        sessionId: entry.sessionId,
        usage: entry.usage,
        errorCode: null,
        errorMessage: null,
        validationError: null,
        completedAt: entry.completedAt,
      }))
  const total = {
    calls: attempts.length,
    failedCalls: 0,
    retryCalls: 0,
    reworkCalls: 0,
    truncatedRuns: manifest.history.length,
    input_tokens: 0,
    cached_input_tokens: 0,
    uncached_input_tokens: 0,
    cache_write_input_tokens: 0,
    output_tokens: 0,
    reasoning_output_tokens: 0,
    byModel: {} as CostSummary['byModel'],
  }
  for (const attempt of attempts) {
    if (attempt.status === 'failed') total.failedCalls += 1
    if (attempt.attempt > 1) total.retryCalls += 1
    if (attempt.round > 1) total.reworkCalls += 1
    const usage = attempt.usage ?? {}
    const input = Number(usage.input_tokens ?? 0)
    const cached = Number(usage.cached_input_tokens ?? 0)
    const output = Number(usage.output_tokens ?? 0)
    const reasoning = Number(usage.reasoning_output_tokens ?? 0)
    total.input_tokens += input
    total.cached_input_tokens += cached
    total.cache_write_input_tokens += Number(usage.cache_write_input_tokens ?? 0)
    total.output_tokens += output
    total.reasoning_output_tokens += reasoning
    const model = total.byModel[attempt.model] ?? {
      calls: 0,
      failedCalls: 0,
      input_tokens: 0,
      cached_input_tokens: 0,
      output_tokens: 0,
      reasoning_output_tokens: 0,
    }
    model.calls += 1
    if (attempt.status === 'failed') model.failedCalls += 1
    model.input_tokens += input
    model.cached_input_tokens += cached
    model.output_tokens += output
    model.reasoning_output_tokens += reasoning
    total.byModel[attempt.model] = model
  }
  total.uncached_input_tokens = Math.max(0, total.input_tokens - total.cached_input_tokens)
  return total
}
