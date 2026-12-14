import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { isIsoWithZone } from '@agentos/shared'
import { assertRulesReady, type RulesSnapshot } from '../../../src/makefun/rules.ts'
import { discoveredDigest } from '../../../src/makefun/eligibility.ts'
import { discoverCompetitions } from '../../../src/makefun/discover.ts'
import { assessEligibility } from '../../../src/makefun/eligibility.ts'
import { readJson } from '../../../src/makefun/store.ts'
import type { CompetitionRecord, EligibilityDecision } from '../../../src/makefun/types.ts'

export type TaskGateErrorCode =
  | 'RULES_NOT_APPROVED'
  | 'STALE_PLATFORM_DATA'
  | 'COMPETITION_NOT_FOUND'
  | 'ELIGIBILITY_MISSING'
  | 'NOT_ELIGIBLE'
  | 'COMPETITION_NOT_OPEN'
  | 'COMPETITION_CLOSED'
  | 'FEE_NOT_FREE'
  | 'DATA_INVALID'

export class TaskGateError extends Error {
  code: TaskGateErrorCode
  constructor(code: TaskGateErrorCode, message: string) {
    super(message)
    this.name = 'TaskGateError'
    this.code = code
  }
}

type DiscoveredFile = { fetchedAt?: string; boardStale?: boolean; competitions?: CompetitionRecord[] }
type EligibilityFile = { fetchedAt?: string; sourceDigest?: string; decisions?: EligibilityDecision[] }

export type RefreshContext = { dataDir: string; attempt: number }
export type RefreshResult = { boardStale: boolean; fetchedAt?: string }

export type TaskGateOptions = {
  dataDir?: string
  now?: Date
  maxDiscoveryAgeMs?: number
  maxRefreshAttempts?: number
  refreshDelayMs?: number
  refresh?: (ctx: RefreshContext) => Promise<RefreshResult>
}

export type GateResult = {
  slug: string
  title: string
  record: CompetitionRecord
  decision: EligibilityDecision
  rules: RulesSnapshot
  dataFetchedAt: string
  eligibilityFetchedAt: string
  refreshAttempts: number
}

function isoNow(now: Date): string {
  return now.toISOString()
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms))
}

function stateFiles(dataDir: string): { discovered: DiscoveredFile | null; eligibility: EligibilityFile | null } {
  return {
    discovered: readJson<DiscoveredFile>(join(dataDir, 'discovered.json')),
    eligibility: readJson<EligibilityFile>(join(dataDir, 'eligibility.json')),
  }
}

function freshness(
  state: { discovered: DiscoveredFile | null; eligibility: EligibilityFile | null },
  nowMs: number,
  maxAgeMs: number,
): { fresh: boolean; reason: string | null } {
  const { discovered, eligibility } = state
  if (!discovered || !Array.isArray(discovered.competitions)) {
    return { fresh: false, reason: '缺少有效 discovered.json' }
  }
  if (discovered.boardStale !== false) {
    return { fresh: false, reason: '发现数据带有 X-Board-Stale 或缺少确认标记' }
  }
  if (!isIsoWithZone(discovered.fetchedAt)) {
    return { fresh: false, reason: 'discovered.fetchedAt 缺失或格式无效' }
  }
  const fetchedMs = Date.parse(discovered.fetchedAt)
  if (fetchedMs - nowMs > 60_000 || nowMs - fetchedMs > maxAgeMs) {
    return { fresh: false, reason: '发现数据已超过有效期' }
  }
  if (!eligibility || !Array.isArray(eligibility.decisions)) {
    return { fresh: false, reason: '缺少有效 eligibility.json' }
  }
  if (eligibility.sourceDigest !== discoveredDigest(discovered.competitions)) {
    return { fresh: false, reason: '资格判定与当前发现数据摘要不一致' }
  }
  return { fresh: true, reason: null }
}

async function defaultRefresh(ctx: RefreshContext): Promise<RefreshResult> {
  const result = await discoverCompetitions({
    dir: ctx.dataDir,
    status: 'open',
    limit: 100,
    requestDelayMs: 1200,
  })
  if (!result.boardStale) {
    const eligibility = readJson<EligibilityFile>(join(ctx.dataDir, 'eligibility.json'))
    if (!eligibility || eligibility.sourceDigest !== discoveredDigest(result.competitions)) {
      await assessEligibility({ dir: ctx.dataDir, requestDelayMs: 1200 })
    }
  }
  return { boardStale: result.boardStale, fetchedAt: result.fetchedAt }
}

