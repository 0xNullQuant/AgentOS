import Fastify, { type FastifyInstance } from 'fastify'
import { pathToFileURL } from 'node:url'
import { PACKAGE_VERSION, SERVICE_NAME, nowIso } from '@agentos/shared'

export function buildServer(): FastifyInstance {
  const app = Fastify({ logger: false })
  app.get('/health', async () => ({
    ok: true,
    service: SERVICE_NAME,
    component: 'api',
    version: PACKAGE_VERSION,
    time: nowIso(),
  }))
  return app
}

async function main() {
  const host = process.env.AGENTOS_API_HOST || '127.0.0.1'
  const port = Number.parseInt(process.env.AGENTOS_API_PORT || '8787', 10)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('invalid AGENTOS_API_PORT')
  const app = buildServer()
  await app.listen({ host, port })
  console.log(JSON.stringify({ service: SERVICE_NAME, component: 'api', event: 'ready', host, port }))
  const stop = async () => {
    try {
      await app.close()
    } finally {
      process.exit(0)
    }
  }
  process.once('SIGTERM', stop)
  process.once('SIGINT', stop)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err))
    process.exit(1)
  })
}
