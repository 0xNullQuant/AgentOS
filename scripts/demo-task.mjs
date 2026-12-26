import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { getTask, listArtifacts, listEvents, openDatabase } from '@agentos/db'
import { createTask } from '@agentos/engine'

// Always run in a disposable queue. No user-supplied input becomes code.
const root = mkdtempSync(join(tmpdir(), 'agentos-local-'))
const dbPath = join(root, 'tasks.db')
const db = openDatabase(dbPath)
try {
  const { task } = createTask(db, {
    title: '统计文档标题',
    payload: {
      version: 1,
      type: 'markdown.headings',
      input: { text: '# AgentOS\n正文\n## 开发进度\n## 验收结果\n' },
    },
  })
  execFileSync(process.execPath, [resolve(import.meta.dirname, '../apps/worker/src/worker.ts'), '--once'], {
    env: { ...process.env, AGENTOS_DB_PATH: dbPath, AGENTOS_WORKSPACES_DIR: root, AGENTOS_MAKEFUN_ENABLED: '0' },
    timeout: 20000,
  })
  const current = getTask(db, task.id)
  const [artifact] = listArtifacts(db, task.id)
  const events = listEvents(db, task.id).map(e => e.kind)
  if (current.state !== 'completed' || !artifact || !events.includes('executor.result')) {
    throw new Error('local task did not publish a result')
  }
  const content = readFileSync(join(root, task.id, artifact.path))
  if (createHash('sha256').update(content).digest('hex') !== artifact.sha256) throw new Error('artifact mismatch')
  const { version, type, output: result } = JSON.parse(content.toString())
  if (version !== 1 || type !== 'markdown.headings') throw new Error('unexpected output contract')
  if (result.headings !== 3) throw new Error('incorrect heading count')
  console.log(JSON.stringify({
    version, type, title: task.title, source: current.source, state: current.state, result,
    events, sha256: artifact.sha256,
  }, null, 2))
} finally {
  db.close()
  rmSync(root, { recursive: true, force: true })
}
