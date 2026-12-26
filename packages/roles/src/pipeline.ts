import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { assertNoCredentials, PermissionDenied } from '@agentos/shared'
import { resolveInside, type WorkspaceInfo } from '@agentos/workspaces'
import { developWeb, testWeb, type DeveloperArtifact, type TesterArtifact } from './develop.ts'
import {
  invokeRole,
  isRetryableRoleError,
  RoleArtifactError,
  RoleExecutionError,
  type InvokeOptions,
  type InvokeResult,
} from './invoke.ts'
import {
  appendAttempt,
  appendEntry,
  applyTruncation,
  artifactFile,
  initCheckpoint,
  latestEntryFor,
  readJson,
  reconcileCheckpoint,
  setCurrentRound,
  summarizeCost,
  upstreamDigestOf,
  writeArtifact,
  type CostSummary,
  type Manifest,
  type ReconcileResult,
  type RoleAttempt,
  type RoleRunEntry,
  type ReworkFeedback,
} from './checkpoint.ts'
import { loadRole } from './skills.ts'
import { buildRoutingPlan, type RoutingPlan } from './routing.ts'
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
  authorize?: (action: 'model.invoke' | 'browser.offline' | 'repository.commit', role: Role) => void
  guard?: <T>(mutation: () => T) => T
  runId?: string
  workspace: WorkspaceInfo
  task: TaskSpec
  maxRounds?: number
  models?: RoleModelConfig
  fallbackModels?: RoleModelConfig
  efforts?: RoleEffortConfig
  maxAttemptsPerRole?: number
  timeoutMs?: number
  signal?: AbortSignal
  deadline?: string
  minRemainingMs?: number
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
  cost: CostSummary
  routing: RoutingPlan
  reconciliation: ReconcileResult | null
  artifactCommit: string | null
}

function artifactOf<T>(workspace: WorkspaceInfo, role: Role): T {
  const value = readJson<T>(artifactFile(workspace, role))
  if (value === null) throw new Error(`missing artifact for ${role}`)
  return value
}

function usageTotalFromCost(cost: CostSummary): Record<string, number> {
  return {
    input_tokens: cost.input_tokens,
    cached_input_tokens: cost.cached_input_tokens,
    cache_write_input_tokens: cost.cache_write_input_tokens,
    output_tokens: cost.output_tokens,
    reasoning_output_tokens: cost.reasoning_output_tokens,
  }
}

function errorAttempt(
  role: Role,
  round: number,
  attempt: number,
  model: string,
  effort: string | null,
  err: unknown,
): RoleAttempt {
  const structured = err instanceof RoleArtifactError || err instanceof RoleExecutionError ? err : null
  return {
    role,
    round,
    attempt,
    model: structured?.model ?? model,
    effort,
    status: 'failed',
    sessionId: structured?.sessionId ?? null,
    usage: structured?.usage ?? null,
    errorCode:
      err instanceof RoleArtifactError
        ? 'artifact_invalid'
        : err instanceof RoleExecutionError
          ? err.status === 'timeout'
            ? 'timeout'
            : (err.reason ?? err.status)
          : 'error',
    errorMessage: err instanceof Error ? err.message : String(err),
    validationError: err instanceof RoleArtifactError ? err.validationError : null,
    completedAt: new Date().toISOString(),
  }
}

function deadlineIssue(options: PipelineOptions): string | null {
  if (!options.deadline) return null
  const deadlineMs = Date.parse(options.deadline)
  if (!Number.isFinite(deadlineMs)) return 'deadline_invalid'
  const remaining = deadlineMs - Date.now()
  if (remaining <= 0) return 'deadline_passed'
  if (remaining <= (options.minRemainingMs ?? 300_000)) return 'deadline_near'
  return null
}

