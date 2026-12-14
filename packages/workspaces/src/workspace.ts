import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import {
  WorkspacePathError,
  assertNoSymlinkComponents,
  assertSafeSegment,
  ensureWorkspaceRoot,
  normalizeRelativePath,
  resolveInside,
  resolveWorkspaceDir,
} from './paths.ts'

export type WorkspaceInfo = {
  taskId: string
  root: string
  dir: string
  repoDir: string
  outputsDir: string
  logsDir: string
  tmpDir: string
  markerFile: string
  createdAt: string
  initialCommit?: string
}

type Marker = {
  version: 1
  taskId: string
  createdAt: string
}

function gitEnv(homeDir: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: homeDir,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0',
  }
  for (const key of Object.keys(env)) {
    if (
      key.startsWith('GIT_') &&
      !['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM', 'GIT_TERMINAL_PROMPT'].includes(key)
    ) {
      delete env[key]
    }
  }
  return env
}

function git(cwd: string, homeDir: string, ...args: string[]): string {
  return execFileSync(
    'git',
    [
      '-c',
      'core.hooksPath=/dev/null',
      '-c',
      'commit.gpgSign=false',
      '-c',
      'user.name=AgentOS',
      '-c',
      'user.email=agentos@localhost',
      ...args,
    ],
    {
      cwd,
      env: gitEnv(homeDir),
      encoding: 'utf8',
      timeout: 15000,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  ).trim()
}

function writeMarker(dir: string, taskId: string, createdAt: string): string {
  const markerFile = join(dir, '.agentos-workspace.json')
  const marker: Marker = { version: 1, taskId, createdAt }
  writeFileSync(markerFile, JSON.stringify(marker, null, 2) + '\n', { mode: 0o600 })
  return markerFile
}

function readMarker(dir: string, taskId: string): Marker {
  const markerFile = join(dir, '.agentos-workspace.json')
  let marker: Marker
  try {
    marker = JSON.parse(readFileSync(markerFile, 'utf8')) as Marker
  } catch {
    throw new WorkspacePathError('workspace marker missing or invalid')
  }
  if (marker.version !== 1 || marker.taskId !== taskId) {
    throw new WorkspacePathError('workspace marker mismatch')
  }
  return marker
}

function toInfo(taskId: string, root: string, dir: string, marker: Marker, initialCommit?: string): WorkspaceInfo {
  return {
    taskId,
    root,
    dir,
    repoDir: join(dir, 'repo'),
    outputsDir: join(dir, 'outputs'),
    logsDir: join(dir, 'logs'),
    tmpDir: join(dir, 'tmp'),
    markerFile: join(dir, '.agentos-workspace.json'),
    createdAt: marker.createdAt,
    initialCommit,
  }
}

export function createWorkspace(root: string, taskId: string, now: Date = new Date()): WorkspaceInfo {
  const canonicalRoot = ensureWorkspaceRoot(root)
  const dir = resolveWorkspaceDir(canonicalRoot, taskId)
  if (existsSync(dir)) {
    const marker = readMarker(dir, taskId)
    const info = toInfo(taskId, canonicalRoot, dir, marker)
    if (!existsSync(join(info.repoDir, '.git'))) throw new WorkspacePathError('existing workspace has no git repo')
    return info
  }
  mkdirSync(dir, { mode: 0o700 })
  const repoDir = join(dir, 'repo')
  const outputsDir = join(dir, 'outputs')
  const logsDir = join(dir, 'logs')
  const tmpDir = join(dir, 'tmp')
  for (const sub of [repoDir, outputsDir, logsDir, tmpDir]) mkdirSync(sub, { mode: 0o700 })
  const createdAt = now.toISOString()
  const markerFile = writeMarker(dir, taskId, createdAt)
  git(repoDir, tmpDir, 'init', '-q', '-b', 'main')
  writeFileSync(
    join(repoDir, '.agentos-baseline.json'),
    JSON.stringify({ taskId, createdAt, version: 1 }, null, 2) + '\n',
  )
  writeFileSync(join(repoDir, '.gitignore'), 'node_modules/\n.DS_Store\n')
  git(repoDir, tmpDir, 'add', '--', '.agentos-baseline.json', '.gitignore')
  git(repoDir, tmpDir, 'commit', '-qm', 'Initialize task workspace')
  const initialCommit = git(repoDir, tmpDir, 'rev-parse', 'HEAD')
  return {
    taskId,
    root: canonicalRoot,
    dir,
    repoDir,
    outputsDir,
    logsDir,
    tmpDir,
    markerFile,
    createdAt,
    initialCommit,
  }
}

export function openWorkspace(root: string, taskId: string): WorkspaceInfo {
  const canonicalRoot = ensureWorkspaceRoot(root)
  const dir = resolveWorkspaceDir(canonicalRoot, taskId)
  if (!existsSync(dir)) throw new WorkspacePathError('workspace does not exist')
  const marker = readMarker(dir, taskId)
  const info = toInfo(taskId, canonicalRoot, dir, marker)
  assertNoSymlinkComponents(canonicalRoot, info.repoDir)
  if (!existsSync(join(info.repoDir, '.git'))) throw new WorkspacePathError('workspace git repo missing')
  return info
}

function roleBranch(role: string): string {
  assertSafeSegment(role, 'role')
  if (!/^[a-z][a-z0-9_-]{0,31}$/.test(role)) throw new WorkspacePathError(`unsafe role: ${role}`)
  return `agent/${role}`
}

function branchExists(workspace: WorkspaceInfo, branch: string): boolean {
  try {
    execFileSync('git', ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`], {
      cwd: workspace.repoDir,
      env: gitEnv(workspace.tmpDir),
      stdio: 'ignore',
      timeout: 10000,
    })
    return true
  } catch {
    return false
  }
}

export function ensureRoleBranch(workspace: WorkspaceInfo, role: string): string {
  const branch = roleBranch(role)
  if (!branchExists(workspace, branch)) {
    git(workspace.repoDir, workspace.tmpDir, 'branch', branch, 'main')
  }
  return branch
}

export function commitOnRoleBranch(
  workspace: WorkspaceInfo,
  role: string,
  files: { path: string; content: string | Buffer }[],
  message: string,
): string {
  const branch = ensureRoleBranch(workspace, role)
  const worktree = join(workspace.tmpDir, `worktree-${role}-${randomUUID()}`)
  assertNoSymlinkComponents(workspace.root, workspace.tmpDir)
  git(workspace.repoDir, workspace.tmpDir, 'worktree', 'add', '-q', worktree, branch)
  try {
    for (const file of files) {
      const rel = normalizeRelativePath(file.path)
      const target = resolveInside(worktree, rel)
      mkdirSync(dirname(target), { recursive: true, mode: 0o700 })
      writeFileSync(target, file.content)
    }
    if (files.length > 0) {
      git(worktree, workspace.tmpDir, 'add', '--', ...files.map((f) => normalizeRelativePath(f.path)))
    }
    const status = git(worktree, workspace.tmpDir, 'status', '--porcelain')
    if (!status) throw new Error('no changes to commit')
    git(worktree, workspace.tmpDir, 'commit', '-qm', message)
    return git(worktree, workspace.tmpDir, 'rev-parse', 'HEAD')
  } finally {
    try {
      git(workspace.repoDir, workspace.tmpDir, 'worktree', 'remove', '--force', worktree)
    } catch {
      try {
        rmSync(worktree, { recursive: true, force: true })
      } catch {}
      try {
        git(workspace.repoDir, workspace.tmpDir, 'worktree', 'prune')
      } catch {}
    }
  }
}

function assertNoSymlinksInTree(dir: string): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    const st = lstatSync(full)
    if (st.isSymbolicLink()) throw new WorkspacePathError(`snapshot contains symbolic link: ${entry.name}`)
    if (st.isDirectory()) assertNoSymlinksInTree(full)
  }
}

export function materializeCommit(workspace: WorkspaceInfo, commit: string): string {
  if (!/^[0-9a-f]{7,64}$/.test(commit)) throw new WorkspacePathError('invalid commit sha')
  const full = git(workspace.repoDir, workspace.tmpDir, 'rev-parse', '--verify', `${commit}^{commit}`)
  const snapshotsDir = join(workspace.dir, 'snapshots')
  assertNoSymlinkComponents(workspace.root, snapshotsDir)
  const target = resolveInside(workspace.dir, `snapshots/${full}`)
  if (!existsSync(target)) {
    mkdirSync(target, { recursive: true, mode: 0o700 })
    const tarPath = join(workspace.tmpDir, `snapshot-${full}-${randomUUID()}.tar`)
    git(workspace.repoDir, workspace.tmpDir, 'archive', '--format=tar', '-o', tarPath, full)
    execFileSync('tar', ['-xf', tarPath, '-C', target], { timeout: 15000, stdio: 'ignore' })
    try {
      unlinkSync(tarPath)
    } catch {}
    assertNoSymlinksInTree(target)
  }
  return target
}

export function listRemotes(workspace: WorkspaceInfo): string[] {
  const out = git(workspace.repoDir, workspace.tmpDir, 'remote')
  return out ? out.split('\n').filter(Boolean) : []
}

export function cleanupWorkspace(root: string, taskId: string): boolean {
  const canonicalRoot = ensureWorkspaceRoot(root)
  const dir = resolveWorkspaceDir(canonicalRoot, taskId)
  if (!existsSync(dir)) return false
  const st = lstatSync(dir)
  if (st.isSymbolicLink() || !st.isDirectory()) throw new WorkspacePathError('refusing to remove non-directory')
  const marker = readMarker(dir, taskId)
  if (marker.taskId !== taskId || dir === canonicalRoot) {
    throw new WorkspacePathError('refusing to remove invalid workspace')
  }
  assertNoSymlinkComponents(canonicalRoot, dir)
  rmSync(dir, { recursive: true, force: false })
  return true
}
