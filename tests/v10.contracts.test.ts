import assert from 'node:assert/strict'
import { test } from 'node:test'
import { listTasks, openDatabase } from '@agentos/db'
import {
  ContractError, createTask, executors, validateOutput, validatePayload, type TaskPayload,
} from '@agentos/engine'
import { createTaskForCompetition } from '@agentos/makefun'
import { cliOutput, planExecution } from '../apps/worker/src/execution.ts'
import { webTask } from './p3-fixtures.ts'

test('V10 对外入口在写库前拒绝未知类型、未授权命令、坏版本和无效输入', async t => {
  const db = openDatabase(':memory:')
  t.after(() => db.close())
  assert.deepEqual(Object.keys(executors).sort(), ['markdown.headings', 'node.version', 'web.pipeline'])
  const valid = { version: 1, type: 'node.version', input: {} }
  for (const payload of [
    null, [], {}, { command: process.execPath, args: ['-v'] }, { ...valid, version: '1' },
    { ...valid, version: 2 }, { ...valid, type: 'toString' }, { ...valid, type: '__proto__' },
    { ...valid, type: 'legacy.cli' }, { ...valid, command: 'node' }, { ...valid, input: { env: {} } },
    { ...valid, input: { timeoutMs: 0 } }, { ...valid, input: { timeoutMs: 1.5 } },
    { ...valid, input: { timeoutMs: 3_600_001 } }, { ...valid, type: 'markdown.headings', input: { text: 7 } },
    { ...valid, type: 'markdown.headings', input: { text: 'x'.repeat(256001) } },
  ]) {
    assert.throws(() => createTask(db, { title: 'reject', payload: payload as TaskPayload }), ContractError)
  }
  await assert.rejects(createTaskForCompetition(db, 'any', { payload: { command: 'raw' } }), ContractError)
  await assert.rejects(createTaskForCompetition(db, 'any'), ContractError)
  assert.deepEqual(listTasks(db), [])
})

test('V10 网页任务复用需求约束，拒绝不支持类型、非法角色和无效控制参数', () => {
  function validate(fields: object) {
    return validatePayload({ version: 1, type: 'web.pipeline', input: { task: webTask, ...fields } })
  }
  assert.equal(validate({ maxAttemptsPerRole: 5, models: { Developer: 'deepseek-flash' } }).type, 'web.pipeline')
  for (const fields of [
    { task: { ...webTask, kind: 'algorithm' } }, { task: { ...webTask, requirements: [] } },
    { task: { ...webTask, requirements: [webTask.requirements[0], webTask.requirements[0]] } },
    { models: { Manager: '--flag' } }, { models: { Manager: 'constructor' } }, { efforts: { BadRole: 'high' } },
    { efforts: { Manager: 'custom' } }, { maxRounds: 0 }, { maxAttemptsPerRole: 6 },
    { deadline: 'invalid' }, { minRemainingMs: -1 }, { timeoutMs: '5000' }, { command: 'anything' },
  ]) assert.throws(() => validate(fields), /execution_input_invalid/)
})

test('V10 校验输出结构，拒绝畸形 JSON、伪造字段和非法指标', () => {
  assert.deepEqual(cliOutput('markdown.headings', '{"headings":0}'), { headings: 0 })
  for (const value of ['bad', 'null', '{"headings":-1}', '{"headings":2,"ok":true}']) {
    assert.throws(() => cliOutput('markdown.headings', value), /execution_output_invalid/)
  }
  assert.throws(() => validateOutput('node.version', { node: 'not a version' }), /execution_output_invalid/)
  assert.throws(() => validateOutput('web.pipeline', { verdict: 'pass' }), /execution_output_invalid/)
})

test('V10 拒绝损坏的队列数据，旧网页需求哈希顺序不变', t => {
  const db = openDatabase(':memory:')
  t.after(() => db.close())
  const { task } = createTask(db, { title: 'test', payload: { version: 1, type: 'node.version', input: {} } })
  assert.throws(() => planExecution({ ...task, payloadJson: '{' }), /execution_spec_invalid/)
  const plan = planExecution({ ...task, payloadJson: JSON.stringify({ type: 'p3', task: webTask }) })
  assert.equal(plan.type, 'web.pipeline')
  assert.equal(JSON.stringify(plan.input.task), JSON.stringify(webTask))
})
