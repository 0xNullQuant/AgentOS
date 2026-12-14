import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

export const dataRoot = resolve(
  process.env.AGENTOS_MAKEFUN_DATA || resolve(import.meta.dirname, '../../data/makefun'),
)

export function ensureDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
}

export function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T
  } catch {
    return null
  }
}

export function writeJson(file: string, value: unknown): void {
  ensureDir(join(file, '..'))
  writeFileSync(file, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 })
}

export function writeText(file: string, value: string): void {
  ensureDir(join(file, '..'))
  writeFileSync(file, value, { mode: 0o600 })
}
