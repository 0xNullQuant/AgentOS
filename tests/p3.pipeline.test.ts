import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  developWeb,
  runPipeline,
  testWeb,
  SEVEN_ROLES,
  type InvokeOptions,
  type InvokeResult,
  type Role,
} from '@agentos/roles'
import { validateOutput } from '@agentos/engine'
import { createWorkspace } from '@agentos/workspaces'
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

function tempWorkspace(taskId: string) {
  const root = mkdtempSync(join(tmpdir(), 'agentos-p3-'))
  return { root, workspace: createWorkspace(root, taskId) }
}

function gitShow(repo: string, spec: string) {
  return execFileSync('git', ['-C', repo, 'show', spec], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

function fakeInvoker(options: {
  reviewFirst?: 'pass' | 'block'
  alwaysBlock?: boolean
  failRole?: Role
  onRole?: (role: Role) => void
}) {
  const calls: Partial<Record<Role, number>> = {}
  let reviewerCalls = 0
  let developerCalls = 0
  return {
    calls,
    invoke: async (opts: InvokeOptions): Promise<InvokeResult<Role>> => {
      const role = opts.roleDef.role
      calls[role] = (calls[role] ?? 0) + 1
      options.onRole?.(role)
      if (options.failRole === role) throw new Error(`${role} simulated failure`)
      const developerOutput =
        role === 'Developer'
          ? {
              ...developerArtifact,
              html:
                developerCalls === 0
                  ? validHtml
                  : validHtml.replace('</body>', '<p id="rework-fix">修订版</p></body>'),
            }
          : undefined
      if (role === 'Developer') developerCalls += 1
      const artifacts: Partial<Record<Role, unknown>> = {
        Manager: managerArtifact,
        Researcher: researcherArtifact,
        Product: productArtifact,
        Designer: designerArtifact,
        Developer: developerOutput ?? developerArtifact,
        Tester: testerArtifact,
      }
      if (role === 'Reviewer') {
        reviewerCalls += 1
        const pass =
          options.alwaysBlock
            ? false
            : options.reviewFirst === 'block' && reviewerCalls === 1
              ? false
              : true
        return {
          artifact: (pass ? reviewerPass() : reviewerBlock('Developer')) as never,
          sessionId: `session-${role.toLowerCase()}`,
          usage: { input_tokens: 20, output_tokens: 2 },
        }
      }
      return {
        artifact: artifacts[role] as never,
        sessionId: `session-${role.toLowerCase()}`,
        usage: { input_tokens: 20, output_tokens: 2 },
      }
    },
  }
}

test('T16/T17 Developer 提交角色分支，Tester 用真实浏览器独立验证', async () => {
  const { root, workspace } = tempWorkspace('dev-tester')
  try {
    const dev = developWeb(workspace, webTask, developerArtifact, 1)
    assert.equal(dev.commit.length, 40)
    assert.equal(dev.selfCheck.passed, true)
    assert.equal(gitShow(workspace.repoDir, `agent/developer:index.html`).includes('山野读书会'), true)
    const tests = await testWeb(workspace, webTask, dev, testerArtifact, 1)
    assert.equal(tests.passed, true)
    assert.equal(tests.results.length, 3 * webTask.requirements.length)
    assert.ok(tests.browser.length > 0)
    for (const row of tests.results.slice(0, 3)) {
      assert.equal(existsSync(join(workspace.outputsDir, row.shot)), true)
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('T19 完整七角色流水线、Reviewer 驳回与定向返工', async () => {
  const { root, workspace } = tempWorkspace('full-pipeline')
  try {
    const events: string[] = []
    const { calls, invoke } = fakeInvoker({ reviewFirst: 'block' })
    const result = await runPipeline({
      workspace,
      task: webTask,
      maxRounds: 2,
      invoke,
      onEvent: (kind) => events.push(kind),
    })
    assert.equal(result.ok, true)
    assert.equal(result.verdict, 'pass')
    assert.equal(result.rounds, 2)
    assert.equal(result.rolesCompleted, 7)
    const { ok, entries, historyEntries, ...report } = result
    const output = { ...report, workspace: 'full-pipeline' }
    assert.equal(validateOutput('web.pipeline', output).verdict, 'pass')
    assert.throws(() => validateOutput('web.pipeline', { ...output, artifactCommit: null }), /execution_output_invalid/)
    assert.ok(result.artifactCommit)
    assert.ok(events.includes('pipeline.rework'))
    assert.equal(calls.Manager, 1)
    assert.equal(calls.Researcher, 1)
    assert.equal(calls.Product, 1)
    assert.equal(calls.Designer, 1)
    assert.equal(calls.Developer, 2)
    assert.equal(calls.Tester, 2)
    assert.equal(calls.Reviewer, 2)
    assert.ok((result.usageTotal.input_tokens ?? 0) > 0)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('T19 返工有次数上限，连续驳回后明确失败', async () => {
  const { root, workspace } = tempWorkspace('max-rounds')
  try {
    const { calls, invoke } = fakeInvoker({ alwaysBlock: true })
    const result = await runPipeline({
      workspace,
      task: webTask,
      maxRounds: 2,
      invoke,
    })
    assert.equal(result.ok, false)
    assert.equal(result.reason, 'max_rework_rounds')
    assert.equal(result.verdict, 'block')
    assert.equal(calls.Developer, 2)
    assert.equal(calls.Reviewer, 2)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('T19 单角色失败立即中止，不执行下游角色', async () => {
  const { root, workspace } = tempWorkspace('role-failure')
  try {
    const seen: Role[] = []
    const { invoke } = fakeInvoker({
      failRole: 'Designer',
      onRole: (role) => seen.push(role),
    })
    await assert.rejects(
      () => runPipeline({ workspace, task: webTask, maxRounds: 2, invoke }),
      /Designer simulated failure/,
    )
    assert.deepEqual(seen, ['Manager', 'Researcher', 'Product', 'Designer'])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('T14/T19 已完成角色产物与提交可复用，不重复消耗模型调用', async () => {
  const { root, workspace } = tempWorkspace('reuse')
  try {
    const first = fakeInvoker({ reviewFirst: 'pass' })
    const result1 = await runPipeline({
      workspace,
      task: webTask,
      maxRounds: 2,
      invoke: first.invoke,
    })
    assert.equal(result1.ok, true)
    assert.equal(first.calls.Reviewer, 1)

    let secondCalls = 0
    const result2 = await runPipeline({
      workspace,
      task: webTask,
      maxRounds: 2,
      invoke: async () => {
        secondCalls += 1
        throw new Error('should not be called')
      },
    })
    assert.equal(result2.ok, true)
    assert.equal(result2.verdict, 'pass')
    assert.equal(secondCalls, 0)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
