import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))

function freePort() {
  return new Promise((resolvePort, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : null
      server.close(() => (port ? resolvePort(port) : reject(new Error('no free port'))))
    })
  })
}

async function waitFor(condition, timeoutMs, intervalMs = 200) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const value = await condition()
      if (value) return value
    } catch {}
    await new Promise((r) => setTimeout(r, intervalMs))
  }
  throw new Error('condition timed out')
}

const port = await freePort()
const child = spawn(process.execPath, [resolve(root, 'scripts/dev.mjs')], {
  cwd: root,
  env: { ...process.env, AGENTOS_API_PORT: String(port), AGENTOS_DB_PATH: ':memory:' },
  stdio: ['ignore', 'pipe', 'pipe'],
})
let stdout = ''
let stderr = ''
child.stdout.setEncoding('utf8').on('data', (chunk) => (stdout += chunk))
child.stderr.setEncoding('utf8').on('data', (chunk) => (stderr += chunk))

let exitResult = null
child.once('exit', (code, signal) => {
  exitResult = { code, signal }
})

try {
  const health = await waitFor(async () => {
    const res = await fetch(`http://127.0.0.1:${port}/health`)
    if (!res.ok) return null
    return await res.json()
  }, 15000)
  if (!health?.ok || health?.service !== 'agentos') throw new Error('unexpected health response')
  await waitFor(() => stdout.includes('"component":"worker"') && stdout.includes('"event":"ready"'), 5000)
  if (!child.kill('SIGTERM')) throw new Error('failed to stop service')
  await waitFor(() => exitResult !== null, 8000)
  if (exitResult.code !== 0) throw new Error(`service exited with code ${exitResult.code}`)
  console.log(
    JSON.stringify({
      ok: true,
      port,
      health,
      workerReady: true,
      serviceExit: exitResult,
    }),
  )
} catch (err) {
  try {
    child.kill('SIGKILL')
  } catch {}
  console.error(stderr || (err instanceof Error ? err.message : String(err)))
  process.exitCode = 1
}
