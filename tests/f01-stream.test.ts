import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { createTask, getTask, openDatabase } from '@agentos/db'
import { run, StderrDiagnostics } from '../src/runner.ts'
import { webTask } from './p3-fixtures.ts'

function temp(t: import('node:test').TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'f01-stream-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

for (const [diagnostic, status] of [
  ['quota remaining: 80%', 'completed'],
  ['elapsed: 429 ms', 'completed'],
  ['warning: optional feature not supported', 'completed'],
  ['rate limit remaining: 100', 'completed'],
  ['HTTP 429 Too Many Requests', 'paused'],
  ['{"error":{"code":"insufficient_quota"}}', 'paused'],
  ['{"error":{"status":429}}', 'paused'],
  ['quota exceeded', 'paused'],
  ['model_paused', 'paused'],
] as const) {
  test('F01 successful stdout with stderr: ' + diagnostic, async (t) => {
    const root = temp(t)
    const result = await run({root, cwd:root, role:'test', fixture:true, prompt:'diagnostic ' + diagnostic})
    assert.equal(result.code, 0)
    assert.ok(result.session && result.output)
    assert.equal(result.status, status)
    assert.equal(result.reason, status === 'paused' ? 'limit' : null)
  })
}

for (const mode of ['long-limit', 'usage-limit-stderr', 'network']) {
  test('F01 Worker subprocess count and arguments: ' + mode, (t) => {
    const root = temp(t)
    const path = join(root, 'queue.db')
    const trace = join(root, 'arguments.jsonl')
    const db = openDatabase(path)
    t.after(() => db.close())
    const {task} = createTask(db, {
      title:'F01', platform:'test', competitionSlug:mode,
      payload:{type:'p3',task:webTask,models:{Manager:'flash'},fallbackModels:{Manager:'pro'},
        efforts:{Manager:'high'},maxAttemptsPerRole:2},
    })
    const result = spawnSync(process.execPath, ['apps/worker/src/worker.ts','--once'], {
      timeout:25000, encoding:'utf8',
      env:{...process.env, AGENTOS_DB_PATH:path, AGENTOS_WORKSPACES_DIR:join(root,'ws'),
        AGENTOS_CODEX_BIN:resolve('tests/fixtures/codex-fake.mjs'), FAKE_ARGV_LOG:trace, FAKE_CODEX_MODE:mode},
    })
    assert.equal(result.status, 0, result.stderr)
    const calls:string[][] = readFileSync(trace,'utf8').trim().split('\n').map(line => JSON.parse(line))
    const models = mode === 'network' ? ['flash','pro'] : ['flash']
    assert.equal(calls.length, models.length)
    const final = getTask(db,task.id)!
    assert.equal(final.state, mode === 'network' ? 'failed' : 'paused')
    if (mode !== 'network') assert.equal(final.failureCode, 'quota')
    calls.forEach((args, i) => {
      const schema = args[args.indexOf('--output-schema')+1]
      assert.deepEqual(args, ['--no-daemon','exec','--json','--sandbox','read-only','--model',models[i],
        '-c','model_reasoning_effort=high','--disable','shell_tool','--disable','unified_exec',
        '-c','web_search="disabled"','--output-schema',schema,'-'])
      assert.match(schema,/\/schema\.json$/)
    })
    const logs = readdirSync(root,{recursive:true,encoding:'utf8'}).filter(file => /(?:state\.json|events\.jsonl)$/.test(file))
    assert.ok(logs.length)
    for (const file of logs) assert.doesNotMatch(readFileSync(join(root,file),'utf8'), /private-diagnostic-marker/)
  })
}

test('F01 bounded stderr retains a split error across windows, chunks and EOF', () => {
  for (const offset of [0, 8184, 8192, 65532]) {
    const log = new StderrDiagnostics()
    log.accept(' '.repeat(offset) + 'usage_lim')
    log.accept('it_reached\n')
    log.accept('x'.repeat(32000) + '\nmodel_not_found\nconnection failed')
    log.flush()
    assert.equal(log.failure, 'limit')
    assert.equal(log.explicit, 'limit')
  }
})

test('F01 short rate-limit message in a structured failure still pauses', async (t) => {
  const root = temp(t)
  const state = await run({root, cwd:root, role:'test', fixture:true, prompt:'short-rate'})
  assert.equal(state.status, 'paused')
  assert.equal(state.reason, 'limit')
})