export async function runPipeline(options: PipelineOptions): Promise<PipelineResult> {
  const { workspace, task, signal, onEvent } = options
  const workflow = workflowForTask(task)
  if ((task.kind ?? 'game') === 'algorithm') {
    throw new Error('algorithm task harness is not implemented in P3; routing plan is available')
  }
  const maxRounds = options.maxRounds ?? 2
  if (!Number.isInteger(maxRounds) || maxRounds < 1) throw new Error('maxRounds must be >= 1')
  const maxAttemptsPerRole = options.maxAttemptsPerRole ?? 2
  if (!Number.isInteger(maxAttemptsPerRole) || maxAttemptsPerRole < 1 || maxAttemptsPerRole > 5) {
    throw new Error('maxAttemptsPerRole must be an integer between 1 and 5')
  }
  const models = options.models ?? {}
  const fallbackModels = options.fallbackModels ?? {}
  const efforts = options.efforts ?? {}
  const invoke = options.invoke ?? invokeRole
  const runRoot = join(workspace.dir, '.agentos', 'runs')
  mkdirSync(runRoot, { recursive: true, mode: 0o700 })
  function guarded<T>(action: () => T): T {
    signal?.throwIfAborted()
    return options.guard ? options.guard(action) : action()
  }
  const manifest = guarded(() => initCheckpoint(workspace, task, workflow, maxRounds, models, efforts))
  const reconciliation = guarded(() => reconcileCheckpoint(workspace, manifest))

  const maxSeenRound = Math.max(0, ...[...manifest.entries, ...manifest.history].map((entry) => entry.round))
  const reworkRound = manifest.rework.at(-1)?.round ?? 1
  let round =
    reconciliation.invalidatedFrom !== null
      ? Math.max(manifest.round, reworkRound, maxSeenRound + 1)
      : Math.max(manifest.round, reworkRound, maxSeenRound)
  if (round < 1) round = 1
  if (reconciliation.invalidatedFrom !== null) {
    onEvent?.('pipeline.reconcile_invalidated', reconciliation)
    guarded(() => applyTruncation(workspace, manifest, reconciliation.invalidatedFrom!, undefined, round))
  } else if (manifest.round !== round) {
    guarded(() => setCurrentRound(workspace, manifest, round))
  }

  const buildResult = (
    ok: boolean,
    verdict: 'pass' | 'block' | null,
    rounds: number,
    reason: string | null,
  ): PipelineResult => {
    const cost = summarizeCost(manifest)
    return {
      ok,
      verdict,
      rounds,
      rolesCompleted: manifest.entries.length,
      reason,
      entries: [...manifest.entries],
      historyEntries: [...manifest.history],
      usageTotal: usageTotalFromCost(cost),
      cost,
      routing: manifest.routing ?? buildRoutingPlan(task),
      reconciliation,
      artifactCommit: latestEntryFor(manifest, 'Developer')?.commit ?? null,
    }
  }

  class Stopped extends Error {}
  function checkStart() {
    guarded(() => undefined)
    const reason = deadlineIssue(options)
    if (reason) throw new Stopped(reason)
  }

  async function execute(): Promise<PipelineResult> {
    while (true) {
      checkStart()
      while (manifest.entries.length < workflow.length) {
        checkStart()
        const role = workflow[manifest.entries.length]
        const roleDef = loadRole(role)
        const cwd = join(workspace.tmpDir, `role-${role.toLowerCase()}-${round}-${randomUUID().slice(0, 6)}`)
        mkdirSync(cwd, { recursive: true, mode: 0o700 })
        const upstream: UpstreamArtifacts = Object.fromEntries(
          manifest.entries.map((e) => [e.role, artifactOf(workspace, e.role)]),
        )
        const upstreamDigest = upstreamDigestOf(manifest.entries)
        const primaryModel = models[role] ?? process.env.AGENTOS_MODEL ?? 'gpt-6.2-sol'
        const fallbackModel = fallbackModels[role] ?? primaryModel
        const effort = efforts[role] ?? null
        assertNoCredentials([primaryModel, fallbackModel, upstream], role)
        onEvent?.('role.started', { role, round, skillVersion: roleDef.version, model: primaryModel })

        const runInvoke = async (
          images?: string[],
        ): Promise<{ result: InvokeResult<Role>; model: string }> => {
          let lastError: unknown
          for (let attempt = 1; attempt <= maxAttemptsPerRole; attempt++) {
            checkStart()
            options.authorize?.('model.invoke', role)
            const model = attempt === 1 ? primaryModel : fallbackModel
            try {
              const result = (await invoke({
                root: runRoot,
                cwd,
                workflow,
                task,
                roleDef,
                upstream,
                model,
                effort: effort ?? undefined,
                timeoutMs: options.deadline
                  ? Math.max(
                      1,
                      Math.min(options.timeoutMs ?? 300_000, Date.parse(options.deadline) - Date.now()),
                    )
                  : options.timeoutMs,
                signal,
                images,
                feedback: manifest.rework.length > 0 ? manifest.rework : undefined,
                onEvent: (type: string) => onEvent?.('role.event', { role, type, attempt, model }),
              })) as InvokeResult<Role>
              assertNoCredentials(result.artifact, role)
              guarded(() =>
                appendAttempt(workspace, manifest, {
                  role,
                  round,
                  attempt,
                  model,
                  effort,
                  status: 'completed',
                  sessionId: result.sessionId,
                  usage: result.usage,
                  errorCode: null,
                  errorMessage: null,
                  validationError: null,
                  completedAt: new Date().toISOString(),
                }),
              )
              return { result, model }
            } catch (err) {
              if (err instanceof PermissionDenied) throw err
              lastError = err
              guarded(() =>
                appendAttempt(workspace, manifest, errorAttempt(role, round, attempt, model, effort, err)),
              )
              if (
                err instanceof RoleExecutionError &&
                (err.status === 'paused' || ['limit', 'quota', 'model_paused'].includes(err.reason ?? ''))
              ) {
                throw new Stopped(err.reason === 'model_paused' ? 'model_paused' : 'quota')
              }
              checkStart()
              const retryable = isRetryableRoleError(err, signal?.aborted === true)
              if (attempt >= maxAttemptsPerRole || !retryable) break
              onEvent?.('role.retry', {
                role,
                round,
                attempt: attempt + 1,
                model: attempt === 1 ? fallbackModel : model,
                reason: err instanceof Error ? err.message : String(err),
              })
            }
          }
          throw lastError
        }

        let artifact: unknown
        let sessionId: string
        let usage: Record<string, number> | null
        let commit: string | undefined
        let actualModel: string

        if (role === 'Developer') {
          const { result, model } = await runInvoke()
          checkStart()
          options.authorize?.('repository.commit', role)
          const developed = guarded(() =>
            developWeb(workspace, task, result.artifact as Output<'Developer'>, round),
          )
          artifact = developed
          commit = developed.commit
          sessionId = result.sessionId
          usage = result.usage
          actualModel = model
        } else if (role === 'Tester') {
          const developer = upstream.Developer as DeveloperArtifact | undefined
          if (!developer) throw new Error('Developer artifact missing before Tester')
          const { result, model } = await runInvoke()
          checkStart()
          options.authorize?.('browser.offline', role)
          const tested = await testWeb(
            workspace,
            task,
            developer,
            result.artifact as Output<'Tester'>,
            round,
            signal,
            options.runId,
          )
          artifact = tested
          commit = tested.commit
          sessionId = result.sessionId
          usage = result.usage
          actualModel = model
        } else if (role === 'Reviewer') {
          const tests = upstream.Tester as TesterArtifact | undefined
          const developer = upstream.Developer as DeveloperArtifact | undefined
          if (!tests || !developer) throw new Error('Tester or Developer artifact missing before Reviewer')
          const images = tests.results.slice(0, 4).map((row) => resolveInside(workspace.outputsDir, row.shot))
          const { result, model } = await runInvoke(images)
          artifact = { ...(result.artifact as Record<string, unknown>), commit: developer.commit }
          commit = developer.commit
          sessionId = result.sessionId
          usage = result.usage
          actualModel = model
        } else {
          const { result, model } = await runInvoke()
          artifact = result.artifact
          sessionId = result.sessionId
          usage = result.usage
          actualModel = model
        }

        checkStart()
        guarded(() => {
          const artifactSha256 = writeArtifact(workspace, role, artifact)
          const entry: RoleRunEntry = {
            role,
            round,
            sessionId,
            model: actualModel,
            effort,
            skillVersion: roleDef.version,
            skillSha256: roleDef.skillSha256,
            artifactSha256,
            upstreamDigest,
            usage,
            completedAt: new Date().toISOString(),
            commit,
          }
          appendEntry(workspace, manifest, entry)
        })
        onEvent?.('role.completed', {
          role,
          round,
          commit,
          skillVersion: roleDef.version,
          model: actualModel,
        })
      }

      checkStart()
      const review = artifactOf<Output<'Reviewer'>>(workspace, 'Reviewer')
      if (review.verdict === 'pass') return buildResult(true, 'pass', round, null)

      const blockers = review.issues.filter((issue) => issue.severity === 'blocker')
      if (blockers.length === 0) {
        return buildResult(false, 'block', round, 'review block without a blocker issue')
      }
      const indexes = blockers.map((blocker) => workflow.indexOf(blocker.owner))
      if (indexes.some((index) => index < 0)) {
        const unknown = blockers.find((blocker) => workflow.indexOf(blocker.owner) < 0)
        return buildResult(false, 'block', round, `blocker owner not in workflow: ${unknown?.owner}`)
      }
      const ownerIndex = Math.min(...indexes)
      const ownerRole = workflow[ownerIndex]
      const tests = artifactOf<TesterArtifact | null>(workspace, 'Tester')
      const feedback: ReworkFeedback = {
        round: round + 1,
        owner: ownerRole,
        ownerArtifactSha256: manifest.entries[ownerIndex]?.artifactSha256 ?? null,
        summary: review.summary,
        blockers: blockers.map((blocker) => ({
          owner: blocker.owner,
          location: blocker.location,
          evidence: blocker.evidence,
          fix: blocker.fix,
        })),
        failedTests: (tests?.results ?? [])
          .filter((row) => !row.passed)
          .slice(0, 20)
          .map((row) => ({ id: row.id, variant: row.variant, actual: row.actual })),
      }
      const previous = manifest.rework.at(-1)
      const sameBlockerSignature =
        previous !== undefined &&
        previous.owner === feedback.owner &&
        previous.ownerArtifactSha256 === feedback.ownerArtifactSha256 &&
        JSON.stringify(previous.blockers) === JSON.stringify(feedback.blockers)
      if (sameBlockerSignature) {
        return buildResult(false, 'block', round, 'no_progress')
      }
      round += 1
      if (round > maxRounds) {
        return buildResult(false, 'block', round - 1, 'max_rework_rounds')
      }
      const deadlineReason = deadlineIssue(options)
      if (deadlineReason) return buildResult(false, null, round - 1, deadlineReason)
      guarded(() => applyTruncation(workspace, manifest, ownerIndex, feedback, round))
      onEvent?.('pipeline.rework', {
        round,
        owner: ownerRole,
        blockers: blockers.map((b) => ({ owner: b.owner, location: b.location })),
      })
    }
  }
  try {
    return await execute()
  } catch (error) {
    if (error instanceof Stopped) return buildResult(false, null, round, error.message)
    throw error
  }
}
