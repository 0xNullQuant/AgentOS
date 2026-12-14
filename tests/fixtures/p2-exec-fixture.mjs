import { spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'

const mode = process.argv[2]

function json(value) {
  process.stdout.write(JSON.stringify(value) + '\n')
}

if (mode === 'echo-input') {
  let input = ''
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', (chunk) => (input += chunk))
  process.stdin.on('end', () => {
    json({ type: 'input', length: input.length })
    json({ type: 'done' })
    process.exit(0)
  })
} else if (mode === 'exit') {
  json({ type: 'step' })
  process.exit(Number(process.argv[3] || 0))
} else if (mode === 'chunked') {
  process.stdout.write('{"type":"chunk')
  setTimeout(() => {
    process.stdout.write('ed","ok":true}\n')
    json({ type: 'done' })
    process.exit(0)
  }, 30)
} else if (mode === 'hang-tree') {
  process.on('SIGTERM', () => {})
  const child = spawn(process.execPath, [process.argv[1], 'child-hang'], { stdio: 'ignore' })
  const pidFile = process.argv[3]
  if (pidFile) writeFileSync(pidFile, JSON.stringify({ parent: process.pid, child: child.pid }))
  json({ type: 'pids', parent: process.pid, child: child.pid })
  setInterval(() => {}, 60_000)
} else if (mode === 'child-hang') {
  process.on('SIGTERM', () => {})
  setInterval(() => {}, 60_000)
} else if (mode === 'spawn-orphan') {
  const child = spawn(process.execPath, [process.argv[1], 'child-hang'], { stdio: 'ignore' })
  const pidFile = process.argv[3]
  if (pidFile) writeFileSync(pidFile, JSON.stringify({ parent: process.pid, child: child.pid }))
  json({ type: 'pids', parent: process.pid, child: child.pid })
  setTimeout(() => process.exit(0), 50)
} else if (mode === 'env') {
  json({
    type: 'env',
    hostSecret: typeof process.env.AGENTOS_TEST_SECRET,
    apiKey: typeof process.env.OPENAI_API_KEY,
    safeFlag: process.env.SAFE_FLAG,
    home: process.env.HOME,
  })
  process.exit(0)
} else {
  console.error('unknown mode')
  process.exit(2)
}
