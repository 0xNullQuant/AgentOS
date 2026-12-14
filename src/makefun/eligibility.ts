import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { getJson } from './http.ts'
import { dataRoot, readJson, writeJson, writeText } from './store.ts'
import {
  parseUsd,
  requirementsSchema,
  type CompetitionRecord,
  type EligibilityDecision,
  type FeeStatus,
  type Prerequisites,
} from './types.ts'

function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

function now(): number {
  return Date.now()
}

function parseIso(value: string | null | undefined): number | null {
  if (!value) return null
  const t = Date.parse(value)
  return Number.isFinite(t) ? t : null
}

export function feeStatusFromListing(item: CompetitionRecord): { status: FeeStatus; feeUsd: number | null } {
  const feeUsd = item.entryFeeUsd === null || item.entryFeeUsd === undefined ? null : parseUsd(item.entryFeeUsd)
  if (item.entryFeeUsd === null) return { status: 'free', feeUsd: 0 }
  if (feeUsd === null) return { status: 'unknown', feeUsd: null }
  return feeUsd > 0 ? { status: 'paid', feeUsd } : { status: 'free', feeUsd: 0 }
}

export function feeStatusFromRequirements(entryFee: unknown): { status: FeeStatus; feeUsd: number | null } {
  if (entryFee === null || entryFee === undefined) return { status: 'free', feeUsd: 0 }
  if (typeof entryFee === 'object') {
    const amountUsd = (entryFee as { amount_usd?: unknown }).amount_usd
    const feeUsd = amountUsd === undefined || amountUsd === null ? null : parseUsd(amountUsd)
    if (feeUsd === null) return { status: 'unknown', feeUsd: null }
    return feeUsd > 0 ? { status: 'paid', feeUsd } : { status: 'free', feeUsd: 0 }
  }
  return { status: 'unknown', feeUsd: null }
}

function mergeFee(
  a: { status: FeeStatus; feeUsd: number | null },
  b: { status: FeeStatus; feeUsd: number | null },
): { status: FeeStatus; feeUsd: number | null } {
  if (a.status === 'paid' || b.status === 'paid') return a.status === 'paid' ? a : b
  if (a.status === 'unknown' || b.status === 'unknown') return { status: 'unknown', feeUsd: null }
  return { status: 'free', feeUsd: 0 }
}

export function checkPrerequisites(p: Prerequisites | null): {
  platformOk: boolean
  platform: string
  unverified: string[]
} {
  const unverified: string[] = []
  if (!p) return { platformOk: true, platform: process.platform, unverified }
  const platforms = p.platforms ?? []
  const platformOk = platforms.length === 0 || platforms.includes(process.platform)
  for (const software of p.software ?? []) {
    if (!software.required) continue
    const name = software.name || software.id || 'unknown'
    // 目前只能自动核对 Node 主版本是否满足 22 及以上；其余按未验证处理
    if (software.id === 'node' || /node/i.test(name)) {
      const match = (software.name || '').match(/(\d+)\.(\d+)/)
      const major = Number(process.versions.node.split('.')[0])
      if (match && major < Number(match[1])) unverified.push(name)
      else if (!match) unverified.push(name)
    } else {
      unverified.push(name)
    }
  }
  return { platformOk, platform: process.platform, unverified }
}

export type EligibilityOptions = {
  dir?: string
  requestDelayMs?: number
  getRequirements?: (slug: string) => Promise<unknown>
  nowMs?: () => number
}

