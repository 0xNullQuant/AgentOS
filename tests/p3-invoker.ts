import type { InvokeOptions, InvokeResult, Role } from '@agentos/roles'
import {
  designerArtifact,
  developerArtifact,
  managerArtifact,
  productArtifact,
  researcherArtifact,
  reviewerBlock,
  reviewerPass,
  testerArtifact,
  validHtml,
  webTask,
} from './p3-fixtures.ts'

export type BlockerOwner = Exclude<Role, 'Reviewer'>

export type ReviewBlock = {
  owner: BlockerOwner
  location?: string
  evidence?: string
  fix?: string
}

export type ReviewStep = { type: 'pass' } | { type: 'block'; blockers: ReviewBlock[] }

export type AttemptContext = {
  role: Role
  model: string
  attempt: number
  call: number
  options: InvokeOptions
}

export function createTestInvoker(options: {
  reviews?: ReviewStep[]
  onAttempt?: (ctx: AttemptContext) => void | Promise<void>
  developerHtml?: (call: number) => string
  usage?: Record<string, number>
} = {}) {
  const calls: { role: Role; model: string; attempt: number }[] = []
  const roleCalls: Partial<Record<Role, number>> = {}
  const roleAttempts: Partial<Record<Role, number>> = {}
  let reviewIndex = 0
  let developerCalls = 0
  const defaultUsage = options.usage ?? {
    input_tokens: 10,
    cached_input_tokens: 4,
    cache_write_input_tokens: 0,
    output_tokens: 2,
    reasoning_output_tokens: 1,
  }
  return {
    calls,
    roleCalls,
    invoke: async (opts: InvokeOptions): Promise<InvokeResult<Role>> => {
      const role = opts.roleDef.role
      const attempt = (roleAttempts[role] ?? 0) + 1
      roleAttempts[role] = attempt
      roleCalls[role] = (roleCalls[role] ?? 0) + 1
      const model = opts.model ?? ''
      calls.push({ role, model, attempt })
      await options.onAttempt?.({ role, model, attempt, call: calls.length, options: opts })
      if (role === 'Reviewer') {
        const step = options.reviews?.[reviewIndex++] ?? { type: 'pass' as const }
        if (step.type === 'block') {
          const issues = step.blockers.map((b) => ({
            severity: 'blocker' as const,
            location: b.location ?? 'artifact',
            evidence: b.evidence ?? 'test evidence',
            owner: b.owner,
            fix: b.fix ?? 'fix',
          }))
          return {
            artifact: {
              ...reviewerBlock(step.blockers[0].owner),
              verdict: 'block',
              issues,
              coverage: webTask.requirements.map((r) => ({
                id: r.id,
                met: !['R4', 'R5'].includes(r.id),
                evidence: 'tested',
              })),
            } as never,
            sessionId: `session-reviewer-${reviewIndex}`,
            usage: defaultUsage,
          }
        }
        return {
          artifact: reviewerPass() as never,
          sessionId: `session-reviewer-${reviewIndex}`,
          usage: defaultUsage,
        }
      }
      if (role === 'Developer') {
        const html = options.developerHtml
          ? options.developerHtml(developerCalls)
          : developerCalls === 0
            ? validHtml
            : validHtml.replace('</body>', '<p id="rework-fix">修订版</p></body>')
        developerCalls += 1
        return {
          artifact: { ...developerArtifact, html } as never,
          sessionId: `session-developer-${developerCalls}`,
          usage: defaultUsage,
        }
      }
      const artifacts: Partial<Record<Role, unknown>> = {
        Manager: managerArtifact,
        Researcher: researcherArtifact,
        Product: productArtifact,
        Designer: designerArtifact,
        Tester: testerArtifact,
      }
      return {
        artifact: artifacts[role] as never,
        sessionId: `session-${role.toLowerCase()}-${attempt}`,
        usage: defaultUsage,
      }
    },
  }
}
