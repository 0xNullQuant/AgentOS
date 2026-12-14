import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runPipeline } from '@agentos/roles'
import { createWorkspace } from '@agentos/workspaces'

const rootDir = resolve(fileURLToPath(new URL('..', import.meta.url)))
const model = process.env.AGENTOS_MODEL || 'deepseek-flash'
const task = {
  kind: 'game',
  title: '山野读书会 · 离线活动指南',
  goal: '制作一张中文离线活动指南，使用原生 details 和 summary 展示抵达说明。',
  constraints: ['单文件 index.html，完全离线，不使用脚本、外部资源或链接。', '使用原生 details 和 summary。'],
  sources: [
    { id: 'notice', text: '使用原生 details 和 summary 展示抵达说明，点击后展开，再次点击收起。' },
  ],
  requirements: [
    { id: 'R1', text: '主标题显示山野读书会', target: 'title', click: [], expect: '山野读书会', visible: true },
    { id: 'R2', text: '集合信息包含 09:30', target: 'meeting', click: [], expect: '09:30', visible: true },
    { id: 'R3', text: '初始时抵达说明不可见', target: 'route', click: [], expect: '东门', visible: false },
    { id: 'R4', text: '点击 toggle 后可见', target: 'route', click: ['toggle'], expect: '东门', visible: true },
    { id: 'R5', text: '再次点击收起', target: 'route', click: ['toggle', 'toggle'], expect: '东门', visible: false },
  ],
}

const workspaceRoot = process.env.AGENTOS_WORKSPACES_DIR || join(rootDir, 'workspaces')
const taskId = process.env.AGENTOS_WORKSPACE_TASK_ID || `p3-e2e-${randomUUID().slice(0, 8)}`
const workspace = createWorkspace(workspaceRoot, taskId)
const evidenceDir = join(rootDir, 'docs/evidence/p3-e2e')
mkdirSync(evidenceDir, { recursive: true, mode: 0o700 })
const events = []

try {
  const result = await runPipeline({
    workspace,
    task,
    maxRounds: 2,
    models: {
      Manager: model,
      Researcher: model,
      Product: model,
      Designer: model,
      Developer: model,
      Tester: model,
      Reviewer: process.env.AGENTOS_REVIEWER_MODEL || 'deepseek-v4-pro',
    },
    timeoutMs: 300_000,
    onEvent: (kind, payload) => {
      const line = { at: new Date().toISOString(), kind, payload }
      events.push(line)
      console.log(JSON.stringify(line))
    },
  })

  const summary = {
    ok: result.ok,
    verdict: result.verdict,
    rounds: result.rounds,
    rolesCompleted: result.rolesCompleted,
    usageTotal: result.usageTotal,
    cost: result.cost,
    routing: result.routing,
    artifactCommit: result.artifactCommit,
    taskId,
    model,
    workspace: workspace.dir,
    entries: result.entries.map((entry) => ({
      role: entry.role,
      round: entry.round,
      model: entry.model,
      skillVersion: entry.skillVersion,
      usage: entry.usage,
      commit: entry.commit ?? null,
      completedAt: entry.completedAt,
    })),
    historyEntries: result.historyEntries.map((entry) => ({
      role: entry.role,
      round: entry.round,
      model: entry.model,
      usage: entry.usage,
      commit: entry.commit ?? null,
    })),
  }
  writeFileSync(join(evidenceDir, 'e2e-result.json'), JSON.stringify(summary, null, 2) + '\n', {
    mode: 0o600,
  })
  writeFileSync(join(evidenceDir, 'events.jsonl'), events.map((e) => JSON.stringify(e)).join('\n') + '\n', {
    mode: 0o600,
  })
  for (const role of ['Manager', 'Researcher', 'Product', 'Designer', 'Developer', 'Tester', 'Reviewer']) {
    const file = join(workspace.outputsDir, 'roles', `${role}.json`)
    if (existsSync(file)) copyFileSync(file, join(evidenceDir, `${role}.json`))
  }
  const tests = JSON.parse(readFileSync(join(workspace.outputsDir, 'roles', 'Tester.json'), 'utf8'))
  for (const row of (tests.results ?? []).slice(0, 4)) {
    const src = join(workspace.outputsDir, row.shot)
    if (existsSync(src)) copyFileSync(src, join(evidenceDir, `screenshot-${row.id}-${row.variant}.png`))
  }
  console.log('P3_E2E_RESULT ' + JSON.stringify(summary))
} catch (err) {
  const summary = {
    ok: false,
    error: err instanceof Error ? err.message : String(err),
    taskId,
    model,
    workspace: workspace.dir,
  }
  writeFileSync(join(evidenceDir, 'e2e-result.json'), JSON.stringify(summary, null, 2) + '\n', {
    mode: 0o600,
  })
  writeFileSync(join(evidenceDir, 'events.jsonl'), events.map((e) => JSON.stringify(e)).join('\n') + '\n', {
    mode: 0o600,
  })
  console.error('P3_E2E_FAILED ' + JSON.stringify(summary))
  process.exitCode = 1
}
