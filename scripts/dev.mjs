import { spawn } from 'node:child_process'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const services = [
  { name: 'api', script: resolve(root, 'apps/api/src/server.ts') },
  { name: 'worker', script: resolve(root, 'apps/worker/src/worker.ts') },
]

const children = new Set()
let stopping = false
let exitCode = 0
let killTimer = null

function shutdown(code) {
  if (stopping) return
  stopping = true
  exitCode = code
  for (const child of children) {
    try {
      child.kill('SIGTERM')
    } catch {}
  }
  killTimer = setTimeout(() => {
    for (const child of children) {
      try {
        child.kill('SIGKILL')
      } catch {}
    }
  }, 3000)
  killTimer.unref()
  if (children.size === 0) process.exit(exitCode)
}

for (const service of services) {
  const child = spawn(process.execPath, [service.script], {
    cwd: root,
    env: { ...process.env, AGENTOS_ROOT: root },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  children.add(child)
  child.stdout.pipe(process.stdout, { end: false })
  child.stderr.pipe(process.stderr, { end: false })
  child.once('exit', (code, signal) => {
    children.delete(child)
    if (!stopping) {
      console.error(
        JSON.stringify({ event: 'service_exited', service: service.name, code, signal }),
      )
      shutdown(code && code !== 0 ? code : 1)
      return
    }
    if (children.size === 0) {
      if (killTimer) clearTimeout(killTimer)
      process.exit(exitCode)
    }
  })
}

process.once('SIGTERM', () => shutdown(0))
process.once('SIGINT', () => shutdown(0))