function requirementsFree(dataDir: string, slug: string, nowMs: number): void {
  const file = join(dataDir, 'requirements', `${slug}.json`)
  if (!existsSync(file)) throw new TaskGateError('DATA_INVALID', '缺少该赛事 requirements 原始快照')
  let raw: Record<string, unknown>
  try {
    raw = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
  } catch {
    throw new TaskGateError('DATA_INVALID', 'requirements 快照无法解析')
  }
  const competition = raw.competition as { slug?: string; status?: string } | undefined
  if (!competition || competition.slug !== slug) {
    throw new TaskGateError('DATA_INVALID', 'requirements 快照与赛事 slug 不一致')
  }
  const fee = raw.entry_fee
  if (fee !== null) {
    const amount = typeof fee === 'object' && fee ? Number((fee as { amount_usd?: unknown }).amount_usd) : Number.NaN
    if (!Number.isFinite(amount) || amount !== 0) {
      throw new TaskGateError('FEE_NOT_FREE', 'requirements 显示赛事非免费，禁止启动任务')
    }
  }
  const deadlines = raw.deadlines as { entries_close?: unknown; close?: { state?: string; deadline?: unknown } } | undefined
  if (deadlines && deadlines.entries_close !== null && deadlines.entries_close !== undefined) {
    if (!isIsoWithZone(deadlines.entries_close) || Date.parse(deadlines.entries_close) <= nowMs) {
      throw new TaskGateError('COMPETITION_CLOSED', 'requirements 截止时间已过或无效')
    }
  }
  if (deadlines?.close && deadlines.close.state && deadlines.close.state !== 'open') {
    throw new TaskGateError('COMPETITION_NOT_OPEN', `配额的 close.state=${deadlines.close.state}，暂不接收`)
  }
}

export async function verifyCompetitionForTask(
  slug: string,
  options: TaskGateOptions = {},
): Promise<GateResult> {
  if (!slug || /[/\\]/.test(slug) || slug === '.' || slug === '..') {
    throw new TaskGateError('DATA_INVALID', '非法赛事 slug')
  }
  const dataDir = options.dataDir ?? resolve(import.meta.dirname, '../../../data/makefun')
  const now = options.now ?? new Date()
  const nowMs = now.getTime()
  const maxAgeMs = options.maxDiscoveryAgeMs ?? 15 * 60_000
  const maxAttempts = options.maxRefreshAttempts ?? 3
  const delayMs = options.refreshDelayMs ?? 5000
  const refresh = options.refresh ?? defaultRefresh
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1) throw new Error('maxRefreshAttempts must be >= 1')

  let rules: RulesSnapshot
  try {
    rules = assertRulesReady(join(dataDir, 'rules'))
  } catch (err) {
    throw new TaskGateError('RULES_NOT_APPROVED', err instanceof Error ? err.message : String(err))
  }

  let state = stateFiles(dataDir)
  let check = freshness(state, nowMs, maxAgeMs)
  let refreshAttempts = 0
  while (!check.fresh && refreshAttempts < maxAttempts) {
    refreshAttempts += 1
    if (refreshAttempts > 1 && delayMs > 0) await sleep(delayMs)
    await refresh({ dataDir, attempt: refreshAttempts })
    state = stateFiles(dataDir)
    check = freshness(state, nowMs, maxAgeMs)
  }
  if (!check.fresh) {
    throw new TaskGateError(
      'STALE_PLATFORM_DATA',
      `平台数据未经确认（${check.reason}），已执行 ${refreshAttempts} 次有界刷新`,
    )
  }

  const competitions = state.discovered!.competitions!
  const decisionList = state.eligibility!.decisions!
  const record = competitions.find((c) => c.slug === slug)
  if (!record) throw new TaskGateError('COMPETITION_NOT_FOUND', '发现数据中不存在该赛事')
  const decision = decisionList.find((d) => d.slug === slug)
  if (!decision) throw new TaskGateError('ELIGIBILITY_MISSING', '缺少该赛事的资格判定')
  if (decision.verdict !== 'eligible') {
    throw new TaskGateError(
      'NOT_ELIGIBLE',
      `资格判定为 ${decision.verdict}：${decision.reasons.map((r) => r.message).join('；')}`,
    )
  }
  if (record.status !== 'open' || decision.status !== 'open') {
    throw new TaskGateError('COMPETITION_NOT_OPEN', `赛事状态不是 open（${record.status}/${decision.status}）`)
  }
  if (decision.feeStatus !== 'free' || (record.entryFeeUsd !== null && record.entryFeeUsd !== '0' && record.entryFeeUsd !== '0.00')) {
    throw new TaskGateError('FEE_NOT_FREE', '赛事并非免费，禁止启动任务')
  }
  if (!isIsoWithZone(record.publishedAt)) {
    throw new TaskGateError('DATA_INVALID', 'publishedAt 缺失或格式无效')
  }
  if (Date.parse(record.publishedAt) > nowMs) {
    throw new TaskGateError('COMPETITION_NOT_OPEN', `publishedAt ${record.publishedAt} 尚未到达`)
  }
  if (decision.entriesClose !== null) {
    if (!isIsoWithZone(decision.entriesClose)) {
      throw new TaskGateError('DATA_INVALID', '截止时间格式无效')
    }
    if (Date.parse(decision.entriesClose) <= nowMs) {
      throw new TaskGateError('COMPETITION_CLOSED', `截止时间 ${decision.entriesClose} 已过`)
    }
  } else if (record.close?.state !== 'open') {
    throw new TaskGateError('COMPETITION_NOT_OPEN', '无截止时间的配额赛事未处于 open 状态')
  }
  if (!decision.requirementsDigest) {
    throw new TaskGateError('DATA_INVALID', '资格判定缺少 requirements 摘要')
  }
  requirementsFree(dataDir, slug, nowMs)

  return {
    slug,
    title: record.title,
    record,
    decision,
    rules,
    dataFetchedAt: state.discovered!.fetchedAt!,
    eligibilityFetchedAt: state.eligibility!.fetchedAt ?? isoNow(now),
    refreshAttempts,
  }
}
