import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  RoleArtifactError,
  RoleExecutionError,
  artifactFile,
  developWeb,
  digest,
  historyDir,
  loadCheckpoint,
  manifestPath,
  runPipeline,
  summarizeCost,
  type Manifest,
} from '@agentos/roles'
import { createWorkspace } from '@agentos/workspaces'
import {
  claimNext,
  createTask,
  getTask,
  openDatabase,
  reclaimExpiredLeases,
} from '@agentos/db'
import { TaskScheduler } from '@agentos/engine'
import { createTestInvoker } from './p3-invoker.ts'
import { developerArtifact, webTask } from './p3-fixtures.ts'

function tempWorkspace(taskId: string) {
  const root = mkdtempSync(join(tmpdir(), 'agentos-p3-review-'))
  return { root, workspace: createWorkspace(root, taskId) }
}

function writeManifest(workspace: ReturnType<typeof createWorkspace>, manifest: Manifest) {
  writeFileSync(manifestPath(workspace), JSON.stringify(manifest, null, 2) + '\n')
}

test('T39 上游 Design 产物变化后下游检查点失效，保留已完成的 Manager/Researcher/Product', async () => {
  const { root, workspace } = tempWorkspace('upstream-change')
  try {
    const first = createTestInvoker()
    const firstResult = await runPipeline({
      workspace,
      task: webTask,
      maxRounds: 2,
      invoke: first.invoke,
    })
    assert.equal(firstResult.ok, true)
    assert.equal(loadCheckpoint(workspace)?.entries.length, 7)

    const designerFile = artifactFile(workspace, 'Designer')
    const designer = JSON.parse(readFileSync(designerFile, 'utf8'))
    designer.layout = designer.layout + '（设计变更）'
    writeFileSync(designerFile, JSON.stringify(designer, null, 2) + '\n')

    const second = createTestInvoker()
    const secondResult = await runPipeline({
      workspace,
      task: webTask,
      maxRounds: 2,
      invoke: second.invoke,
    })
    assert.equal(secondResult.ok, true)
    assert.equal(secondResult.reconciliation?.invalidatedFrom, 3)
    assert.deepEqual(Object.keys(second.roleCalls).sort(), ['Designer', 'Developer', 'Reviewer', 'Tester'])
    assert.equal(second.roleCalls.Manager, undefined)
    assert.equal(second.roleCalls.Researcher, undefined)
    assert.equal(second.roleCalls.Product, undefined)
    const manifest = loadCheckpoint(workspace)!
    assert.equal(manifest.entries.length, 7)
    assert.equal(manifest.history.length, 4)
    assert.equal(manifest.entries[3].round, 2)
    const archived = readdirSync(historyDir(workspace))
    assert.ok(archived.length >= 4)
    const cost = summarizeCost(manifest)
    assert.equal(cost.calls, 11)
    assert.equal(cost.reworkCalls, 4)
    assert.equal(cost.truncatedRuns, 4)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('T39 Skill 哈希变化使该角色及下游失效，之前产物保留', async () => {
  const { root, workspace } = tempWorkspace('skill-change')
  try {
    const first = createTestInvoker()
    const r1 = await runPipeline({ workspace, task: webTask, maxRounds: 2, invoke: first.invoke })
    assert.equal(r1.ok, true)
    const manifest = loadCheckpoint(workspace)!
    manifest.entries[1].skillSha256 = 'f'.repeat(64)
    writeManifest(workspace, manifest)

    const second = createTestInvoker()
    const r2 = await runPipeline({ workspace, task: webTask, maxRounds: 2, invoke: second.invoke })
    assert.equal(r2.ok, true)
    assert.equal(r2.reconciliation?.invalidatedFrom, 1)
    assert.equal(second.roleCalls.Manager, undefined)
    assert.deepEqual(Object.keys(second.roleCalls).sort(), [
      'Designer',
      'Developer',
      'Product',
      'Researcher',
      'Reviewer',
      'Tester',
    ])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('T14/T39 角色产物与 Git commit 一致；Tester commit 不一致会失效并重跑', async () => {
  const { root, workspace } = tempWorkspace('commit-consistency')
  try {
    const first = createTestInvoker()
    await runPipeline({ workspace, task: webTask, maxRounds: 2, invoke: first.invoke })
    const dev = JSON.parse(readFileSync(artifactFile(workspace, 'Developer'), 'utf8'))
    const tester = JSON.parse(readFileSync(artifactFile(workspace, 'Tester'), 'utf8'))
    const reviewer = JSON.parse(readFileSync(artifactFile(workspace, 'Reviewer'), 'utf8'))
    assert.equal(tester.commit, dev.commit)
    assert.equal(reviewer.commit, dev.commit)
    const html = execFileSync('git', ['-C', workspace.repoDir, 'show', `${dev.commit}:index.html`], {
      encoding: 'utf8',
    })
    assert.equal(digest(html), dev.sha256)

    tester.commit = '0'.repeat(40)
    const testerFile = artifactFile(workspace, 'Tester')
    writeFileSync(testerFile, JSON.stringify(tester, null, 2) + '\n')
    const manifest = loadCheckpoint(workspace)!
    manifest.entries[5].artifactSha256 = digest(readFileSync(testerFile, 'utf8'))
    writeManifest(workspace, manifest)

    const second = createTestInvoker()
    const r2 = await runPipeline({ workspace, task: webTask, maxRounds: 2, invoke: second.invoke })
    assert.equal(r2.ok, true)
    assert.equal(r2.reconciliation?.invalidatedFrom, 5)
    assert.deepEqual(Object.keys(second.roleCalls).sort(), ['Reviewer', 'Tester'])
    const newTester = JSON.parse(readFileSync(testerFile, 'utf8'))
    assert.equal(newTester.commit, dev.commit)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('T19 多个 blocker 按最早责任角色定向返工，保留上游和历史产物', async () => {
  const { root, workspace } = tempWorkspace('multi-blocker')
  try {
    const feedbackSeen: unknown[] = []
    const invoker = createTestInvoker({
      reviews: [
        { type: 'block', blockers: [{ owner: 'Developer' }, { owner: 'Designer' }] },
        { type: 'pass' },
      ],
      onAttempt: ({ role, options }) => {
        if (role === 'Developer' && options.feedback?.length) feedbackSeen.push(options.feedback)
      },
    })
    const result = await runPipeline({
      workspace,
      task: webTask,
      maxRounds: 3,
      invoke: invoker.invoke,
    })
    assert.equal(result.ok, true)
    assert.equal(result.rounds, 2)
    assert.equal(invoker.roleCalls.Manager, 1)
    assert.equal(invoker.roleCalls.Researcher, 1)
    assert.equal(invoker.roleCalls.Product, 1)
    assert.equal(invoker.roleCalls.Designer, 2)
    assert.equal(invoker.roleCalls.Developer, 2)
    assert.equal(invoker.roleCalls.Tester, 2)
    assert.equal(invoker.roleCalls.Reviewer, 2)
    const manifest = loadCheckpoint(workspace)!
    assert.equal(manifest.history.length, 4)
    assert.equal(manifest.entries.length, 7)
    assert.ok(readdirSync(historyDir(workspace)).length >= 4)
    assert.ok(feedbackSeen.length > 0)
    assert.ok(JSON.stringify(feedbackSeen).includes('blocker'))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('T19 连续相同阻塞且责任产物无变化时暂停为 no_progress；临近截止时停止新轮次', async () => {
  const { root, workspace } = tempWorkspace('no-progress')
  try {
    const invoker = createTestInvoker({
      reviews: [
        { type: 'block', blockers: [{ owner: 'Developer' }] },
        { type: 'block', blockers: [{ owner: 'Developer' }] },
        { type: 'pass' },
      ],
      developerHtml: () => developerArtifact.html,
    })
    const result = await runPipeline({
      workspace,
      task: webTask,
      maxRounds: 4,
      invoke: invoker.invoke,
    })
    assert.equal(result.ok, false)
    assert.equal(result.reason, 'no_progress')
    assert.equal(invoker.roleCalls.Reviewer, 2)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const { root: root2, workspace: ws2 } = tempWorkspace('deadline')
  try {
    const invoker = createTestInvoker()
    const result = await runPipeline({
      workspace: ws2,
      task: webTask,
      maxRounds: 2,
      deadline: new Date(Date.now() + 60_000).toISOString(),
      minRemainingMs: 300_000,
      invoke: invoker.invoke,
    })
    assert.equal(result.ok, false)
    assert.equal(result.reason, 'deadline_near')
    assert.equal(invoker.calls.length, 0)
  } finally {
    rmSync(root2, { recursive: true, force: true })
  }
})

test('T14 重复执行与提交崩溃幂等：不重复提交、不重复写检查点', async () => {
  const { root, workspace } = tempWorkspace('idempotent')
  try {
    const manual = developWeb(workspace, webTask, developerArtifact, 1)
    const countCommits = () =>
      Number(
        execFileSync('git', ['-C', workspace.repoDir, 'rev-list', '--count', 'agent/developer'], {
          encoding: 'utf8',
        }).trim(),
      )
    assert.equal(countCommits(), 2) // baseline + first developer commit

    const invoker = createTestInvoker()
    const r1 = await runPipeline({ workspace, task: webTask, maxRounds: 2, invoke: invoker.invoke })
    assert.equal(r1.ok, true)
    assert.equal(r1.artifactCommit, manual.commit)
    assert.equal(countCommits(), 2)
    const attemptsAfterFirst = loadCheckpoint(workspace)!.attempts.length
    assert.equal(attemptsAfterFirst, 7)

    const noCall = createTestInvoker({
      onAttempt: () => {
        throw new Error('completed pipeline should not invoke roles again')
      },
    })
    const r2 = await runPipeline({ workspace, task: webTask, maxRounds: 2, invoke: noCall.invoke })
    assert.equal(r2.ok, true)
    assert.equal(noCall.calls.length, 0)
    assert.equal(countCommits(), 2)
    assert.equal(loadCheckpoint(workspace)!.attempts.length, attemptsAfterFirst)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('模型结构不合法时有界重试并升级模型，成本包含失败、重试、缓存与非缓存 Token', async () => {
  const { root, workspace } = tempWorkspace('retry-escalation')
  try {
    const failedUsage = {
      input_tokens: 100,
      cached_input_tokens: 40,
      cache_write_input_tokens: 0,
      output_tokens: 10,
      reasoning_output_tokens: 5,
    }
    const invoker = createTestInvoker({
      onAttempt: ({ role, model, attempt }) => {
        if (role === 'Developer' && attempt === 1) {
          throw new RoleArtifactError('Developer', 'model output is not valid JSON', {
            model,
            usage: failedUsage,
            sessionId: 'failed-developer-session',
            validationError: 'model output is not valid JSON',
          })
        }
      },
    })
    const result = await runPipeline({
      workspace,
      task: webTask,
      maxRounds: 2,
      models: {
        Manager: 'flash',
        Researcher: 'flash',
        Product: 'flash',
        Designer: 'flash',
        Developer: 'flash',
        Tester: 'flash',
        Reviewer: 'flash',
      },
      fallbackModels: { Developer: 'pro' },
      maxAttemptsPerRole: 2,
      invoke: invoker.invoke,
    })
    assert.equal(result.ok, true)
    const devCalls = invoker.calls.filter((c) => c.role === 'Developer')
    assert.deepEqual(devCalls.map((c) => c.model), ['flash', 'pro'])
    const devEntry = result.entries.find((e) => e.role === 'Developer')!
    assert.equal(devEntry.model, 'pro')
    assert.equal(result.cost.failedCalls, 1)
    assert.equal(result.cost.retryCalls, 1)
    assert.equal(result.cost.calls, 8)
    assert.equal(result.cost.byModel.flash.calls, 7)
    assert.equal(result.cost.byModel.flash.failedCalls, 1)
    assert.equal(result.cost.byModel.pro.calls, 1)
    assert.equal(result.cost.input_tokens, 170)
    assert.equal(result.cost.cached_input_tokens, 68)
    assert.equal(result.cost.uncached_input_tokens, 102)
    assert.equal(result.cost.output_tokens, 24)
    assert.equal(result.cost.reasoning_output_tokens, 12)
    const manifest = loadCheckpoint(workspace)!
    const failed = manifest.attempts.find((a) => a.status === 'failed')!
    assert.equal(failed.validationError, 'model output is not valid JSON')
    assert.equal(failed.usage?.input_tokens, 100)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('模型超时按上限重试并升级后明确失败；登录错误不盲目重试', async () => {
  const { root, workspace } = tempWorkspace('retry-timeout')
  try {
    const timeoutInvoker = createTestInvoker({
      onAttempt: ({ role, model }) => {
        if (role === 'Tester') {
          throw new RoleExecutionError('Tester', 'timeout', 'timeout', {
            model,
            usage: { input_tokens: 50, cached_input_tokens: 20, output_tokens: 5, reasoning_output_tokens: 2 },
            sessionId: 'timeout-session',
          })
        }
      },
    })
    await assert.rejects(
      () =>
        runPipeline({
          workspace,
          task: webTask,
          maxRounds: 2,
          models: { Tester: 'flash' },
          fallbackModels: { Tester: 'pro' },
          maxAttemptsPerRole: 2,
          invoke: timeoutInvoker.invoke,
        }),
      /Tester execution timeout/,
    )
    const testerCalls = timeoutInvoker.calls.filter((c) => c.role === 'Tester')
    assert.deepEqual(testerCalls.map((c) => c.model), ['flash', 'pro'])
    assert.equal(timeoutInvoker.calls.some((c) => c.role === 'Reviewer'), false)
    const manifest = loadCheckpoint(workspace)!
    const cost = summarizeCost(manifest)
    assert.equal(cost.failedCalls, 2)
    assert.equal(cost.retryCalls, 1)
    assert.equal(cost.byModel.pro.failedCalls, 1)
    assert.equal(cost.calls, 7) // 5 upstream + 2 Tester attempts
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const { root: root2, workspace: ws2 } = tempWorkspace('no-retry-login')
  try {
    const invoker = createTestInvoker({
      onAttempt: ({ role, model }) => {
        if (role === 'Manager') {
          throw new RoleExecutionError('Manager', 'failed', 'login', {
            model,
            usage: { input_tokens: 5, cached_input_tokens: 0, output_tokens: 0, reasoning_output_tokens: 0 },
            sessionId: null,
          })
        }
      },
    })
    await assert.rejects(
      () =>
        runPipeline({
          workspace: ws2,
          task: webTask,
          maxAttemptsPerRole: 3,
          invoke: invoker.invoke,
        }),
      /Manager execution failed: login/,
    )
    assert.equal(invoker.calls.length, 1)
    assert.equal(summarizeCost(loadCheckpoint(ws2)!).calls, 1)
  } finally {
    rmSync(root2, { recursive: true, force: true })
  }
})

test('T14/T19 角色级异常退出恢复：数据库重领与检查点续跑不重复已完成角色', async () => {
  const base = mkdtempSync(join(tmpdir(), 'agentos-p3-recovery-'))
  const dbPath = join(base, 'agentos.db')
  const workspaces = join(base, 'workspaces')
  try {
    let db = openDatabase(dbPath)
    const { task } = createTask(db, {
      platform: 'make.fun',
      competitionSlug: 'p3-recovery',
      title: '恢复任务',
      maxAttempts: 2,
    })
    const t0 = new Date('2026-12-14T12:00:00.000Z')
    const claim1 = claimNext(db, { workerId: 'worker-a', leaseMs: 1000, maxActivePerPlatform: 1, now: t0 })
    assert.ok(claim1)
    const workspace = createWorkspace(workspaces, task.id)
    const failing = createTestInvoker({
      onAttempt: ({ role }) => {
        if (role === 'Developer') throw new Error('worker-a simulated crash')
      },
    })
    await assert.rejects(
      () => runPipeline({ workspace, task: webTask, maxRounds: 2, invoke: failing.invoke }),
      /worker-a simulated crash/,
    )
    assert.equal(loadCheckpoint(workspace)?.entries.length, 4)
    db.close()

    // 模拟新 worker：重新打开数据库、回收过期租约并领取同一任务
    db = openDatabase(dbPath)
    const reclaim = reclaimExpiredLeases(db, { now: new Date(t0.getTime() + 2000) })
    assert.equal(reclaim[0].action, 'requeued')
    const scheduler = new TaskScheduler(db, { workerId: 'worker-b', leaseMs: 60_000 })
    const claim2 = scheduler.claim(new Date(t0.getTime() + 2100))
    assert.ok(claim2)
    assert.equal(claim2.task.id, task.id)
    assert.equal(claim2.attempt, 2)

    const resumed = createTestInvoker()
    const ws2 = createWorkspace(workspaces, task.id)
    const result = await runPipeline({ workspace: ws2, task: webTask, maxRounds: 2, invoke: resumed.invoke })
    assert.equal(result.ok, true)
    assert.deepEqual(Object.keys(resumed.roleCalls).sort(), ['Developer', 'Reviewer', 'Tester'])
    assert.equal(loadCheckpoint(ws2)?.entries.length, 7)
    assert.equal(loadCheckpoint(ws2)?.history.length, 0)
    scheduler.complete(claim2, { verdict: 'pass' }, new Date(t0.getTime()+3000))
    assert.equal(getTask(db, task.id)?.state, 'completed')
    db.close()
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})
