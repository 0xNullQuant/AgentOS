import { hostname } from 'node:os'
import { resolve } from 'node:path'
import { openDatabase, upsertWorkerHeartbeat } from '@agentos/db'
import { TaskScheduler } from '@agentos/engine'
import { PACKAGE_VERSION, SERVICE_NAME, nowIso } from '@agentos/shared'

const root = process.env.AGENTOS_ROOT || resolve(import.meta.dirname, '../../..')
const dbPath = process.env.AGENTOS_DB_PATH || resolve(root, 'data/agentos.db')
const workerId = process.env.AGENTOS_WORKER_ID || `${hostname()}-${process.pid}`
const pollMs = Number.parseInt(process.env.AGENTOS_WORKER_POLL_MS || '1000', 10)
const leaseMs = Number.parseInt(process.env.AGENTOS_WORKER_LEASE_MS || '30000', 10)
const maxActivePerPlatform = Number.parseInt(process.env.AGENTOS_MAX_ACTIVE_PER_PLATFORM || '1', 10)
const startedAt = nowIso()
const once = process.argv.includes('--once')

const db = openDatabase(dbPath)
const scheduler = new TaskScheduler(db, {
  workerId,
  leaseMs,
  maxActivePerPlatform,
})

function heartbeat(state: string, meta: Record<string, unknown> = {}) {
  upsertWorkerHeartbeat(db, {
    workerId,
    pid: process.pid,
    state,
    startedAt,
    meta: { version: PACKAGE_VERSION, ...meta },
  })
}

function tick() {
  try {
    const reclaimed = scheduler.reclaimExpired()
    heartbeat(reclaimed.length > 0 ? 'recovering' : 'idle', { reclaimed: reclaimed.length })
    if (reclaimed.length > 0) {
      console.log(
        JSON.stringify({
          service: SERVICE_NAME,
          component: 'worker',
          event: 'leases_reclaimed',
          workerId,
          actions: reclaimed,
          time: nowIso(),
        }),
      )
    }
  } catch (err) {
    heartbeat('error', { error: err instanceof Error ? err.message : String(err) })
    console.error(
      JSON.stringify({
        service: SERVICE_NAME,
        component: 'worker',
        event: 'tick_failed',
        workerId,
        error: err instanceof Error ? err.message : String(err),
        time: nowIso(),
      }),
    )
  }
}

heartbeat('starting')
tick()
console.log(
  JSON.stringify({
    service: SERVICE_NAME,
    component: 'worker',
    event: 'ready',
    workerId,
    version: PACKAGE_VERSION,
    dbPath,
    time: nowIso(),
  }),
)

if (once) {
  heartbeat('stopped')
  db.close()
  process.exit(0)
}

const timer = setInterval(tick, Number.isInteger(pollMs) && pollMs >= 100 ? pollMs : 1000)
const stop = () => {
  clearInterval(timer)
  try {
    heartbeat('stopped')
  } finally {
    db.close()
    process.exit(0)
  }
}
process.once('SIGTERM', stop)
process.once('SIGINT', stop)
