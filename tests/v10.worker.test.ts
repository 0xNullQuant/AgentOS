import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createTask, getTask, listArtifacts, listEvents, listRuns, openDatabase } from '@agentos/db'
import { webTask } from './p3-fixtures.ts'

function queue(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'agentos-contract-'))
  const path = join(root, 'queue.db')
  const ws = join(root, 'workspaces')
  const db = openDatabase(path)
  t.after(() => { db.close(); rmSync(root, { recursive: true, force: true }) })
  function execute(payload: unknown, policy = '[]') {
    // Bypass the public enqueue API to simulate a stale or modified queue.
    const { task } = createTask(db, { title: 'contract', payload })
    execFileSync(process.execPath, ['apps/worker/src/worker.ts', '--once'], {
      env: {
        ...process.env, AGENTOS_DB_PATH: path, AGENTOS_WORKSPACES_DIR: ws, AGENTOS_MAKEFUN_ENABLED: '0',
        AGENTOS_LEGACY_CLI_ALLOWLIST: policy, AGENTOS_CODEX_BIN: resolve('tests/fixtures/codex-fake.mjs'),
        FAKE_CODEX_MODE: 'usage-limit-stderr', FAKE_ARGV_LOG: join(root, 'calls'),
      },
      timeout: 20000, stdio: 'pipe',
    })
    return getTask(db, task.id)!
  }
  return { root, ws, db, execute }
}

test('V10 未知类型携带有效命令也不得启动，拒绝事件不回显数据', (t) => {
  const { db, execute, ws } = queue(t)
  const task = execute({ type: 'unknown', command: process.execPath, args: ['-v'], input: 'private-example' })
  assert.equal(task.state, 'failed')
  assert.equal(task.failureCode, 'execution_type_unknown')
  const events = listEvents(db, task.id)
  assert.ok(events.some(e => e.kind === 'executor.rejected' && e.runId === listRuns(db, task.id)[0].id))
  assert.ok(!events.some(e => e.kind === 'executor.process.started'))
  assert.ok(!JSON.stringify(events).includes('private-example'))
  assert.ok(!existsSync(join(ws, task.id)))
  assert.deepEqual(listArtifacts(db, task.id), [])
})

test('V10 不放行原始脚本、环境覆盖、坏版本或不合规网页参数', (t) => {
  const { db, execute, ws, root } = queue(t)
  for (const payload of [
    { command: process.execPath, args: ['-e', 'console.log(1)'] },
    { command: process.execPath, args: ['-v'], env: { SAFE_FLAG: 'x' } },
    { type: 'p3', version: 99, task: webTask },
    { version: 1, type: 'web.pipeline', input: { task: webTask, maxAttemptsPerRole: 0 } },
    { type: 'p3', task: webTask, models: { Unexpected: 'sample' } },
    { version: 1, type: 'node.version', input: { args: ['-v'] } },
  ]) {
    const task = execute(payload)
    assert.equal(task.state, 'failed')
    assert.ok(!existsSync(join(ws, task.id)))
    assert.equal(listRuns(db, task.id)[0].status, 'failed')
    assert.ok(!listEvents(db, task.id).some(e => ['p3.started', 'executor.process.started'].includes(e.kind)))
  }
  assert.ok(!existsSync(join(root, 'calls')))
})

test('V10 排队后撤回旧命令授权可阻断执行，精确匹配保留兼容', (t) => {
  const { execute, ws } = queue(t)
  const old = { command: process.execPath, args: ['-p', '1+1'] }
  const rule = { ...old, source: 'local', scope: 'default' }
  for (const policy of ['[]', 'bad json', JSON.stringify([{ ...rule, scope: 'other' }])]) {
    const task = execute(old, policy)
    assert.equal(task.state, 'failed')
    assert.ok(!existsSync(join(ws, task.id)))
  }
  const policy = JSON.stringify([rule])
  assert.equal(execute({ ...old, input: 'extra' }, policy).state, 'failed')
  assert.equal(execute({ ...old, args: ['-p', '1+2'] }, policy).state, 'failed')
  assert.equal(execute(old, policy).state, 'completed')
})

test('V10 新版网页流程复用截止保护，结果产物标记版本', (t) => {
  const { db, execute, ws, root } = queue(t)
  const task = execute({ version: 1, type: 'web.pipeline', input: {
    task: webTask, deadline: '2020-01-01T00:00:00Z',
  } })
  assert.equal(task.failureCode, 'deadline_passed')
  const [artifact] = listArtifacts(db, task.id)
  const report = JSON.parse(readFileSync(join(ws, task.id, artifact.path), 'utf8'))
  assert.equal(report.version, 1)
  assert.equal(report.type, 'web.pipeline')
  assert.equal(report.reason, 'deadline_passed')
  assert.ok(!existsSync(join(root, 'calls')))
})

test('V10 本地执行只把正文当作输入，产物与任务结果一致', (t) => {
  const { db, execute, ws } = queue(t)
  const task = execute({ version: 1, type: 'markdown.headings', input: { text: '# Hello\n--version\n## Again' } })
  assert.equal(task.state, 'completed')
  const result = JSON.parse(task.resultJson!)
  assert.equal(result.version, 1)
  assert.equal(result.type, 'markdown.headings')
  assert.deepEqual(result.output, { headings: 2 })
  const [artifact] = listArtifacts(db, task.id)
  const report = JSON.parse(readFileSync(join(ws, task.id, artifact.path), 'utf8'))
  assert.deepEqual(report.output, result.output)
  assert.equal(result.sha256, artifact.sha256)
})
