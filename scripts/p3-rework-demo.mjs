import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  artifactFile,
  buildRoutingPlan,
  digest,
  loadRole,
  manifestPath,
  runPipeline,
  upstreamDigestOf,
  writeArtifact,
} from '@agentos/roles'
import { commitOnRoleBranch, createWorkspace } from '@agentos/workspaces'

const rootDir = resolve(fileURLToPath(new URL('..', import.meta.url)))
const originalDir = resolve(
  rootDir,
  process.env.AGENTOS_REAL_E2E_WORKSPACE || 'workspaces/p3-e2e-a0529720',
)
if (!existsSync(join(originalDir, '.agentos/manifest.json'))) {
  throw new Error(`completed real e2e workspace not found: ${originalDir}`)
}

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
const models = {
  Manager: 'deepseek-flash',
  Researcher: 'deepseek-flash',
  Product: 'deepseek-flash',
  Designer: 'deepseek-flash',
  Developer: 'deepseek-flash',
  Tester: 'deepseek-flash',
  Reviewer: 'deepseek-v4-pro',
}
const fallbackModels = {
  Developer: 'deepseek-v4-pro',
  Tester: 'deepseek-v4-pro',
  Reviewer: 'deepseek-v4-pro',
}

const originalManifest = JSON.parse(readFileSync(join(originalDir, '.agentos/manifest.json'), 'utf8'))
const preservedRoles = ['Manager', 'Researcher', 'Product', 'Designer']
const preservedEntries = preservedRoles.map((role) => {
  const entry = originalManifest.entries.find((e) => e.role === role)
  if (!entry) throw new Error(`original e2e missing ${role}`)
  return entry
})
const originalDeveloper = originalManifest.entries.find((e) => e.role === 'Developer')
if (!originalDeveloper?.commit) throw new Error('original e2e missing Developer commit')
const correctHtml = execFileSync(
  'git',
  ['-C', join(originalDir, 'repo'), 'show', `${originalDeveloper.commit}:index.html`],
  { encoding: 'utf8' },
)
if (!correctHtml.includes('东门')) throw new Error('original HTML missing expected text')
const defectiveHtml = correctHtml.replace('东门', '北门')

const workspaceRoot = process.env.AGENTOS_WORKSPACES_DIR || join(rootDir, 'workspaces')
const taskId = `p3-rework-${randomUUID().slice(0, 8)}`
const workspace = createWorkspace(workspaceRoot, taskId)
mkdirSync(join(workspace.outputsDir, 'roles'), { recursive: true, mode: 0o700 })
for (const role of preservedRoles) {
  copyFileSync(
    join(originalDir, 'outputs/roles', `${role}.json`),
    artifactFile(workspace, role),
  )
}

const defectCommit = commitOnRoleBranch(
  workspace,
  'developer',
  [{ path: 'index.html', content: defectiveHtml }],
  'CONTROLLED TEST DEFECT: route text intentionally wrong (北门)',
)
const devDef = loadRole('Developer')
const defectiveDeveloperArtifact = {
  summary: '受控测试缺陷：路线文本故意由“东门”改为“北门”，用于验证 Reviewer 驳回后的定向返工',
  instructions: '直接打开 index.html',
  knownIssues: ['CONTROLLED TEST DEFECT: route 文本故意错误，仅用于返工验证'],
  commit: defectCommit,
  sha256: digest(defectiveHtml),
  selfCheck: { missing: [], passed: true },
}
const defectiveArtifactSha = writeArtifact(workspace, 'Developer', defectiveDeveloperArtifact)

const seededManifest = {
  ...originalManifest,
  routing: buildRoutingPlan(task),
  entries: [...preservedEntries],
  history: [],
  attempts: preservedEntries.map(
    (entry) => ({
      role: entry.role,
      round: entry.round,
      attempt: 1,
      model: entry.model,
      effort: entry.effort ?? null,
      status: 'completed',
      sessionId: entry.sessionId,
      usage: entry.usage,
      errorCode: null,
      errorMessage: null,
      validationError: null,
      completedAt: entry.completedAt,
    }),
  ),
  rework: [],
}
seededManifest.entries.push({
  role: 'Developer',
  round: 1,
  sessionId: 'controlled-defect',
  model: 'seeded-defect',
  effort: null,
  skillVersion: devDef.version,
  skillSha256: devDef.skillSha256,
  artifactSha256: defectiveArtifactSha,
  upstreamDigest: upstreamDigestOf(preservedEntries),
  usage: null,
  completedAt: new Date().toISOString(),
  commit: defectCommit,
})
mkdirSync(join(workspace.dir, '.agentos'), { recursive: true, mode: 0o700 })
writeFileSync(manifestPath(workspace), JSON.stringify(seededManifest, null, 2) + '\n')

