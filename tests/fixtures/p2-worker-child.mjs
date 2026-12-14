import { openDatabase, createTask, reclaimExpiredLeases } from '@agentos/db'
import { TaskScheduler } from '@agentos/engine'

const mode = process.argv[2]
const dbPath = process.env.AGENTOS_TEST_DB
const workerId = process.env.AGENTOS_TEST_WORKER || `child-${process.pid}`
const startAt = Number(process.env.AGENTOS_TEST_START_AT || '0')
const leaseMs = Number(process.env.AGENTOS_TEST_LEASE_MS || '30000')

const db = openDatabase(dbPath)

async function waitStart() {
  const delay = startAt - Date.now()
  if (delay > 0) await new Promise((r) => setTimeout(r, delay))
}

if (mode === 'claim') {
  await waitStart()
  const scheduler = new TaskScheduler(db, { workerId, leaseMs })
  const claimed = scheduler.claim()
  console.log(JSON.stringify({ workerId, claimed }))
  db.close()
} else if (mode === 'create') {
  await waitStart()
  const slug = process.env.AGENTOS_TEST_SLUG
  const result = createTask(db, {
    platform: 'make.fun',
    competitionSlug: slug,
    title: `Title ${slug}`,
  })
  console.log(JSON.stringify({ workerId, taskId: result.task.id, created: result.created }))
  db.close()
} else if (mode === 'hold-claim') {
  const scheduler = new TaskScheduler(db, { workerId, leaseMs })
  const claimed = scheduler.claim()
  console.log(JSON.stringify({ workerId, claimed }))
  setInterval(() => {}, 60_000)
} else if (mode === 'reclaim-claim') {
  await waitStart()
  const scheduler = new TaskScheduler(db, { workerId, leaseMs })
  const reclaimed = reclaimExpiredLeases(db)
  const claimed = scheduler.claim()
  console.log(JSON.stringify({ workerId, reclaimed, claimed }))
  db.close()
} else {
  console.error('unknown mode')
  process.exit(2)
}
