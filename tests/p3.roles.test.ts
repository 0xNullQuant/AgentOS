import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  ALGORITHM_ROLES,
  SEVEN_ROLES,
  appendEntry,
  buildRoutingPlan,
  initCheckpoint,
  latestEntryFor,
  loadCheckpoint,
  loadRole,
  loadRoles,
  truncateFrom,
  upstreamDigestOf,
  validate,
  workflowForTask,
  writeArtifact,
  type Role,
} from '@agentos/roles'
import { createWorkspace } from '@agentos/workspaces'
import {
  designerArtifact,
  developerArtifact,
  managerArtifact,
  productArtifact,
  researcherArtifact,
  reviewerPass,
  testerArtifact,
  webTask,
} from './p3-fixtures.ts'

test('T14 注册七个角色，Skill 版本、能力与哈希固定', () => {
  const defs = loadRoles(SEVEN_ROLES)
  assert.equal(defs.length, 7)
  const byRole = new Map(defs.map((d) => [d.role, d]))
  for (const role of SEVEN_ROLES) {
    const def = byRole.get(role)!
    assert.equal(def.version, '1.0.0')
    assert.equal(def.skillSha256.length, 64)
    assert.equal(typeof def.schema, 'object')
  }
  assert.equal(byRole.get('Manager')!.capability, 'report-only')
  assert.equal(byRole.get('Developer')!.capability, 'local-html-commit')
  assert.equal(byRole.get('Tester')!.capability, 'offline-browser')
  const again = loadRole('Manager')
  assert.equal(again.skillSha256, byRole.get('Manager')!.skillSha256)
})

test('T14 非法角色输出被拦截，不进入下游', () => {
  assert.throws(
    () =>
      validate('Manager', {
        objective: 'x',
        checks: [{ id: 'R1', check: 'x', owner: 'Tester' }],
        deliverables: ['a'],
        blockers: [],
      }, webTask),
    /missing, duplicate or unknown coverage/,
  )
  assert.throws(
    () =>
      validate('Developer', {
        ...developerArtifact,
        html: '<!doctype html><script>alert(1)</script>',
      }, webTask),
    /active or external content/,
  )
  assert.throws(
    () =>
      validate('Researcher', {
        facts: [{ sourceId: 'missing', quote: 'x', finding: 'x' }],
        assumptions: [],
        unknowns: [],
        directions: ['a'],
      }, webTask),
    /unknown source or quote/,
  )
  assert.throws(
    () =>
      validate('Reviewer', {
        ...reviewerPass(),
        issues: [
          {
            severity: 'blocker',
            location: 'index.html',
            evidence: 'x',
            owner: 'Developer',
            fix: 'fix',
          },
        ],
      }, webTask, true),
    /pass requires/,
  )
})

test('T15 按任务类型选择工作流：算法四角色，游戏七角色', () => {
  assert.deepEqual(workflowForTask(webTask), SEVEN_ROLES)
  assert.deepEqual(workflowForTask({ ...webTask, kind: 'algorithm' }), ALGORITHM_ROLES)
})

test('T39 路由计划保存启用角色、跳过原因、依赖与输入版本', () => {
  const game = buildRoutingPlan(webTask)
  assert.deepEqual(game.roles, SEVEN_ROLES)
  assert.deepEqual(game.skipped, [])
  assert.equal(game.inputVersions.taskHash.length, 64)
  assert.equal(game.inputVersions.skills.Manager?.version, '1.0.0')
  assert.deepEqual(game.dependencies.Developer, ['Manager', 'Researcher', 'Product', 'Designer'])

  const algorithm = buildRoutingPlan({ ...webTask, kind: 'algorithm' })
  assert.deepEqual(algorithm.roles, ALGORITHM_ROLES)
  assert.deepEqual(
    algorithm.skipped.map((s) => s.role),
    ['Researcher', 'Product', 'Designer'],
  )
  assert.ok(algorithm.skipped.every((s) => s.reason.length > 0))
  assert.deepEqual(algorithm.dependencies.Tester, ['Manager', 'Developer'])
})

test('T36/T37/T38 Researcher、Product、Designer 合法产物通过校验', () => {
  assert.doesNotThrow(() => validate('Researcher', researcherArtifact, webTask))
  assert.doesNotThrow(() => validate('Product', productArtifact, webTask))
  assert.doesNotThrow(() => validate('Designer', designerArtifact, webTask))
  assert.doesNotThrow(() => validate('Manager', managerArtifact, webTask))
  assert.doesNotThrow(() => validate('Tester', testerArtifact, webTask))
  assert.doesNotThrow(() => validate('Reviewer', reviewerPass(), webTask, true))
})

test('T14 检查点配置与产物可持久化，截断后可恢复未完成部分', () => {
  const root = mkdtempSync(join(tmpdir(), 'agentos-roles-'))
  try {
    const workspace = createWorkspace(root, 'checkpoint-task')
    const manifest = initCheckpoint(workspace, webTask, SEVEN_ROLES, 2, {}, {})
    const artifactSha = writeArtifact(workspace, 'Manager', managerArtifact)
    appendEntry(workspace, manifest, {
      role: 'Manager',
      round: 1,
      sessionId: 'session-1',
      model: 'gpt-6.2-sol',
      effort: null,
      skillVersion: '1.0.0',
      skillSha256: loadRole('Manager').skillSha256,
      artifactSha256: artifactSha,
      upstreamDigest: upstreamDigestOf([]),
      usage: { input_tokens: 10, output_tokens: 1 },
      completedAt: new Date().toISOString(),
    })
    const loaded = loadCheckpoint(workspace)
    assert.equal(loaded?.entries.length, 1)
    assert.equal(latestEntryFor(loaded!, 'Manager')?.sessionId, 'session-1')
    truncateFrom(workspace, loaded!, 0)
    assert.equal(loadCheckpoint(workspace)?.entries.length, 0)
    // 相同配置重新初始化不报错
    assert.doesNotThrow(() => initCheckpoint(workspace, webTask, SEVEN_ROLES, 2, {}, {}))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
