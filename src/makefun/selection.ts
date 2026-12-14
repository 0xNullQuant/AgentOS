import { join } from 'node:path'
import { dataRoot, readJson, writeJson } from './store.ts'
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

export type SelectionResult = {
  fetchedAt: string
  queueLimit: number
  policy: string[]
  candidates: RankedCandidate[]
  skipped: {
    slug: string
    reason: string
  }[]
}

export type SelectionOptions = {
  dir?: string
  queueLimit?: number
  nowMs?: () => number
}

function remainingHours(entriesClose: string | null, nowMs: () => number): number | null {
  if (!entriesClose) return null
  const t = Date.parse(entriesClose)
  if (!Number.isFinite(t)) return null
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
  const nowMs = options.nowMs ?? Date.now
  const discovered = readJson<{ competitions: CompetitionRecord[] }>(join(dir, 'discovered.json'))
  const eligibility = readJson<{ decisions: EligibilityDecision[] }>(join(dir, 'eligibility.json'))
  if (!discovered || !eligibility) throw new Error('缺少 discovered.json 或 eligibility.json')

  const bySlug = new Map(discovered.competitions.map((c) => [c.slug, c]))
  const eligible = eligibility.decisions.filter((d) => d.verdict === 'eligible')
  const candidates: RankedCandidate[] = []
  for (const d of eligible) {
    const record = bySlug.get(d.slug)
    if (!record) continue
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

  const skipped: SelectionResult['skipped'] = eligibility.decisions
    .filter((d) => d.verdict !== 'eligible')
    .map((d) => ({ slug: d.slug, reason: d.reasons.map((r) => r.message).join('；') || '未说明' }))
  for (const d of eligibility.decisions.filter((x) => x.verdict === 'eligible')) {
    const rank = candidates.findIndex((c) => c.slug === d.slug)
    if (rank >= queueLimit) skipped.push({ slug: d.slug, reason: `在 ${queueLimit} 个名额之外（第 ${rank + 1} 名）` })
  }

  const result: SelectionResult = {
    fetchedAt: new Date().toISOString(),
    queueLimit,
    policy: [
      '仅对资格判定为 eligible 的赛事排序；奖金与 Token 估算不参与排序。',
      '优先 Node 算法与离线 Web 游戏（stackScore），兼顾剩余时间和研究价值。',
      '总分为 stackScore×2 + timeScore + researchScore，时间按剩余小时分档。',
    ],
    candidates,
    skipped: skipped.sort((a, b) => a.slug.localeCompare(b.slug)),
  }
  writeJson(join(dir, 'queue.json'), result)
  return result
}
