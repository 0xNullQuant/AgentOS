import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { assertNoSymlinkComponents, resolveWorkspaceDir } from './paths.ts'
import { materializeCommit, type WorkspaceInfo } from './workspace.ts'

export type ContainerRuntimeStatus = {
  available: boolean
  version: string | null
  error: string | null
}

export function dockerEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const copy: NodeJS.ProcessEnv = {}
  for (const key of ['HOME', 'PATH', 'TMPDIR', 'LANG', 'DOCKER_CONFIG', 'DOCKER_CONTEXT', 'DOCKER_HOST']) {
    if (env[key]) copy[key] = env[key]
  }
  if (!copy.DOCKER_HOST) {
    const desktopSocket = join(homedir(), '.docker', 'run', 'docker.sock')
    if (existsSync(desktopSocket)) copy.DOCKER_HOST = `unix://${desktopSocket}`
  }
  return copy
}

export function detectContainerRuntime(): ContainerRuntimeStatus {
  const result = spawnSync('docker', ['version', '--format', '{{.Server.Version}}'], {
    env: dockerEnv(),
    encoding: 'utf8',
    timeout: 10000,
  })
  if (result.status === 0 && result.stdout.trim()) {
    return { available: true, version: result.stdout.trim(), error: null }
  }
  return {
    available: false,
    version: null,
    error: (result.stderr || result.error?.message || 'docker daemon unavailable').trim().slice(0, 500),
  }
}

export type ContainerRunOptions = {
  image?: string
  commit?: string
  command: string[]
  timeoutMs?: number
}

export type ContainerRunResult = {
  ok: boolean
  timedOut: boolean
  exitCode: number | null
  stdout: string
  stderr: string
  image: string
  name: string
}

export async function runInContainer(
  workspace: WorkspaceInfo,
  options: ContainerRunOptions,
): Promise<ContainerRunResult> {
  const runtime = detectContainerRuntime()
  if (!runtime.available) throw new Error(`container runtime unavailable: ${runtime.error}`)
  if (!options.command.length) throw new Error('container command required')
  const image = options.image || process.env.AGENTOS_SANDBOX_IMAGE || 'alpine:3.20'
  const timeoutMs = options.timeoutMs ?? 30000
  const root = resolveWorkspaceDir(workspace.root, workspace.taskId)
  assertNoSymlinkComponents(root, workspace.outputsDir)
  const sourceDir = options.commit ? materializeCommit(workspace, options.commit) : workspace.repoDir
  assertNoSymlinkComponents(root, sourceDir)
  const name = `agentos-sandbox-${randomUUID().slice(0, 12)}`
  const args = [
    'run',
    '--rm',
    '--name',
    name,
    '--network',
    'none',
    '--read-only',
    '--tmpfs',
    '/tmp:rw,noexec,nosuid,size=64m',
    '--cap-drop',
    'ALL',
    '--security-opt',
    'no-new-privileges',
    '--pids-limit',
    '128',
    '--memory',
    '512m',
    '--cpus',
    '1',
    '--env',
    'HOME=/tmp',
    '--volume',
    `${sourceDir}:/workspace:ro`,
    '--volume',
    `${workspace.outputsDir}:/output:rw`,
    '--workdir',
    '/workspace',
    image,
    ...options.command,
  ]
  return await new Promise((resolve) => {
    const child = spawn('docker', args, {
      env: dockerEnv(),
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    let timedOut = false
    child.stdout.setEncoding('utf8').on('data', (chunk) => {
      stdout = (stdout + chunk).slice(-200_000)
    })
    child.stderr.setEncoding('utf8').on('data', (chunk) => {
      stderr = (stderr + chunk).slice(-200_000)
    })
    const timer = setTimeout(() => {
      timedOut = true
      spawnSync('docker', ['rm', '-f', name], { env: dockerEnv(), stdio: 'ignore', timeout: 10000 })
      child.kill('SIGKILL')
    }, timeoutMs)
    child.once('error', (err) => {
      clearTimeout(timer)
      resolve({
        ok: false,
        timedOut,
        exitCode: null,
        stdout,
        stderr: `${stderr}\n${err.message}`.trim(),
        image,
        name,
      })
    })
    child.once('close', (code) => {
      clearTimeout(timer)
      resolve({ ok: code === 0 && !timedOut, timedOut, exitCode: code, stdout, stderr, image, name })
    })
  })
}
