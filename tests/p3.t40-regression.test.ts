import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  ALGORITHM_ROLES,
  buildRoutingPlan,
  loadCheckpoint,
  runPipeline,
} from '@agentos/roles'
import { createWorkspace } from '@agentos/workspaces'
import { createTestInvoker } from './p3-invoker.ts'
import { webTask } from './p3-fixtures.ts'

const fishingTask = {
  ...webTask,
  title: '钓鱼游戏 · 离线玩法指南',
  goal: '制作一张钓鱼游戏离线玩法指南，使用原生 details 和 summary 展示规则。',
}

async function replay(owner: 'Product' | 'Designer' | 'Developer') {
  const root = mkdtempSync(join(tmpdir(), 'agentos-t40-'))
  try {
    const workspace = createWorkspace(root, `t40-${owner.toLowerCase()}`)
    const events: { kind: string; payload?: unknown }[] = []
    const invoker = createTestInvoker({
      reviews: [
        {
          type: 'block',
          blockers: [
            {
              owner,
              location: owner === 'Designer' ? 'design.json#mobile' : 'artifact#' + owner,
              evidence: `${owner} 注入缺陷`,
            },
          ],
        },
        { type: 'pass' },
      ],
    })
    const result = await runPipeline({
      workspace,
      task: fishingTask,
      maxRounds: 3,
      invoke: invoker.invoke,
      onEvent: (kind, payload) => events.push({ kind, payload }),
    })
    return { result, invoker, events, manifest: loadCheckpoint(workspace)! }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

test('T40 回放-需求遗漏：回到 Product，保留 Manager/Researcher，其余重跑并复验', async () => {
  const { result, invoker, events, manifest } = await replay('Product')
  assert.equal(result.ok, true)
  assert.equal(result.rounds, 2)
  assert.equal(invoker.roleCalls.Manager, 1)
  assert.equal(invoker.roleCalls.Researcher, 1)
  assert.equal(invoker.roleCalls.Product, 2)
  assert.equal(invoker.roleCalls.Designer, 2)
  assert.equal(invoker.roleCalls.Developer, 2)
  assert.equal(invoker.roleCalls.Tester, 2)
  assert.equal(invoker.roleCalls.Reviewer, 2)
  assert.equal(manifest.history.length, 5)
  assert.ok(events.some((e) => e.kind === 'pipeline.rework'))
})

test('T40 回放-布局遮挡：回到 Designer，保留 Manager/Researcher/Product', async () => {
  const { result, invoker, manifest } = await replay('Designer')
  assert.equal(result.ok, true)
  assert.equal(invoker.roleCalls.Manager, 1)
  assert.equal(invoker.roleCalls.Researcher, 1)
  assert.equal(invoker.roleCalls.Product, 1)
  assert.equal(invoker.roleCalls.Designer, 2)
  assert.equal(invoker.roleCalls.Developer, 2)
  assert.equal(invoker.roleCalls.Tester, 2)
  assert.equal(invoker.roleCalls.Reviewer, 2)
  assert.equal(manifest.history.length, 4)
})

test('T40 回放-逻辑错误：回到 Developer，保留全部上游产物', async () => {
  const { result, invoker, manifest } = await replay('Developer')
  assert.equal(result.ok, true)
  assert.equal(invoker.roleCalls.Manager, 1)
  assert.equal(invoker.roleCalls.Researcher, 1)
  assert.equal(invoker.roleCalls.Product, 1)
  assert.equal(invoker.roleCalls.Designer, 1)
  assert.equal(invoker.roleCalls.Developer, 2)
  assert.equal(invoker.roleCalls.Tester, 2)
  assert.equal(invoker.roleCalls.Reviewer, 2)
  assert.equal(manifest.history.length, 3)
})

test('T40 Node 算法路由回放：仅路由到四角色，执行 harness 未实现不伪装通过', async () => {
  const algorithmTask = { ...webTask, kind: 'algorithm' as const, title: 'Node 算法题回放' }
  const plan = buildRoutingPlan(algorithmTask)
  assert.deepEqual(plan.roles, ALGORITHM_ROLES)
  assert.deepEqual(plan.skipped.map((s) => s.role), ['Researcher', 'Product', 'Designer'])
  assert.ok(plan.skipped.every((s) => s.reason.length > 0))
  assert.deepEqual(plan.dependencies.Developer, ['Manager'])
  assert.deepEqual(plan.dependencies.Tester, ['Manager', 'Developer'])

  const root = mkdtempSync(join(tmpdir(), 'agentos-t40-algo-'))
  try {
    const workspace = createWorkspace(root, 't40-algorithm')
    await assert.rejects(
      () =>
        runPipeline({
          workspace,
          task: algorithmTask,
          maxRounds: 2,
          invoke: createTestInvoker().invoke,
        }),
      /algorithm task harness is not implemented/,
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
