import { randomUUID } from 'node:crypto'
import { closeSync, constants, fstatSync, openSync, readSync, realpathSync, statSync } from 'node:fs'
import { isAbsolute, join, parse } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { assertNoCredentials } from '@agentos/shared'
import { withTransaction } from './database.ts'

export type SessionScope = { projectId: string; sessionId: string }
type Message = { clientMessageId: string; role: 'user' | 'assistant'; body: string }

function identity(root: string) {
  const stat = statSync(root, { bigint: true })
  if (!stat.isDirectory()) throw new Error('invalid_directory')
  return stat.dev + ':' + stat.ino
}

// Trusted local enrollment only. A planner may never supply a directory grant.
export function createProject(db: DatabaseSync, title: string, directory: string) {
  if (!title.trim() || title.length > 200 || !isAbsolute(directory)) throw new Error('invalid_project')
  const root = realpathSync(directory)
  if (root === parse(root).root) throw new Error('invalid_directory')
  assertNoCredentials([title, root])
  const id = randomUUID()
  db.prepare('INSERT INTO projects(id,title,root,root_identity) VALUES (?,?,?,?)')
    .run(id, title.trim(), root, identity(root))
  return id
}

export function createSession(db: DatabaseSync, projectId: string): SessionScope {
  const sessionId = randomUUID()
  db.prepare('INSERT INTO sessions(id,project_id) VALUES (?,?)').run(sessionId, projectId)
  return { projectId, sessionId }
}

function session(db: DatabaseSync, scope: SessionScope) {
  const row = db.prepare(`SELECT p.root,p.root_identity,p.scope_version FROM projects p
    JOIN sessions s ON s.project_id=p.id WHERE p.id=? AND s.id=?`).get(scope.projectId, scope.sessionId)
  if (!row) throw new Error('unknown_session')
  return row as { root: string; root_identity: string; scope_version: number }
}

export function appendMessage(db: DatabaseSync, scope: SessionScope, msg: Message) {
  if (!/^[a-zA-Z0-9._:-]{1,128}$/.test(msg.clientMessageId) || !msg.body.trim() || msg.body.length > 64000)
    throw new Error('invalid_message')
  assertNoCredentials(msg)
  return withTransaction(db, () => {
    const project = session(db, scope)
    const args = [scope.projectId, scope.sessionId, msg.clientMessageId] as const
    const old = db.prepare('SELECT seq,role,body FROM messages WHERE project_id=? AND session_id=? AND client_message_id=?').get(...args)
    if (old) {
      if (old.role !== msg.role || old.body !== msg.body) throw new Error('message_conflict')
      return Number(old.seq)
    }
    return Number(db.prepare(`INSERT INTO messages(project_id,session_id,client_message_id,role,body,scope_version)
      VALUES(?,?,?,?,?,?)`).run(...args, msg.role, msg.body, project.scope_version).lastInsertRowid)
  })
}

export function listMessages(db: DatabaseSync, scope: SessionScope, after = 0) {
  session(db, scope)
  if (!Number.isSafeInteger(after) || after < 0) throw new Error('invalid_cursor')
  return db.prepare(`SELECT seq,client_message_id AS clientMessageId,role,body,scope_version AS scopeVersion
    FROM messages WHERE project_id=? AND session_id=? AND seq>? ORDER BY seq LIMIT 100`)
    .all(scope.projectId, scope.sessionId, after)
}

// M1 accepts only flat, single-link text files inside a trusted project directory.
export function readProjectText(db: DatabaseSync, scope: SessionScope, name: string) {
  const p = session(db, scope)
  if (!/^[^./\\\x00-\x1f][^/\\\x00-\x1f]*\.(md|txt)$/i.test(name)) throw new Error('invalid_attachment')
  try {
    if (identity(p.root) !== p.root_identity || realpathSync(p.root) !== p.root) throw new Error()
    const fd = openSync(join(p.root, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const stat = fstatSync(fd)
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > 256000 || identity(p.root) !== p.root_identity) throw new Error()
      const buf = Buffer.alloc(stat.size)
      let offset = 0
      while (offset < buf.length) {
        const n = readSync(fd, buf, offset, buf.length - offset, offset)
        if (!n) throw new Error()
        offset += n
      }
      const text = new TextDecoder('utf-8', { fatal: true }).decode(buf)
      assertNoCredentials(text)
      return text
    } finally { closeSync(fd) }
  } catch { throw new Error('attachment_unavailable') }
}
