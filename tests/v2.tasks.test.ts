import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  MIGRATIONS, getTask, getTaskByCompetition, listEvents, listTransitions, listRuns,
  listArtifacts, migrate, openDatabase,
} from '@agentos/db'
import { createTask as enqueue, TaskScheduler, type CreateTaskInput } from '@agentos/engine'

function createTask(db: ReturnType<typeof openDatabase>, fields: Omit<CreateTaskInput, 'payload'>) {
  return enqueue(db, { ...fields, payload: { version: 1, type: 'node.version', input: {} } })
}

function oldDatabase() {
  const db = openDatabase(':memory:', { migrate: false })
  db.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT, applied_at TEXT)')
  for (const m of MIGRATIONS.slice(0, 2)) {
    db.exec(m.sql)
    db.prepare('INSERT INTO schema_migrations VALUES (?, ?, CURRENT_TIMESTAMP)').run(m.version, m.name)
  }
  db.exec(`
    INSERT INTO tasks(id, platform, competition_slug, title, state, max_attempts, attempt_count,
                      payload_json, result_json, created_at, updated_at)
    VALUES ('old','local','abc','old title','completed',2,1,'{}','{"ok":true}','a','b');
    INSERT INTO task_transitions(task_id, to_state, actor, created_at) VALUES ('old','completed','worker','a');
    INSERT INTO runs(id, task_id, role, attempt, status, started_at) VALUES ('r','old','worker',1,'completed','a');
    INSERT INTO events(task_id, run_id, seq, kind, created_at) VALUES ('old','r',1,'executor.result','a');
    INSERT INTO artifacts(task_id, run_id, kind, path, sha256, created_at)
      VALUES ('old','r','summary','outputs/summary','digest','a');
  `)
  return db
}

test('V07 upgrades v2 schema without losing terminal tasks, child records or idempotency', (t) => {
  const db = oldDatabase()
  t.after(() => db.close())
  assert.equal(migrate(db), 1)
  assert.equal(migrate(db), 0)
  assert.equal(db.prepare('PRAGMA foreign_keys').get()?.foreign_keys, 1)
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
  const task = getTaskByCompetition(db, 'local', 'abc')!
  assert.equal(task.id, 'old')
  assert.equal(task.source, 'competition')
  assert.equal(task.resultJson, '{"ok":true}')
  assert.equal(listRuns(db, 'old')[0].id, 'r')
  assert.equal(listEvents(db, 'old')[0].runId, 'r')
  assert.equal(listArtifacts(db, 'old')[0].runId, 'r')
  assert.equal(listTransitions(db, 'old').length, 1)
  assert.throws(() => db.exec("UPDATE tasks SET title='changed'"), /immutable/)
  const dup = createTask(db, { platform: 'local', competitionSlug: 'abc', title: 'retry' })
  assert.equal(dup.created, false)
  assert.equal(dup.task.id, 'old')
  assert.equal(createTask(db, { scope: 'local', taskKey: 'abc', title: 'ordinary' }).created, true)
})

test('V07 migration failure rolls back the rebuild and restores foreign key checks', (t) => {
  const db = oldDatabase()
  t.after(() => db.close())
  assert.throws(() => migrate(db, () => { throw new Error('injected') }), /injected/)
  assert.equal(db.prepare('PRAGMA foreign_keys').get()?.foreign_keys, 1)
  assert.equal(db.prepare('SELECT competition_slug FROM tasks').get()?.competition_slug, 'abc')
  assert.equal(listEvents(db, 'old').length, 1)
  assert.equal(migrate(db), 1)
})

test('V07 local identity is optional, scoped, non-ambiguous and independent of title', (t) => {
  const db = openDatabase(':memory:')
  t.after(() => db.close())
  const first = createTask(db, { title: 'same' }).task
  assert.equal(first.source, 'local')
  assert.equal(first.scope, 'default')
  assert.equal(first.taskKey, null)
  assert.equal('competitionSlug' in first, false)
  assert.notEqual(createTask(db, { title: 'same' }).task.id, first.id)
  const keyed = { title: 'same', scope: 'project-a', taskKey: 'request-1' }
  const task = createTask(db, keyed).task
  assert.equal(createTask(db, { ...keyed, title: 'duplicate' }).task.title, 'same')
  assert.equal(listEvents(db, task.id).length, 1)
  assert.equal(createTask(db, { ...keyed, scope: 'project-b' }).created, true)
  for (const bad of [{ title: ' ' }, { platform: 'a' }, { competitionSlug: 'b' },
    { source: 'competition' }, { scope: ' ' }, { taskKey: '' },
    { platform: 'a', competitionSlug: 'b', scope: 'x' }]) {
    assert.throws(() => createTask(db, { title: 'bad', ...bad }))
  }
})

test('V08 source allowlist and per-scope limits isolate queues', (t) => {
  const db = openDatabase(':memory:')
  t.after(() => db.close())
  const scheduler = new TaskScheduler(db, { workerId: 'w', allowedSources: ['local', 'competition'] })
  createTask(db, { title: 'unknown', source: 'disabled', priority: 10 })
  for (const [priority, scope] of [[5, 'a'], [4, 'a'], [3, 'b']] as const) {
    createTask(db, { title: String(priority), scope, priority })
  }
  createTask(db, { title: 'app', platform: 'a', competitionSlug: 'k' })
  assert.equal(scheduler.claim()?.task.title, '5')
  assert.equal(scheduler.claim()?.task.title, '3')
  assert.equal(scheduler.claim()?.task.title, 'app')
  assert.equal(scheduler.claim(), null)
})

test('V08 disabled application stays queued, local Worker succeeds without competition tables', (t) => {
  const base = mkdtempSync(join(tmpdir(), 'v2-queue-'))
  const path = join(base, 'db')
  const db = openDatabase(path)
  t.after(() => { db.close(); rmSync(base, { recursive: true, force: true }) })
  const old = createTask(db, { title: 'hold', platform: 'local', competitionSlug: 'hold', priority: 100 }).task
  db.exec('DROP TABLE competitions; DROP TABLE rules')
  const local = createTask(db, { title: 'local' }).task
  execFileSync(process.execPath, ['apps/worker/src/worker.ts', '--once'], {
    env: { ...process.env, AGENTOS_MAKEFUN_ENABLED: '0', AGENTOS_DB_PATH: path, AGENTOS_WORKSPACES_DIR: base },
    timeout: 20000,
  })
  assert.equal(getTask(db, old.id)?.state, 'queued')
  assert.equal(listRuns(db, old.id).length, 0)
  assert.equal(getTask(db, local.id)?.state, 'completed')
  assert.equal(listArtifacts(db, local.id).length, 1)
})

test('V09 offline demo verifies the published summary and content', () => {
  const summary = JSON.parse(execFileSync(process.execPath, ['scripts/demo-task.mjs'], { encoding: 'utf8', timeout: 30000 }))
  assert.equal(summary.source, 'local')
  assert.equal(summary.result.headings, 3)
  assert.match(summary.sha256, /^[a-f0-9]{64}$/)
})