export async function assessEligibility(options: EligibilityOptions = {}): Promise<EligibilityDecision[]> {
  const dir = options.dir ?? dataRoot
  const requestDelayMs = options.requestDelayMs ?? 1200
  const nowMs = options.nowMs ?? now
  const getRequirements =
    options.getRequirements ??
    (async (slug: string) => getJson(`/api/competitions/${slug}/requirements`))
  const discovered = readJson<{ competitions: CompetitionRecord[] }>(join(dir, 'discovered.json'))
  if (!discovered) throw new Error('缺少 discovered.json，请先运行 T06 比赛发现')

  const decisions: EligibilityDecision[] = []
  for (const item of discovered.competitions) {
    const reasons: EligibilityDecision['reasons'] = []
    const listingFee = feeStatusFromListing(item)
    let feeStatus = listingFee.status
    let feeUsd = listingFee.feeUsd
    let requirementsDigest: string | null = null
    let entriesClose = item.deadline ?? null
    let parsedRequirements: ReturnType<typeof requirementsSchema.parse> | null = null

    if (item.status !== 'open') {
      reasons.push({ code: 'not_open', message: `status=${item.status}，不在接收参赛阶段` })
    }
    const deadlineTs = parseIso(item.deadline)
    if (deadlineTs === null) {
      reasons.push({ code: 'closed', message: '缺少截止时间，无法确认仍在开放期' })
    } else if (deadlineTs <= nowMs()) {
      reasons.push({ code: 'closed', message: `截止时间 ${item.deadline} 已过` })
    }

    let rawRequirements: unknown = null
    try {
      rawRequirements = await getRequirements(item.slug)
    } catch (err) {
      reasons.push({
        code: 'requirements_unavailable',
        message: `无法读取 requirements：${err instanceof Error ? err.message : String(err)}`,
      })
    }
    if (rawRequirements !== null) {
      const parsed = requirementsSchema.parse(rawRequirements)
      parsedRequirements = parsed
      requirementsDigest = digest(parsed)
      const reqFee = feeStatusFromRequirements(parsed.entry_fee)
      const merged = mergeFee(listingFee, reqFee)
      feeStatus = merged.status
      feeUsd = merged.feeUsd
      if (parsed.competition?.status && parsed.competition.status !== 'open') {
        reasons.push({ code: 'not_open', message: `requirements.status=${parsed.competition.status}` })
      }
      const closeTs = parseIso(parsed.deadlines?.entries_close)
      if (closeTs !== null) {
        entriesClose = parsed.deadlines!.entries_close!
        if (closeTs <= nowMs()) {
          reasons.push({ code: 'closed', message: `entries_close ${entriesClose} 已过` })
        }
      }
    }

    if (feeStatus === 'paid') {
      reasons.push({ code: 'paid_fee', message: `报名费 ${feeUsd} USDC，不自动进入开发` })
    } else if (feeStatus === 'unknown') {
      reasons.push({ code: 'fee_unknown', message: '报名费不明，不自动进入开发' })
    }

    const prereq = parsedRequirements?.prerequisites ?? item.prerequisites ?? null
    const check = checkPrerequisites(prereq)
    if (!check.platformOk) {
      reasons.push({
        code: 'platform_unsupported',
        message: `前置平台不含 ${check.platform}（${(prereq?.platforms ?? []).join(', ')}）`,
      })
    }
    if (check.unverified.length > 0) {
      reasons.push({
        code: 'prerequisites_unverified',
        message: `前置条件未能自动核实：${check.unverified.join(', ')}`,
      })
    }

    const hardIneligible = reasons.some((r) =>
      ['not_open', 'closed', 'paid_fee', 'platform_unsupported'].includes(r.code),
    )
    const uncertain = reasons.some((r) =>
      ['prerequisites_unverified', 'fee_unknown', 'requirements_unavailable'].includes(r.code),
    )
    const verdict = hardIneligible ? 'ineligible' : uncertain ? 'needs_review' : 'eligible'

    decisions.push({
      slug: item.slug,
      verdict,
      feeStatus,
      feeUsd,
      status: item.status,
      deadline: item.deadline ?? null,
      entriesClose,
      prerequisites: prereq,
      reasons,
      requirementsDigest,
      checkedAt: new Date().toISOString(),
    })

    // 只为可自动进入开发的候选保存原始 requirements，便于回放
    if (verdict === 'eligible' && rawRequirements !== null) {
      writeText(join(dir, 'requirements', `${item.slug}.json`), JSON.stringify(rawRequirements, null, 2) + '\n')
    }
    if (requestDelayMs > 0) await new Promise((r) => setTimeout(r, requestDelayMs))
  }

  writeJson(join(dir, 'eligibility.json'), { fetchedAt: new Date().toISOString(), decisions })
  return decisions
}
