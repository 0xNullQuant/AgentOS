import type { DatabaseSync } from 'node:sqlite'

type Migration = { version: number; name: string; sql: string; rebuild?: boolean }

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: 'initial_core',
    sql: `
CREATE TABLE IF NOT EXISTS competitions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  platform TEXT NOT NULL,
  slug TEXT NOT NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL,
  published_at TEXT,
  deadline TEXT,
  fee_status TEXT NOT NULL CHECK (fee_status IN ('free', 'paid', 'unknown')),
  fee_usd REAL,
  rule_version TEXT,
  rule_sha256 TEXT,
  data_fetched_at TEXT NOT NULL,
  board_stale INTEGER NOT NULL DEFAULT 0 CHECK (board_stale IN (0, 1)),
  eligibility_verdict TEXT NOT NULL,
  requirements_digest TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (platform, slug)
);

CREATE TABLE IF NOT EXISTS rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  platform TEXT NOT NULL,
  version TEXT NOT NULL,
  skill_sha256 TEXT NOT NULL,
  integrity_ok INTEGER NOT NULL CHECK (integrity_ok IN (0, 1)),
  needs_review INTEGER NOT NULL CHECK (needs_review IN (0, 1)),
  approved_version TEXT,
  approved_skill_sha256 TEXT,
  approved_at TEXT,
  fetched_at TEXT NOT NULL,
  UNIQUE (platform, version, skill_sha256)
);

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  platform TEXT NOT NULL,
  competition_slug TEXT NOT NULL,
  title TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('queued', 'running', 'paused', 'completed', 'failed', 'cancelled')),
  priority INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL CHECK (max_attempts >= 1),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  lease_owner TEXT,
  lease_until TEXT,
  payload_json TEXT,
  result_json TEXT,
  result_sha256 TEXT,
  failure_code TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT,
  UNIQUE (platform, competition_slug)
);

CREATE INDEX IF NOT EXISTS idx_tasks_claim
  ON tasks (state, priority DESC, created_at ASC);

CREATE TABLE IF NOT EXISTS task_transitions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  from_state TEXT,
  to_state TEXT NOT NULL,
  reason TEXT,
  actor TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_task_transitions_task
  ON task_transitions (task_id, id);

CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  attempt INTEGER NOT NULL CHECK (attempt >= 1),
  worker_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('running', 'completed', 'failed', 'cancelled', 'timeout', 'paused')),
  session_id TEXT,
  skill_hash TEXT,
  exit_code INTEGER,
  error_code TEXT,
  error_message TEXT,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  UNIQUE (task_id, attempt)
);

CREATE INDEX IF NOT EXISTS idx_runs_task ON runs (task_id, attempt);

CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  run_id TEXT REFERENCES runs(id) ON DELETE SET NULL,
  seq INTEGER NOT NULL CHECK (seq >= 1),
  kind TEXT NOT NULL,
  payload_json TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (task_id, seq)
);

CREATE INDEX IF NOT EXISTS idx_events_task ON events (task_id, seq);

CREATE TABLE IF NOT EXISTS artifacts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  run_id TEXT REFERENCES runs(id) ON DELETE SET NULL,
  kind TEXT NOT NULL,
  path TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  commit_sha TEXT,
  size_bytes INTEGER,
  created_at TEXT NOT NULL,
  UNIQUE (task_id, path, sha256)
);

CREATE TABLE IF NOT EXISTS worker_heartbeats (
  worker_id TEXT PRIMARY KEY,
  pid INTEGER NOT NULL,
  state TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  started_at TEXT NOT NULL,
  meta_json TEXT
);

CREATE TRIGGER IF NOT EXISTS tasks_terminal_immutable
BEFORE UPDATE ON tasks
WHEN OLD.state IN ('completed', 'failed', 'cancelled')
BEGIN
  SELECT RAISE(ABORT, 'terminal task is immutable');
END;

CREATE TRIGGER IF NOT EXISTS events_no_update
BEFORE UPDATE ON events
BEGIN
  SELECT RAISE(ABORT, 'events are append-only');
END;

CREATE TRIGGER IF NOT EXISTS task_transitions_no_update
BEFORE UPDATE ON task_transitions
BEGIN
  SELECT RAISE(ABORT, 'task transitions are append-only');
END;
`,
  },
  {
    version: 2,
    name: 'worker_instance_id',
    sql: `
ALTER TABLE worker_heartbeats ADD COLUMN instance_id TEXT NOT NULL DEFAULT '';
`,
  },
  {
    version: 3,
    name: 'generic_tasks',
    rebuild: true,
    sql: `
CREATE TABLE tasks_v3 (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL CHECK (length(trim(source)) > 0),
  scope TEXT NOT NULL CHECK (length(trim(scope)) > 0),
  task_key TEXT CHECK (task_key IS NULL OR length(trim(task_key)) > 0),
  title TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('queued', 'running', 'paused', 'completed', 'failed', 'cancelled')),
  priority INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL CHECK (max_attempts >= 1),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  lease_owner TEXT,
  lease_until TEXT,
  payload_json TEXT,
  result_json TEXT,
  result_sha256 TEXT,
  failure_code TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT,
  CHECK (source <> 'competition' OR task_key IS NOT NULL),
  UNIQUE (source, scope, task_key)
);

INSERT INTO tasks_v3 (id, source, scope, task_key,
  title, state, priority, max_attempts, attempt_count, lease_owner, lease_until,
  payload_json, result_json, result_sha256, failure_code, last_error, created_at, updated_at, started_at, finished_at)
SELECT id, 'competition', platform, competition_slug,
  title, state, priority, max_attempts, attempt_count, lease_owner, lease_until,
  payload_json, result_json, result_sha256, failure_code, last_error, created_at, updated_at, started_at, finished_at
FROM tasks;
DROP TABLE tasks;
ALTER TABLE tasks_v3 RENAME TO tasks;
CREATE INDEX idx_tasks_claim ON tasks (state, priority DESC, created_at ASC);
CREATE INDEX idx_tasks_running ON tasks (source, scope) WHERE state = 'running';
CREATE TRIGGER tasks_terminal_immutable
BEFORE UPDATE ON tasks
WHEN OLD.state IN ('completed', 'failed', 'cancelled')
BEGIN
  SELECT RAISE(ABORT, 'terminal task is immutable');
END;
`,
  },
  {
    version: 4,
    name: 'project_sessions',
    sql: `
CREATE TABLE projects (
  id TEXT PRIMARY KEY NOT NULL,
  title TEXT NOT NULL,
  root TEXT NOT NULL,
  root_identity TEXT NOT NULL,
  scope_version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE sessions (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(project_id, id)
);
CREATE INDEX sessions_project ON sessions(project_id);
CREATE TABLE messages (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  client_message_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('user','assistant')),
  body TEXT NOT NULL,
  scope_version INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(session_id, client_message_id),
  FOREIGN KEY(project_id, session_id) REFERENCES sessions(project_id, id)
);
CREATE INDEX messages_session ON messages(session_id, seq);
`,
  },
]

