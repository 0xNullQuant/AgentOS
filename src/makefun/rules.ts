import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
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
  approvedVersion: string | null
  approvedSkillSha256: string | null
  approvedAt: string | null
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

function rulesDir(dir?: string): string {
  return dir ?? join(dataRoot, 'rules')
}

type Approval = { version: string; skillSha256: string; approvedAt: string | null }

function extractApproval(snapshot: Partial<RulesSnapshot> | null): Approval | null {
  if (!snapshot) return null
  if (snapshot.approvedVersion && snapshot.approvedSkillSha256) {
    return {
      version: snapshot.approvedVersion,
      skillSha256: snapshot.approvedSkillSha256,
      approvedAt: snapshot.approvedAt ?? null,
    }
  }
  // 兼容本修复前生成的初始快照：当时 needsReview=false 即视为已接受基线
  if (snapshot.integrityOk === true && snapshot.needsReview === false && snapshot.version && snapshot.skillSha256) {
    return {
      version: snapshot.version,
      skillSha256: snapshot.skillSha256,
      approvedAt: snapshot.fetchedAt ?? null,
    }
  }
  return null
}

export type SnapshotOptions = {
  dir?: string
  get?: (url: string) => Promise<string>
}

export async function snapshotRules(options: SnapshotOptions = {}): Promise<RulesSnapshot> {
  const dir = rulesDir(options.dir)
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
  const fetchedAt = new Date().toISOString()
  let approval = extractApproval(previous)
  if (previous === null && integrityOk) {
    // 首次取得且完整性通过时作为基线；之后任何版本或哈希变化都必须显式复核
    approval = { version, skillSha256, approvedAt: fetchedAt }
  }
  const needsReview =
    integrityOk === false ||
    approval === null ||
    approval.version !== version ||
    approval.skillSha256 !== skillSha256

  const skillFile = join(dir, 'skill.md')
  const heartbeatFile = join(dir, 'heartbeat.md')
  writeText(skillFile, skill)
  writeText(heartbeatFile, heartbeat)
  const snapshot: RulesSnapshot = {
    fetchedAt,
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
    approvedVersion: approval?.version ?? null,
    approvedSkillSha256: approval?.skillSha256 ?? null,
    approvedAt: approval?.approvedAt ?? null,
  }
  writeJson(join(dir, 'snapshot.json'), snapshot)
  return snapshot
}

export function approveRules(dir?: string): RulesSnapshot {
  const root = rulesDir(dir)
  const snapshot = readJson<RulesSnapshot>(join(root, 'snapshot.json'))
  if (!snapshot) throw new Error('缺少规则快照，无法复核')
  if (!snapshot.integrityOk || snapshot.skillSha256Computed !== snapshot.skillSha256) {
    throw new Error('规则快照完整性校验失败，不能标记为已复核')
  }
  const skill = readFileSync(join(root, 'skill.md'), 'utf8')
  const heartbeat = readFileSync(join(root, 'heartbeat.md'), 'utf8')
  if (
    sha256(skill) !== snapshot.skillSha256 ||
    extractVersion(skill) !== snapshot.version ||
    extractSkillSha256(heartbeat) !== snapshot.skillSha256 ||
    extractVersion(heartbeat) !== snapshot.version
  ) {
    throw new Error('本地规则文件与快照不一致，请重新运行 snapshot')
  }
  const approvedAt = new Date().toISOString()
  const approved: RulesSnapshot = {
    ...snapshot,
    needsReview: false,
    approvedVersion: snapshot.version,
    approvedSkillSha256: snapshot.skillSha256,
    approvedAt,
  }
  writeJson(join(root, 'snapshot.json'), approved)
  return approved
}

export function assertRulesReady(dir?: string): RulesSnapshot {
  const root = rulesDir(dir)
  const snapshot = readJson<RulesSnapshot>(join(root, 'snapshot.json'))
  if (!snapshot) throw new Error('缺少规则快照，已阻止继续执行；请先运行 makefun snapshot')
  if (!snapshot.integrityOk || snapshot.skillSha256Computed !== snapshot.skillSha256) {
    throw new Error('规则快照完整性校验失败，已阻止继续执行')
  }
  const approval = extractApproval(snapshot)
  if (
    snapshot.needsReview ||
    !approval ||
    approval.version !== snapshot.version ||
    approval.skillSha256 !== snapshot.skillSha256
  ) {
    throw new Error('规则快照待复核（版本或内容已变化），已阻止继续执行；请复核后运行 makefun approve')
  }
  let skill: string
  let heartbeat: string
  try {
    skill = readFileSync(join(root, 'skill.md'), 'utf8')
    heartbeat = readFileSync(join(root, 'heartbeat.md'), 'utf8')
  } catch {
    throw new Error('规则快照文件缺失，已阻止继续执行；请重新运行 makefun snapshot')
  }
  if (
    sha256(skill) !== approval.skillSha256 ||
    extractVersion(skill) !== snapshot.version ||
    extractSkillSha256(heartbeat) !== approval.skillSha256 ||
    extractVersion(heartbeat) !== snapshot.version
  ) {
    throw new Error('本地规则文件与已复核快照不一致，已阻止继续执行')
  }
  return snapshot
}