const evidenceDir = join(rootDir, 'docs/evidence/p3-rework')
mkdirSync(evidenceDir, { recursive: true, mode: 0o700 })
const events = []
const result = await runPipeline({
  workspace,
  task,
  maxRounds: 2,
  models,
  fallbackModels,
  maxAttemptsPerRole: 2,
  timeoutMs: 300_000,
  onEvent: (kind, payload) => {
    const line = { at: new Date().toISOString(), kind, payload }
    events.push(line)
    console.log(JSON.stringify(line))
  },
})

const manifest = JSON.parse(readFileSync(manifestPath(workspace), 'utf8'))
const developer = manifest.entries.find((e) => e.role === 'Developer')
const tester = manifest.entries.find((e) => e.role === 'Tester')
const reviewer = manifest.entries.find((e) => e.role === 'Reviewer')
const checks = {
  pass: result.ok === true && result.verdict === 'pass',
  reworkRounds: result.rounds === 2,
  feedbackRecorded: manifest.rework.length >= 1 && manifest.rework[0].owner === 'Developer',
  preservedUpstream: preservedEntries.every((orig) => {
    const current = manifest.entries.find((e) => e.role === orig.role)
    return current?.sessionId === orig.sessionId && current?.artifactSha256 === orig.artifactSha256
  }),
  newCommit: Boolean(developer?.commit && developer.commit !== defectCommit),
  testerCommitMatches: tester?.commit === developer?.commit,
  reviewerCommitMatches: reviewer?.commit === developer?.commit,
  historyPreserved: manifest.history.length >= 3,
  costRecorded: result.cost.calls >= 9 && result.cost.reworkCalls >= 3,
}
const summary = {
  ok: result.ok,
  verdict: result.verdict,
  rounds: result.rounds,
  taskId,
  workspace: workspace.dir,
  models,
  fallbackModels,
  controlledDefect: {
    description: '人工将路线文本由东门改为北门，明确标注为 CONTROLLED TEST DEFECT',
    commit: defectCommit,
  },
  fixedCommit: developer?.commit ?? null,
  checks,
  cost: result.cost,
  history: manifest.history.map((entry) => ({
    role: entry.role,
    round: entry.round,
    commit: entry.commit ?? null,
    model: entry.model,
  })),
  rework: manifest.rework,
  entries: manifest.entries.map((entry) => ({
    role: entry.role,
    round: entry.round,
    commit: entry.commit ?? null,
    model: entry.model,
    skillVersion: entry.skillVersion,
    usage: entry.usage,
  })),
  attempts: manifest.attempts.map((a) => ({
    role: a.role,
    round: a.round,
    attempt: a.attempt,
    model: a.model,
    status: a.status,
    errorCode: a.errorCode,
    validationError: a.validationError,
    usage: a.usage,
  })),
}
writeFileSync(join(evidenceDir, 'rework-result.json'), JSON.stringify(summary, null, 2) + '\n', {
  mode: 0o600,
})
writeFileSync(
  join(evidenceDir, 'events.jsonl'),
  events.map((e) => JSON.stringify(e)).join('\n') + '\n',
  { mode: 0o600 },
)
for (const role of ['Manager', 'Researcher', 'Product', 'Designer', 'Developer', 'Tester', 'Reviewer']) {
  const file = artifactFile(workspace, role)
  if (existsSync(file)) copyFileSync(file, join(evidenceDir, `${role}.json`))
}
const tests = JSON.parse(readFileSync(artifactFile(workspace, 'Tester'), 'utf8'))
for (const row of (tests.results ?? []).slice(0, 4)) {
  const src = join(workspace.outputsDir, row.shot)
  if (existsSync(src)) copyFileSync(src, join(evidenceDir, `screenshot-${row.id}-${row.variant}.png`))
}
if (!Object.values(checks).every(Boolean)) {
  console.error('P3_REWORK_CHECKS_FAILED ' + JSON.stringify(checks))
  process.exitCode = 1
} else {
  console.log(
    'P3_REWORK_RESULT ' +
      JSON.stringify({
        ok: result.ok,
        rounds: result.rounds,
        defectCommit,
        fixedCommit: developer?.commit,
        cost: result.cost,
        checks,
      }),
  )
}
