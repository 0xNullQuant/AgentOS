import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, rmSync, existsSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createTask, toolPolicy } from '@agentos/engine'
import { appendEvent, listTasks, openDatabase } from '@agentos/db'
import { PermissionDenied, toolActions } from '@agentos/shared'
import { createWorkspace, resolveInside, dockerEnv } from '@agentos/workspaces'
import { runPipeline, artifactFile } from '@agentos/roles'
import { cliEnv } from '../src/runner.ts'
import { createTestInvoker } from './p3-invoker.ts'
import { webTask } from './p3-fixtures.ts'

const project = { source: 'local', scope: 'project-a' }
const broad = { ...project, allow: toolActions }
test('V16 项目和角色只可收窄内置权限，外部写入和联网不可自行授权', () => {
  const check = toolPolicy(project, 'web.pipeline', JSON.stringify([broad]))
  check('model.invoke', 'Manager')
  check('repository.commit', 'Developer')
  check('browser.offline', 'Tester')
  assert.throws(() => check('repository.commit', 'Reviewer'), PermissionDenied)
  assert.throws(() => check('browser.offline', 'Developer'), PermissionDenied)
  assert.throws(() => check('process.run', 'Manager'), PermissionDenied)
  assert.throws(() => check('external.write', 'Developer'), PermissionDenied)
  assert.throws(() => check('network.request', 'Researcher'), PermissionDenied)
  assert.throws(() => check('process.fork'), PermissionDenied)
  assert.throws(() => toolPolicy(project, 'web.pipeline', JSON.stringify([broad,broad])), PermissionDenied)
  const limited = toolPolicy(project, 'web.pipeline', JSON.stringify([{ ...broad, allow: [], roles: { Manager: ['model.invoke'] } }]))
  assert.throws(() => limited('model.invoke', 'Manager'), PermissionDenied)
  const other = toolPolicy({ ...project, scope: 'other' }, 'web.pipeline', JSON.stringify([broad]))
  assert.throws(() => other('model.invoke', 'Manager'), PermissionDenied)
})

test('V16 角色交接时分别检查本地提交和浏览器授权', async t => {
  const root = mkdtempSync(join(tmpdir(), 'v16-roles-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const role of ['Developer', 'Tester'] as const) {
    const workspace = createWorkspace(root, role)
    const rule = { ...broad, roles: { [role]: ['model.invoke'] } }
    const authorize = toolPolicy(project, 'web.pipeline', JSON.stringify([rule]))
    const { invoke } = createTestInvoker()
    await assert.rejects(runPipeline({ workspace, task: webTask, invoke, authorize }), err =>
      err instanceof PermissionDenied && err.actor === role &&
      err.action === (role === 'Developer' ? 'repository.commit' : 'browser.offline'))
    assert.equal(existsSync(artifactFile(workspace, role)), false)
  }
})

test('V16 拒绝伪造无运行标识的权限事件，敏感输入不入队', t => {
  const db = openDatabase(':memory:')
  t.after(() => db.close())
  assert.throws(() => createTask(db, { title: 'secret', payload: {
    version: 1, type: 'markdown.headings', input: { text: 'Bearer syntheticCredential123' },
  } }), PermissionDenied)
  assert.equal(listTasks(db).length, 0)
  const { task } = createTask(db, { title: 'test', payload: { version: 1, type: 'node.version', input: {} } })
  assert.throws(() => appendEvent(db, { taskId: task.id, kind: 'permission.denied' }), /requires runId/)
})

test('V16 宿主凭据、策略与进程注入配置不传给工具', t => {
  const keys = ['EXAMPLE_AUTHORIZATION','SAMPLE_API_KEY','CUSTOM_PASS','AGENTOS_TOOL_POLICY','NODE_OPTIONS']
  for (const key of keys) {
    const old = process.env[key]
    process.env[key] = 'synthetic-credential'
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old })
  }
  for (const env of [cliEnv(), dockerEnv()]) {
    for (const key of keys) assert.equal(key in env, false)
  }
})

test('V16 拒绝悬空链接和跨工作区的引用', t => {
  const root = mkdtempSync(join(tmpdir(), 'v16-path-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const ws = createWorkspace(root, 'one')
  symlinkSync(join(root, 'missing'), join(ws.outputsDir, 'ref'))
  assert.throws(() => resolveInside(ws.outputsDir, 'ref'), /symbolic link/)
  assert.throws(() => resolveInside(ws.outputsDir, '../other'), /unsafe/)
  assert.throws(() => createWorkspace(root, 'one'), /symbolic link/)
})
