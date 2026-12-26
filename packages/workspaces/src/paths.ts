import { lstatSync, mkdirSync, realpathSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'

export class WorkspacePathError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'WorkspacePathError'
  }
}

const safeSegmentPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/

export function assertSafeSegment(value: string, label = 'segment'): string {
  if (
    typeof value !== 'string' ||
    !safeSegmentPattern.test(value) ||
    value === '.' ||
    value === '..' ||
    value.includes('/') ||
    value.includes('\\') ||
    value.includes('\0')
  ) {
    throw new WorkspacePathError(`unsafe ${label}: ${String(value)}`)
  }
  return value
}

export function ensureWorkspaceRoot(root: string): string {
  const absolute = resolve(root)
  mkdirSync(absolute, { recursive: true, mode: 0o700 })
  return realpathSync.native(absolute)
}

function isWithin(root: string, target: string): boolean {
  const rel = relative(root, target)
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel) && !rel.startsWith(`..${sep}`)
}

export function assertNoSymlinkComponents(root: string, target: string): void {
  const canonicalRoot = realpathSync.native(root)
  const abs = resolve(target)
  if (!isWithin(canonicalRoot, abs)) {
    throw new WorkspacePathError(`path escapes workspace root: ${target}`)
  }
  const parts = relative(canonicalRoot, abs).split(sep).filter(Boolean)
  let cursor = canonicalRoot
  for (const part of parts) {
    cursor = join(cursor, part)
    const st = lstatSync(cursor, { throwIfNoEntry: false })
    if (!st) break
    if (st.isSymbolicLink()) {
      throw new WorkspacePathError(`symbolic link is not allowed in path: ${cursor}`)
    }
  }
}

export function resolveWorkspaceDir(root: string, taskId: string): string {
  const canonicalRoot = ensureWorkspaceRoot(root)
  assertSafeSegment(taskId, 'taskId')
  const dir = join(canonicalRoot, taskId)
  if (!isWithin(canonicalRoot, dir)) throw new WorkspacePathError(`workspace escapes root: ${dir}`)
  const st = lstatSync(dir, { throwIfNoEntry: false })
  if (st) {
    if (st.isSymbolicLink() || !st.isDirectory()) {
      throw new WorkspacePathError(`workspace entry must be a real directory: ${dir}`)
    }
    const real = realpathSync.native(dir)
    if (!isWithin(canonicalRoot, real)) {
      throw new WorkspacePathError(`workspace realpath escapes root: ${dir}`)
    }
    return real
  }
  return dir
}

export function normalizeRelativePath(input: string): string {
  if (!input || input.includes('\0') || isAbsolute(input)) {
    throw new WorkspacePathError(`unsafe relative path: ${input}`)
  }
  const parts = input.replace(/\\/g, '/').split('/')
  if (parts.some((part) => part === '' || part === '.' || part === '..' || part === '.git')) {
    throw new WorkspacePathError(`unsafe relative path: ${input}`)
  }
  return parts.join('/')
}

export function resolveInside(root: string, relativePath: string): string {
  const canonicalRoot = realpathSync.native(root)
  const rel = normalizeRelativePath(relativePath)
  const target = resolve(canonicalRoot, rel)
  if (!isWithin(canonicalRoot, target)) {
    throw new WorkspacePathError(`path escapes root: ${relativePath}`)
  }
  assertNoSymlinkComponents(canonicalRoot, target)
  return target
}
