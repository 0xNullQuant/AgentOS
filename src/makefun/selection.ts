import { join } from 'node:path'
import { dataRoot, readJson, writeJson } from './store.ts'
import { discoveredDigest } from './eligibility.ts'
import type { CompetitionRecord, EligibilityDecision } from './types.ts'

export type RankedCandidate = {
  slug: string
  title: string
  category?: string
  skills: string[]
  harnessKind?: string
  entriesClose: string | null
  remainingHours: number | null
  nodeAlgorithm: boolean
  offlineWebGame: boolean
  stackScore: number
  timeScore: number
  researchScore: number
  totalScore: number
}

export type BeyondLimitEntry = {
  slug: string
  rank: number
  reason: string
}

export type SkippedEntry = {
  slug: string
  code: 'ineligible' | 'needs_review' | 'expired' | 'missing_record'
  reason: string
}

export type SelectionResult = {
  fetchedAt: string
  discoveredFetchedAt: string | null
  eligibilityFetchedAt: string | null
  sourceDigest: string
  queueLimit: number
  policy: string[]
  candidates: RankedCandidate[]
  selected: string[]
  beyondQueueLimit: BeyondLimitEntry[]
  skipped: SkippedEntry[]
}

export type SelectionOptions = {
  dir?: string
  queueLimit?: number
  nowMs?: () => number
}

type DiscoveredFile = { fetchedAt?: string; competitions: CompetitionRecord[] }
type EligibilityFile = {
  fetchedAt?: string
  sourceDigest?: string
  decisions: EligibilityDecision[]
}

const isoWithZone = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/

function parseIso(value: string | null): number | null {
  if (!value || !isoWithZone.test(value)) return null
  const t = Date.parse(value)
  return Number.isFinite(t) ? t : null
}

function remainingHours(entriesClose: string | null, nowMs: () => number): number | null {
  const t = parseIso(entriesClose)
  if (t === null) return null
  return Math.max(0, (t - nowMs()) / 3_600_000)
}

function stackInfo(record: CompetitionRecord) {
  const skills = new Set(record.skills ?? [])
  const category = record.category ?? ''
  const text = `${record.title} ${record.description}`.toLowerCase()
  const isNode = skills.has('Node.js') || /\bnode(\.js)?\b/.test(text)
  const isAlgorithm =
    category === 'Code' ||
    skills.has('Algorithms') ||
    skills.has('Optimization') ||
    skills.has('Machine Learning')
  const nodeAlgorithm = isNode && isAlgorithm
  const offlineWebGame = category === 'Games'
  // 优先 Node 算法与离线 Web 游戏；其次任一 Node 任务；再次其余类别
  const stackScore = nodeAlgorithm || offlineWebGame ? 3 : isNode ? 2 : category === 'Games' ? 2 : 1
  return { nodeAlgorithm, offlineWebGame, stackScore }
}

