import { hostname } from 'node:os'
import { PACKAGE_VERSION, SERVICE_NAME, nowIso } from '@agentos/shared'

const workerId = process.env.AGENTOS_WORKER_ID || `${hostname()}-${process.pid}`
const pollMs = Number.parseInt(process.env.AGENTOS_WORKER_POLL_MS || '5000', 10)

console.log(
  JSON.stringify({
    service: SERVICE_NAME,
    component: 'worker',
    event: 'ready',
    workerId,
    version: PACKAGE_VERSION,
    time: nowIso(),
  }),
)

const timer = setInterval(() => {
  console.log(
    JSON.stringify({
      service: SERVICE_NAME,
      component: 'worker',
      event: 'heartbeat',
      workerId,
      time: nowIso(),
    }),
  )
}, Number.isInteger(pollMs) && pollMs >= 100 ? pollMs : 5000)

const stop = () => {
  clearInterval(timer)
  process.exit(0)
}
process.once('SIGTERM', stop)
process.once('SIGINT', stop)
