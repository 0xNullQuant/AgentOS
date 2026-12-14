import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { getText } from './http.ts'
import { dataRoot, readJson, writeJson, writeText } from './store.ts'

export const SKILL_URL = 'https://make.fun/skill.md'
export const HEARTBEAT_URL = 'https://make.fun/heartbeat.md'

export type RulesSnapshot = {
  fetchedAt: string
  version: string
  skillSha256: string
  skillSha256Computed: string
  integrityOk: boolean
  sources: { url: string; file: string; bytes: number }[]
  previousVersion: string | null
  previousSkillSha256: string | null
  changed: { version: boolean; skillSha256: boolean }
  needsReview: boolean
}

function extractVersion(markdown: string): string | null {
  const match = markdown.match(/^version:\s*"?([0-9][0-9A-Za-z.-]*)"?\s*$/mi)
  return match ? match[1] : null
}

function extractSkillSha256(heartbeat: string): string | null {
  const match = heartbeat.match(/^skill_sha256:\s*"?([0-9a-f]{64})"?\s*$/mi) ?? heartbeat.match(/skill_sha256[^0-9a-f]*([0-9a-f]{64})/)
  return match ? match[1] : null
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

export type SnapshotOptions = {
  dir?: string
  get?: (url: string) => Promise<string>
}

export async function snapshotRules(options: SnapshotOptions = {}): Promise<RulesSnapshot> {
  const dir = options.dir ?? join(dataRoot, 'rules')
  const get = options.get ?? ((url: string) => getText(url, { accept: 'text/markdown' }))
  const skill = await get(SKILL_URL)
  const heartbeat = await get(HEARTBEAT_URL)

  const version = extractVersion(skill)
  const heartbeatVersion = extractVersion(heartbeat)
  if (!version || !heartbeatVersion || version !== heartbeatVersion) {
    throw new Error(`skill.md 与 heartbeat.md 的版本不一致或缺失（${version} vs ${heartbeatVersion}）`)
  }
  const skillSha256 = extractSkillSha256(heartbeat)
  if (!skillSha256) {
    throw new Error('heartbeat.md 中未找到 skill_sha256，无法核对规则完整性')
  }
  const skillSha256Computed = sha256(skill)
  const integrityOk = skillSha256Computed === skillSha256

  const previous = readJson<RulesSnapshot>(join(dir, 'snapshot.json'))
  const changed = {
    version: previous !== null && previous.version !== version,
    skillSha256: previous !== null && previous.skillSha256 !== skillSha256,
  }
  const needsReview = integrityOk === false || changed.version || changed.skillSha256

  const skillFile = join(dir, 'skill.md')
  const heartbeatFile = join(dir, 'heartbeat.md')
  writeText(skillFile, skill)
  writeText(heartbeatFile, heartbeat)
  const snapshot: RulesSnapshot = {
    fetchedAt: new Date().toISOString(),
    version,
    skillSha256,
    skillSha256Computed,
    integrityOk,
    sources: [
      { url: SKILL_URL, file: 'rules/skill.md', bytes: Buffer.byteLength(skill) },
      { url: HEARTBEAT_URL, file: 'rules/heartbeat.md', bytes: Buffer.byteLength(heartbeat) },
    ],
    previousVersion: previous?.version ?? null,
    previousSkillSha256: previous?.skillSha256 ?? null,
    changed,
    needsReview,
  }
  writeJson(join(dir, 'snapshot.json'), snapshot)
  return snapshot
}