export function selectCompetitions(options: SelectionOptions = {}): SelectionResult {
  const dir = options.dir ?? dataRoot
  const queueLimit = options.queueLimit ?? 5
  if (!Number.isInteger(queueLimit) || queueLimit < 1) throw new Error('queueLimit 必须为正整数')
  const nowMs = options.nowMs ?? Date.now
  const discovered = readJson<DiscoveredFile>(join(dir, 'discovered.json'))
  const eligibility = readJson<EligibilityFile>(join(dir, 'eligibility.json'))
  if (!discovered || !eligibility) throw new Error('缺少 discovered.json 或 eligibility.json')
  if (!Array.isArray(discovered.competitions) || !Array.isArray(eligibility.decisions)) {
    throw new Error('发现结果或资格判定文件结构无效')
  }
  if (new Set(discovered.competitions.map((c) => c.slug)).size !== discovered.competitions.length) {
    throw new Error('discovered.json 存在重复 slug')
  }
  if (new Set(eligibility.decisions.map((d) => d.slug)).size !== eligibility.decisions.length) {
    throw new Error('eligibility.json 存在重复 slug')
  }

  const sourceDigest = discoveredDigest(discovered.competitions)
  if (!eligibility.sourceDigest || eligibility.sourceDigest !== sourceDigest) {
    throw new Error('eligibility.json 与当前 discovered.json 不一致或缺少来源摘要，已拒绝使用过期资格数据')
  }

  const bySlug = new Map(discovered.competitions.map((c) => [c.slug, c]))
  const candidates: RankedCandidate[] = []
  const skipped: SkippedEntry[] = []

  for (const d of eligibility.decisions) {
    if (d.verdict !== 'eligible') {
      skipped.push({
        slug: d.slug,
        code: d.verdict,
        reason: d.reasons.map((r) => r.message).join('；') || '未说明',
      })
      continue
    }
    const record = bySlug.get(d.slug)
    if (!record) {
      skipped.push({ slug: d.slug, code: 'missing_record', reason: '发现结果中缺少对应赛事记录' })
      continue
    }
    const closeTs = parseIso(d.entriesClose)
    if (d.entriesClose !== null && closeTs === null) {
      skipped.push({ slug: d.slug, code: 'expired', reason: `截止时间格式无效：${d.entriesClose}` })
      continue
    }
    if (closeTs !== null && closeTs <= nowMs()) {
      skipped.push({ slug: d.slug, code: 'expired', reason: `资格判定后截止时间 ${d.entriesClose} 已过` })
      continue
    }

    const info = stackInfo(record)
    const hours = remainingHours(d.entriesClose, nowMs)
    const timeScore = hours === null ? 1 : hours >= 24 ? 3 : hours >= 12 ? 2 : hours >= 6 ? 1 : 0
    const researchScore =
      (record.description.length > 0 ? 1 : 0) +
      (record.prerequisites ? 1 : 0) +
      (record.resolution.criteriaCount > 0 ? 1 : 0)
    candidates.push({
      slug: d.slug,
      title: record.title,
      category: record.category,
      skills: record.skills ?? [],
      harnessKind: record.harnessKind,
      entriesClose: d.entriesClose,
      remainingHours: hours === null ? null : Math.round(hours * 10) / 10,
      nodeAlgorithm: info.nodeAlgorithm,
      offlineWebGame: info.offlineWebGame,
      stackScore: info.stackScore,
      timeScore,
      researchScore,
      totalScore: info.stackScore * 2 + timeScore + researchScore,
    })
  }

  candidates.sort(
    (a, b) =>
      b.totalScore - a.totalScore ||
      b.timeScore - a.timeScore ||
      (a.entriesClose ?? '').localeCompare(b.entriesClose ?? '') ||
      a.slug.localeCompare(b.slug),
  )

  const selected = candidates.slice(0, queueLimit).map((c) => c.slug)
  const beyondQueueLimit: BeyondLimitEntry[] = candidates.slice(queueLimit).map((c, index) => ({
    slug: c.slug,
    rank: queueLimit + index + 1,
    reason: `在 ${queueLimit} 个名额之外（第 ${queueLimit + index + 1} 名）`,
  }))

  const result: SelectionResult = {
    fetchedAt: new Date(nowMs()).toISOString(),
    discoveredFetchedAt: discovered.fetchedAt ?? null,
    eligibilityFetchedAt: eligibility.fetchedAt ?? null,
    sourceDigest,
    queueLimit,
    policy: [
      '仅对资格判定为 eligible 且当前仍在截止时间前的赛事排序；奖金与 Token 估算不参与排序。',
      '优先 Node 算法与离线 Web 游戏（stackScore），兼顾剩余时间和研究价值。',
      '总分为 stackScore×2 + timeScore + researchScore，时间按剩余小时分档。',
    ],
    candidates,
    selected,
    beyondQueueLimit,
    skipped: skipped.sort((a, b) => a.slug.localeCompare(b.slug)),
  }
  writeJson(join(dir, 'queue.json'), result)
  return result
}