export function migrate(db: DatabaseSync, now: () => string = () => new Date().toISOString()): number {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    applied_at TEXT NOT NULL
  )`)
  const applied = new Set(
    (db.prepare('SELECT version FROM schema_migrations').all() as { version: number }[]).map((r) =>
      Number(r.version),
    ),
  )
  let count = 0
  for (const migration of MIGRATIONS) {
    if (applied.has(migration.version)) continue
    // Rebuilding a parent with cascading children requires disabling FK actions
    // on this connection only, outside the transaction. Validate before commit.
    const restore = migration.rebuild && db.prepare('PRAGMA foreign_keys').get()?.foreign_keys === 1
    if (restore) db.exec('PRAGMA foreign_keys = OFF')
    try {
      db.exec('BEGIN IMMEDIATE')
      // A second process may have finished the upgrade while we waited.
      if (db.prepare('SELECT 1 FROM schema_migrations WHERE version=?').get(migration.version)) {
        db.exec('COMMIT')
        continue
      }
      db.exec(migration.sql)
      if (migration.rebuild && db.prepare('PRAGMA foreign_key_check').get()) {
        throw new Error('task migration failed foreign key check')
      }
      db.prepare('INSERT INTO schema_migrations(version, name, applied_at) VALUES (?, ?, ?)').run(
        migration.version,
        migration.name,
        now(),
      )
      db.exec('COMMIT')
      count += 1
    } catch (err) {
      if (db.isTransaction) db.exec('ROLLBACK')
      throw err
    } finally {
      if (restore) db.exec('PRAGMA foreign_keys = ON')
    }
  }
  return count
}
