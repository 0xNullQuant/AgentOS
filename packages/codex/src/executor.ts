import { spawn, type ChildProcess } from 'node:child_process'
import { nowIso } from '@agentos/shared'

export type ExecutorEventKind =
  | 'process.started'
  | 'jsonl'
  | 'process.timeout'
  | 'process.cancelled'
  | 'process.exit'
  | 'process.error'

export type ExecutorEvent = {
  seq: number
  at: string
  kind: ExecutorEventKind
  type?: string
  pid?: number
  code?: number | null
  signal?: string | null
  message?: string
}

export type ExecutorJob = {
  cwd: string
  command: string
  args?: string[]
  input?: string | Buffer
  env?: Record<string, string>
  timeoutMs?: number
  killGraceMs?: number
  maxEvents?: number
  maxOutputBytes?: number
  signal?: AbortSignal
  onEvent?: (event: ExecutorEvent) => void
}

export type ExecutorStatus = 'completed' | 'failed' | 'timeout' | 'cancelled'

export type ExecutorResult = {
  status: ExecutorStatus
  exitCode: number | null
  signal: string | null
  stdout: string
  stderr: string
  events: ExecutorEvent[]
  eventCount: number
  startedAt: string
  endedAt: string
  durationMs: number
  pid: number | null
}

function safeEnv(cwd: string, extra?: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH || '/usr/bin:/bin',
    HOME: cwd,
    TMPDIR: cwd,
    LANG: process.env.LANG || 'en_US.UTF-8',
    LC_ALL: process.env.LC_ALL || process.env.LANG || 'en_US.UTF-8',
    TZ: process.env.TZ || 'UTC',
  }
  for (const [key, value] of Object.entries(extra ?? {})) {
    if (/(_TOKEN|_PASSWORD|_SECRET|_API_KEY|_PRIVATE_KEY)$/i.test(key)) continue
    env[key] = value
  }
  return env
}

function killGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal)
  } catch {
    try {
      process.kill(pid, signal)
    } catch {}
  }
}

export async function runCli(job: ExecutorJob): Promise<ExecutorResult> {
  if (!job.command || typeof job.command !== 'string') throw new Error('command required')
  const args = (job.args ?? []).map((a) => String(a))
  const startedAt = nowIso()
  const startMs = Date.now()
  const timeoutMs = job.timeoutMs ?? 60_000
  const killGraceMs = job.killGraceMs ?? 1000
  const maxEvents = job.maxEvents ?? 1000
  const maxOutputBytes = job.maxOutputBytes ?? 65_536
  const events: ExecutorEvent[] = []
  let eventCount = 0
  let seq = 0
  let stopping: 'timeout' | 'cancelled' | null = null

  const emit = (kind: ExecutorEventKind, extra: Partial<ExecutorEvent> = {}) => {
    const event: ExecutorEvent = { seq: ++seq, at: nowIso(), kind, ...extra }
    eventCount += 1
    if (events.length < maxEvents) events.push(event)
    try {
      job.onEvent?.(event)
    } catch {}
  }

  if (job.signal?.aborted) {
    return {
      status: 'cancelled',
      exitCode: null,
      signal: null,
      stdout: '',
      stderr: '',
      events,
      eventCount,
      startedAt,
      endedAt: nowIso(),
      durationMs: 0,
      pid: null,
    }
  }

  return await new Promise<ExecutorResult>((resolveResult) => {
    let child: ChildProcess
    try {
      child = spawn(job.command, args, {
        cwd: job.cwd,
        env: safeEnv(job.cwd, job.env),
        detached: true,
        shell: false,
        stdio: ['pipe', 'pipe', 'pipe'],
      })
    } catch (err) {
      const endedAt = nowIso()
      const message = err instanceof Error ? err.message : String(err)
      emit('process.error', { message })
      resolveResult({
        status: 'failed',
        exitCode: null,
        signal: null,
        stdout: '',
        stderr: message,
        events,
        eventCount,
        startedAt,
        endedAt,
        durationMs: Date.now() - startMs,
        pid: null,
      })
      return
    }

    const pid = child.pid ?? null
    if (pid) emit('process.started', { pid })
    let stdout = ''
    let stderr = ''
    const appendLimited = (current: string, chunk: string) => {
      const next = current + chunk
      return next.length > maxOutputBytes ? next.slice(-maxOutputBytes) : next
    }
    let stdoutPending = ''
    const consumeStdout = (chunk: string) => {
      stdout = appendLimited(stdout, chunk)
      stdoutPending += chunk
      const lines = stdoutPending.split('\n')
      stdoutPending = lines.pop() ?? ''
      for (const rawLine of lines) {
        const line = rawLine.trim()
        if (!line.startsWith('{')) continue
        try {
          const parsed = JSON.parse(line) as { type?: unknown }
          if (parsed && typeof parsed === 'object' && typeof parsed.type === 'string') {
            emit('jsonl', { type: parsed.type })
          }
        } catch {}
      }
    }
    child.stdout?.setEncoding('utf8').on('data', consumeStdout)
    child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
      stderr = appendLimited(stderr, chunk)
    })

    let killTimer: NodeJS.Timeout | null = null
    let timeoutTimer: NodeJS.Timeout | null = null
    let finished = false

    const halt = (kind: 'timeout' | 'cancelled') => {
      if (stopping || finished) return
      stopping = kind
      emit(kind === 'timeout' ? 'process.timeout' : 'process.cancelled')
      if (pid) killGroup(pid, 'SIGTERM')
      killTimer = setTimeout(() => {
        if (pid) killGroup(pid, 'SIGKILL')
      }, killGraceMs)
      killTimer.unref()
    }
    const abort = () => halt('cancelled')
    job.signal?.addEventListener('abort', abort, { once: true })
    timeoutTimer = setTimeout(() => halt('timeout'), timeoutMs)
    timeoutTimer.unref()

    const onError = (err: Error) => {
      if (finished) return
      emit('process.error', { message: err.message })
    }
    child.once('error', onError)

    child.stdin?.on('error', () => {})
    if (job.input !== undefined) child.stdin?.write(job.input)
    child.stdin?.end()

    child.once('close', (code, signal) => {
      if (finished) return
      finished = true
      if (timeoutTimer) clearTimeout(timeoutTimer)
      if (killTimer) clearTimeout(killTimer)
      job.signal?.removeEventListener('abort', abort)
      stdoutPending += '\n'
      consumeStdout('')
      // 父进程退出后若仍有同组子进程，统一清理，避免孤儿进程
      if (pid) killGroup(pid, 'SIGKILL')
      emit('process.exit', { code, signal: signal ?? null })
      const endedAt = nowIso()
      const status: ExecutorStatus = stopping
        ? stopping
        : code === 0
          ? 'completed'
          : 'failed'
      resolveResult({
        status,
        exitCode: code,
        signal: signal ?? null,
        stdout,
        stderr,
        events,
        eventCount,
        startedAt,
        endedAt,
        durationMs: Date.now() - startMs,
        pid,
      })
    })
  })
}
