import { mkdirSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { WorkspaceInfo } from '@agentos/workspaces'
import { developWeb, testWeb, type DeveloperArtifact, type TesterArtifact } from './develop.ts'
import { invokeRole, type InvokeOptions, type InvokeResult } from './invoke.ts'
import {
  appendEntry,
  artifactFile,
  initCheckpoint,
  latestEntryFor,
  readJson,
  truncateFrom,
  writeArtifact,
  type Manifest,
  type RoleRunEntry,
} from './checkpoint.ts'
import { loadRole } from './skills.ts'
import { workflowForTask } from './workflow.ts'
import {
  type Output,
  type Role,
  type RoleEffortConfig,
  type RoleModelConfig,
  type TaskSpec,
  type UpstreamArtifacts,
} from './types.ts'

export type PipelineOptions = {
  workspace: WorkspaceInfo
  task: TaskSpec
  maxRounds?: number
  models?: RoleModelConfig
  efforts?: RoleEffortConfig
  timeoutMs?: number
  signal?: AbortSignal
  onEvent?: (kind: string, payload?: unknown) => void
  invoke?: (options: InvokeOptions) => Promise<InvokeResult<Role>>
}

export type PipelineResult = {
  ok: boolean
  verdict: 'pass' | 'block' | null
  rounds: number
  rolesCompleted: number
  reason: string | null
  entries: RoleRunEntry[]
  historyEntries: RoleRunEntry[]
  usageTotal: Record<string, number>
  artifactCommit: string | null
}

function artifactOf<T>(workspace: WorkspaceInfo, role: Role): T {
  const value = readJson<T>(artifactFile(workspace, role))
  if (value === null) throw new Error(`missing artifact for ${role}`)
  return value
}

function sumUsage(entries: RoleRunEntry[]): Record<string, number> {
  const total: Record<string, number> = {}
  for (const entry of entries) {
    for (const [key, value] of Object.entries(entry.usage ?? {})) {
      total[key] = (total[key] ?? 0) + value
    }
  }
  return total
}

export async function runPipeline(options: PipelineOptions): Promise<PipelineResult> {
  const { workspace, task, signal, onEvent } = options
  const workflow = workflowForTask(task)
  if ((task.kind ?? 'game') === 'algorithm') {
    throw new Error('algorithm task harness is not implemented in P3; game/web harness is supported')
  }
  const maxRounds = options.maxRounds ?? 2
  if (!Number.isInteger(maxRounds) || maxRounds < 1) throw new Error('maxRounds must be >= 1')
  const models = options.models ?? {}
  const efforts = options.efforts ?? {}
  const invoke = options.invoke ?? invokeRole
  const runRoot = join(workspace.dir, '.agentos', 'runs')
  mkdirSync(runRoot, { recursive: true, mode: 0o700 })
  const manifest = initCheckpoint(workspace, task, workflow, maxRounds, models, efforts)

  let round = 1
  while (true) {
    while (manifest.entries.length < workflow.length) {
      if (signal?.aborted) throw new Error('pipeline cancelled')
      const role = workflow[manifest.entries.length]
      const roleDef = loadRole(role)
      const cwd = join(workspace.tmpDir, `role-${role.toLowerCase()}-${round}-${randomUUID().slice(0, 6)}`)
      mkdirSync(cwd, { recursive: true, mode: 0o700 })
      const upstream: UpstreamArtifacts = Object.fromEntries(
        manifest.entries.map((e) => [e.role, artifactOf(workspace, e.role)]),
      )
      const model = models[role] ?? process.env.AGENTOS_MODEL ?? 'gpt-6.2-sol'
      const effort = efforts[role] ?? null
      onEvent?.('role.started', { role, round, skillVersion: roleDef.version })

      let artifact: unknown
      let sessionId: string
      let usage: Record<string, number> | null
      let commit: string | undefined

      if (role === 'Developer') {
        const result = (await invoke({
          root: runRoot,
          cwd,
          workflow,
          task,
          roleDef,
          upstream,
          model,
          effort: effort ?? undefined,
          timeoutMs: options.timeoutMs,
          signal,
          onEvent: (type: string) => onEvent?.('role.event', { role, type }),
        })) as InvokeResult<'Developer'>
        const developed = developWeb(workspace, task, result.artifact, round)
        artifact = developed
        commit = developed.commit
        sessionId = result.sessionId
        usage = result.usage
      } else if (role === 'Tester') {
        const developer = upstream.Developer as DeveloperArtifact | undefined
        if (!developer) throw new Error('Developer artifact missing before Tester')
        const result = (await invoke({
          root: runRoot,
          cwd,
          workflow,
          task,
          roleDef,
          upstream,
          model,
          effort: effort ?? undefined,
          timeoutMs: options.timeoutMs,
          signal,
          onEvent: (type: string) => onEvent?.('role.event', { role, type }),
        })) as InvokeResult<'Tester'>
        const tested = await testWeb(workspace, task, developer, result.artifact, round)
        artifact = tested
        commit = tested.commit
        sessionId = result.sessionId
        usage = result.usage
      } else if (role === 'Reviewer') {
        const tests = upstream.Tester as TesterArtifact | undefined
        const developer = upstream.Developer as DeveloperArtifact | undefined
        if (!tests || !developer) throw new Error('Tester or Developer artifact missing before Reviewer')
        const images = tests.results.slice(0, 4).map((row) => join(workspace.outputsDir, row.shot))
        const result = (await invoke({
          root: runRoot,
          cwd,
          workflow,
          task,
          roleDef,
          upstream,
          model,
          effort: effort ?? undefined,
          timeoutMs: options.timeoutMs,
          signal,
          images,
          onEvent: (type: string) => onEvent?.('role.event', { role, type }),
        })) as InvokeResult<'Reviewer'>
        artifact = { ...result.artifact, commit: developer.commit }
        commit = developer.commit
        sessionId = result.sessionId
        usage = result.usage
      } else {
        const result = (await invoke({
          root: runRoot,
          cwd,
          workflow,
          task,
          roleDef,
          upstream,
          model,
          effort: effort ?? undefined,
          timeoutMs: options.timeoutMs,
          signal,
          onEvent: (type: string) => onEvent?.('role.event', { role, type }),
        })) as InvokeResult<Role>
        artifact = result.artifact
        sessionId = result.sessionId
        usage = result.usage
      }

      const artifactSha256 = writeArtifact(workspace, role, artifact)
      const entry: RoleRunEntry = {
        role,
        round,
        sessionId,
        model,
        effort,
        skillVersion: roleDef.version,
        skillSha256: roleDef.skillSha256,
        artifactSha256,
        usage,
        completedAt: new Date().toISOString(),
        commit,
      }
      appendEntry(workspace, manifest, entry)
      onEvent?.('role.completed', { role, round, commit, skillVersion: roleDef.version })
    }

    const review = artifactOf<Output<'Reviewer'>>(workspace, 'Reviewer')
    if (review.verdict === 'pass') {
      return {
        ok: true,
        verdict: 'pass',
        rounds: round,
        rolesCompleted: manifest.entries.length,
        reason: null,
        entries: [...manifest.entries],
        historyEntries: [...manifest.history],
        usageTotal: sumUsage([...manifest.history, ...manifest.entries]),
        artifactCommit: latestEntryFor(manifest, 'Developer')?.commit ?? null,
      }
    }
    const blocker = review.issues.find((issue) => issue.severity === 'blocker')
    if (!blocker) {
      return {
        ok: false,
        verdict: 'block',
        rounds: round,
        rolesCompleted: manifest.entries.length,
        reason: 'review block without a blocker issue',
        entries: [...manifest.entries],
        historyEntries: [...manifest.history],
        usageTotal: sumUsage([...manifest.history, ...manifest.entries]),
        artifactCommit: latestEntryFor(manifest, 'Developer')?.commit ?? null,
      }
    }
    const ownerIndex = workflow.indexOf(blocker.owner)
    if (ownerIndex < 0) {
      return {
        ok: false,
        verdict: 'block',
        rounds: round,
        rolesCompleted: manifest.entries.length,
        reason: `blocker owner not in workflow: ${blocker.owner}`,
        entries: [...manifest.entries],
        historyEntries: [...manifest.history],
        usageTotal: sumUsage([...manifest.history, ...manifest.entries]),
        artifactCommit: latestEntryFor(manifest, 'Developer')?.commit ?? null,
      }
    }
    round += 1
    if (round > maxRounds) {
      return {
        ok: false,
        verdict: 'block',
        rounds: round - 1,
        rolesCompleted: manifest.entries.length,
        reason: 'max_rework_rounds',
        entries: [...manifest.entries],
        historyEntries: [...manifest.history],
        usageTotal: sumUsage([...manifest.history, ...manifest.entries]),
        artifactCommit: latestEntryFor(manifest, 'Developer')?.commit ?? null,
      }
    }
    truncateFrom(workspace, manifest, ownerIndex)
    onEvent?.('pipeline.rework', { round, owner: blocker.owner, issue: blocker.location })
  }
}
