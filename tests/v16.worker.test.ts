import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { createTask, getTask, listArtifacts, listEvents, listRuns, openDatabase } from '@agentos/db'
import { createWorkspace } from '@agentos/workspaces'
import { webTask } from './p3-fixtures.ts'

const secret = 'synthetic-private-value-for-v16'
const version = { version: 1, type: 'node.version', input: {} }
const web = { version: 1, type: 'web.pipeline', input: { task: webTask } }

function setup(t: TestContext) {
  const base = mkdtempSync(join(tmpdir(), 'v16-worker-'))
  const dbPath = join(base, 'queue.db')
  const root = join(base, 'ws')
  const db = openDatabase(dbPath)
  t.after(() => { db.close(); rmSync(base, { recursive: true, force: true }) })
  const trace = join(base, 'trace')
  function run(payload: unknown, env: Record<string, string> = {}, before?: (id: string) => void) {
    const { task } = createTask(db, { title: 'permission test', payload })
    before?.(task.id)
    execFileSync(process.execPath, ['apps/worker/src/worker.ts', '--once'], {
      env: {
        ...process.env, AGENTOS_DB_PATH: dbPath, AGENTOS_WORKSPACES_DIR: root, AGENTOS_MAKEFUN_ENABLED: '0',
        AGENTOS_CODEX_BIN: resolve('tests/fixtures/codex-fake.mjs'), FAKE_ARGV_LOG: trace,
        AGENTOS_PRIVATE_TOKEN: secret, FAKE_CODEX_MODE: 'usage-limit-stderr', ...env,
      },
      timeout: 20_000, stdio: 'pipe',
    })
    return getTask(db, task.id)!
  }
  function legacy(script: string) {
    const payload = { command: process.execPath, args: ['-e', script] }
    const rule = { ...payload, source: 'local', scope: 'default' }
    return run(payload, { AGENTOS_LEGACY_CLI_ALLOWLIST: JSON.stringify([rule]) })
  }
  function denied(id: string, action: string) {
    const task = getTask(db, id)!
    assert.equal(task.state, 'failed')
    assert.equal(task.failureCode, 'permission_denied')
    const [attempt] = listRuns(db, id)
    const denial = listEvents(db, id).find(e => e.kind === 'permission.denied')
    assert.ok(denial)
    assert.equal(denial.runId, attempt.id)
    assert.equal(JSON.parse(denial.payloadJson!).action, action)
    assert.equal(listArtifacts(db, id).length, 0)
    assert.ok(!JSON.stringify(listEvents(db, id)).includes(secret))
  }
  return { base, db, root, run, trace, denied, legacy }
}

test('V16 私有凭据不得进入 CLI 结果、事件或执行报告', t => {
  const { db, root, legacy } = setup(t)
  const task = legacy(`const msg = ['synthetic-private', 'value-for-v16'].join('-');
    console.log(JSON.stringify({type:msg})); console.error(msg)`)
  assert.equal(task.state, 'completed')
  const report = readFileSync(join(root, task.id, listArtifacts(db, task.id)[0].path), 'utf8')
  for (const text of [report, task.resultJson!, JSON.stringify(listEvents(db, task.id))]) {
    assert.equal(text.includes(secret), false, 'untrusted output reached durable storage')
  }
})

test('V16 无匹配项、无效策略和进程禁令都在工作区创建前生效', t => {
  const { run, root, denied } = setup(t)
  for (const [config, action] of [
    ['[]', 'workspace.read'], ['not-json', 'policy.invalid'],
    [JSON.stringify([{ source: 'local', scope: 'default', allow: ['workspace.read','workspace.write'] }]), 'process.run'],
  ]) {
    const task = run(version, { AGENTOS_TOOL_POLICY: config })
    denied(task.id, action)
    assert.ok(!existsSync(join(root, task.id)))
  }
})

test('V16 Manager 缺少模型授权时不启动模型进程', t => {
  const { run, trace, denied } = setup(t)
  const config = [{ source: 'local', scope: 'default', allow: ['workspace.read','workspace.write','process.run','model.invoke'],
    roles: { Manager: [] } }]
  const task = run(web, { AGENTOS_TOOL_POLICY: JSON.stringify(config) })
  denied(task.id, 'model.invoke')
  assert.ok(!existsSync(trace))
})

test('V16 已有工作区的产物目录被替换成链接时拒绝写入', t => {
  const { run, root, base, denied } = setup(t)
  const task = run(version, {}, id => {
    const ws = createWorkspace(root, id)
    rmSync(ws.outputsDir, { recursive: true })
    symlinkSync(base, ws.outputsDir)
  })
  denied(task.id, 'workspace.path')
  assert.ok(!existsSync(join(base, 'execution-1.json')))
})

test('V16 真实受限子进程不能读写其他目录、创建子进程或连接本地网络', { skip: process.platform !== 'darwin' }, t => {
  const { base, legacy, root } = setup(t)
  const path = join(base, 'isolated.txt')
  writeFileSync(path, 'untouched')
  const task = legacy(`
    const fs = require('node:fs'), net = require('node:net')
    const path = ${JSON.stringify(path)}
    if (process.env.AGENTOS_PRIVATE_TOKEN) process.exit(10)
    for (const call of [() => fs.readFileSync(path), () => fs.writeFileSync(path,'changed')]) {
      try { call(); process.exit(11) } catch(e) { if (!['EPERM','EACCES'].includes(e.code)) throw e }
    }
    const nested = require('node:child_process').spawnSync(process.execPath, ['-v'])
    if (!['EPERM','EACCES'].includes(nested.error?.code)) process.exit(12)
    net.connect(1, '127.0.0.1').on('connect', () => process.exit(13)).on('error', e => {
      if (!['EPERM','EACCES'].includes(e.code)) process.exit(14)
      fs.writeFileSync('proof.txt', 'blocked')
    })
  `)
  assert.equal(task.state, 'completed')
  assert.equal(readFileSync(path, 'utf8'), 'untouched')
  const repo = JSON.parse(task.resultJson!).repository
  assert.equal(readFileSync(join(root, task.id, repo, 'proof.txt'), 'utf8'), 'blocked')
})

test('V16 旧工具尝试越界写入并失败时有运行级拒绝事件', { skip: process.platform !== 'darwin' }, t => {
  const { base, legacy, denied } = setup(t)
  const path = join(base, 'outside')
  const task = legacy(`require('node:fs').writeFileSync(${JSON.stringify(path)}, 'refused')`)
  denied(task.id, 'process.sandbox')
  assert.ok(!existsSync(path))
})

test('V16 结构化角色返回凭据时不写入运行记录或工作区', t => {
  const { run, root, denied } = setup(t)
  const task = run(web, { FAKE_CODEX_MODE: 'sensitive-output' })
  denied(task.id, 'credential.exposure')
  const folder = join(root, task.id)
  for (const file of readdirSync(folder, { recursive: true, encoding: 'utf8' })) {
    if (/\.(json|jsonl)$/.test(file)) assert.ok(!readFileSync(join(folder, file), 'utf8').includes(secret))
  }
})
