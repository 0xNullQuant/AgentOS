import { createHash } from 'node:crypto'
import { readdirSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { getJson } from './http.ts'
import { dataRoot, readJson, writeJson, writeText } from './store.ts'
import {
  parseUsd,
  requirementsSchema,
  type CloseInfo,
  type CompetitionRecord,
  type EligibilityDecision,
  type EligibilityReason,
  type FeeStatus,
  type Prerequisites,
} from './types.ts'

function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

export function discoveredDigest(competitions: CompetitionRecord[]): string {
  const canonical = [...competitions].sort((a, b) => a.slug.localeCompare(b.slug))
  return digest(canonical)
}

function now(): number {
  return Date.now()
}

const isoWithZone = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/

// 平台时间均为 ISO 8601；缺少时区的时间不按本地时区猜测
function parseIso(value: unknown): number | null {
  if (typeof value !== 'string' || !isoWithZone.test(value)) return null
  const t = Date.parse(value)
  return Number.isFinite(t) ? t : null
}

export function feeStatusFromListing(item: CompetitionRecord): { status: FeeStatus; feeUsd: number | null } {
  if (item.entryFeeUsd === null) return { status: 'free', feeUsd: 0 }
  if (item.entryFeeUsd === undefined) return { status: 'unknown', feeUsd: null }
  const feeUsd = parseUsd(item.entryFeeUsd)
  if (feeUsd === null) return { status: 'unknown', feeUsd: null }
  return feeUsd > 0 ? { status: 'paid', feeUsd } : { status: 'free', feeUsd: 0 }
}

export function feeStatusFromRequirements(entryFee: unknown): { status: FeeStatus; feeUsd: number | null } {
  if (entryFee === null) return { status: 'free', feeUsd: 0 }
  if (entryFee === undefined) return { status: 'unknown', feeUsd: null }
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

export type PrerequisiteCheck = {
  platformProblems: string[]
  unverified: string[]
  platform: string
  nodeVersion: string
}

function nodeSatisfies(currentVersion: string, requiredText: string): boolean | null {
  const current = currentVersion.match(/^(\d+)\.(\d+)/)
  const required = requiredText.match(/(\d+)\.(\d+)/)
  if (!current || !required) return null
  const curMajor = Number(current[1])
  const curMinor = Number(current[2])
  const reqMajor = Number(required[1])
  const reqMinor = Number(required[2])
  return curMajor > reqMajor || (curMajor === reqMajor && curMinor >= reqMinor)
}

export function checkPrerequisites(
  p: Prerequisites | null,
  options: { platform?: string; nodeVersion?: string } = {},
): PrerequisiteCheck {
  const platform = options.platform ?? process.platform
  const nodeVersion = options.nodeVersion ?? process.versions.node
  const platformProblems: string[] = []
  const unverified: string[] = []
  if (!p) return { platformProblems, unverified, platform, nodeVersion }

  const platforms = p.platforms ?? []
  if (platforms.length > 0 && !platforms.includes(platform)) {
    platformProblems.push(`前置平台不含 ${platform}（${platforms.join(', ')}）`)
  }

  const checkList = (items: NonNullable<Prerequisites['software']> | undefined, kind: 'software' | 'accounts' | 'mcp') => {
    for (const item of items ?? []) {
      if (!item.required) continue
      const name = item.name || item.id || 'unknown'
      const itemPlatforms = item.platforms ?? []
      if (itemPlatforms.length > 0 && !itemPlatforms.includes(platform)) {
        platformProblems.push(`${name} 不支持 ${platform}（${itemPlatforms.join(', ')}）`)
        continue
      }
      if (kind === 'accounts') {
        unverified.push(`账号：${name}`)
      } else if (kind === 'mcp') {
        unverified.push(`MCP：${name}`)
      } else if (item.id === 'node' || /\bnode(?:\.js)?\b/i.test(name)) {
        const ok = nodeSatisfies(nodeVersion, item.version || item.name || '')
        if (ok !== true) unverified.push(`${name}（本机 Node ${nodeVersion}）`)
      } else {
        unverified.push(`软件：${name}`)
      }
    }
  }

  checkList(p.software, 'software')
  checkList(p.accounts, 'accounts')
  checkList(p.mcp, 'mcp')
  checkList(p.mcp_servers, 'mcp')
  checkList(p.mcpServers, 'mcp')
  return { platformProblems, unverified, platform, nodeVersion }
}

function mergePrerequisites(listing: Prerequisites | null, requirements: Prerequisites | null): Prerequisites | null {
  if (!listing && !requirements) return null
  return {
    ...(listing ?? {}),
    ...(requirements ?? {}),
    platforms: requirements?.platforms ?? listing?.platforms,
    software: requirements?.software ?? listing?.software,
    accounts: requirements?.accounts ?? listing?.accounts,
    mcp: requirements?.mcp ?? listing?.mcp,
    mcp_servers: requirements?.mcp_servers ?? listing?.mcp_servers,
    mcpServers: requirements?.mcpServers ?? listing?.mcpServers,
  }
}

type ParsedCloseDeadline =
  | { kind: 'absent' }
  | { kind: 'none' }
  | { kind: 'at'; iso: string; ts: number }
  | { kind: 'unknown' }

function parseCloseDeadline(close: CloseInfo | null | undefined): ParsedCloseDeadline {
  if (!close) return { kind: 'absent' }
  const raw = close.deadline
  if (raw === 'none') return { kind: 'none' }
  if (typeof raw === 'string' && raw !== 'at') {
    const ts = parseIso(raw)
    return ts === null ? { kind: 'unknown' } : { kind: 'at', iso: raw, ts }
  }
  if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>
    if (obj.kind === 'none' || obj.type === 'none' || obj.state === 'none') return { kind: 'none' }
    for (const key of ['at', 'time', 'timestamp', 'deadline']) {
      const value = obj[key]
      const ts = parseIso(value)
      if (ts !== null) return { kind: 'at', iso: value as string, ts }
    }
    return { kind: 'unknown' }
  }
  for (const key of ['at', 'deadline_at', 'deadlineAt'] as const) {
    const value = (close as Record<string, unknown>)[key]
    const ts = parseIso(value)
    if (ts !== null) return { kind: 'at', iso: value as string, ts }
  }
  if (raw === 'at') return { kind: 'unknown' }
  return raw === undefined || raw === null ? { kind: 'unknown' } : { kind: 'unknown' }
}

export type EligibilityOptions = {
  dir?: string
  requestDelayMs?: number
  getRequirements?: (slug: string) => Promise<unknown>
  nowMs?: () => number
}

type DiscoveredFile = { fetchedAt?: string; competitions: CompetitionRecord[] }

export async function assessEligibility(options: EligibilityOptions = {}): Promise<EligibilityDecision[]> {
  const dir = options.dir ?? dataRoot
  const requestDelayMs = options.requestDelayMs ?? 1200
  const nowMs = options.nowMs ?? now
  const getRequirements =
    options.getRequirements ??
    (async (slug: string) => getJson(`/api/competitions/${slug}/requirements`))
  const discovered = readJson<DiscoveredFile>(join(dir, 'discovered.json'))
  if (!discovered || !Array.isArray(discovered.competitions)) {
    throw new Error('缺少 discovered.json，请先运行 T06 比赛发现')
  }
  if (new Set(discovered.competitions.map((c) => c.slug)).size !== discovered.competitions.length) {
    throw new Error('discovered.json 存在重复 slug，拒绝生成资格判定')
  }

  const decisions: EligibilityDecision[] = []
  for (const item of discovered.competitions) {
    const reasons: EligibilityReason[] = []
    const addReason = (code: EligibilityReason['code'], message: string) => {
      const existing = reasons.find((r) => r.code === code)
      if (existing) {
        if (!existing.message.includes(message)) existing.message += `；${message}`
      } else {
        reasons.push({ code, message })
      }
    }

    const listingFee = feeStatusFromListing(item)
    let feeStatus = listingFee.status
    let feeUsd = listingFee.feeUsd
    let requirementsDigest: string | null = null
    let entriesClose: string | null = null
    let parsedRequirements: ReturnType<typeof requirementsSchema.parse> | null = null
    let closeState: string | null = null

    if (item.status !== 'open') {
      addReason('not_open', `status=${item.status}，不在发布状态`)
    }
    const publishedTs = parseIso(item.publishedAt)
    if (!item.publishedAt || publishedTs === null) {
      addReason('open_time_unknown', `publishedAt 缺失或格式无效（${item.publishedAt ?? 'null'}）`)
    } else if (publishedTs > nowMs()) {
      addReason('not_yet_open', `publishedAt ${item.publishedAt} 尚未到达`)
    }

    let rawRequirements: unknown = null
    try {
      rawRequirements = await getRequirements(item.slug)
    } catch (err) {
      addReason(
        'requirements_unavailable',
        `无法读取 requirements：${err instanceof Error ? err.message : String(err)}`,
      )
    }
    if (rawRequirements !== null) {
      const safe = requirementsSchema.safeParse(rawRequirements)
      if (!safe.success) {
        addReason('requirements_invalid', 'requirements 响应结构异常，未按有效数据处理')
      } else if (safe.data.competition.slug !== item.slug) {
        addReason(
          'requirements_invalid',
          `requirements.slug=${safe.data.competition.slug} 与请求 ${item.slug} 不一致`,
        )
      } else if (!('entry_fee' in safe.data) || !('deadlines' in safe.data)) {
        addReason('requirements_invalid', 'requirements 缺少 entry_fee 或 deadlines 字段')
      } else {
        const parsed = safe.data
        parsedRequirements = parsed
        requirementsDigest = digest(parsed)
        const reqFee = feeStatusFromRequirements(parsed.entry_fee)
        const merged = mergeFee(listingFee, reqFee)
        feeStatus = merged.status
        feeUsd = merged.feeUsd
        if (parsed.competition.status !== 'open') {
          addReason('not_open', `requirements.status=${parsed.competition.status}`)
        }
      }
    }

    const closeInfo = parsedRequirements?.deadlines?.close ?? item.close ?? null
    const closeOnly =
      Boolean(closeInfo) &&
      parsedRequirements?.deadlines !== undefined &&
      'entries_close' in parsedRequirements.deadlines &&
      parsedRequirements.deadlines.entries_close === null
    let closeOpenEnded = false
    const deadlineCandidates: { iso: string; ts: number }[] = []
    if (closeInfo) {
      closeState = closeInfo.state ?? null
      if (closeInfo.state === 'closed') {
        addReason('closed', `名额/提前关闭（close.state=closed${closeInfo.reason ? `，${closeInfo.reason}` : ''}）`)
      } else if (closeInfo.state === 'checking') {
        addReason('not_open', 'close.state=checking（名额已满待检查，暂不接收）')
      } else if (closeInfo.state && closeInfo.state !== 'open') {
        addReason('not_open', `close.state=${closeInfo.state}，不在接收状态`)
      }
      const closeDeadline = parseCloseDeadline(closeInfo)
      if (closeDeadline.kind === 'at') {
        deadlineCandidates.push({ iso: closeDeadline.iso, ts: closeDeadline.ts })
        if (closeDeadline.ts <= nowMs()) {
          addReason('closed', `名额截止时间 ${closeDeadline.iso} 已过`)
        }
      } else if (closeDeadline.kind === 'none') {
        closeOpenEnded = true
      } else if (closeDeadline.kind === 'unknown') {
        addReason('open_time_unknown', 'close.deadline 无法解析为有效时间')
      }
    }

    if (parsedRequirements?.deadlines && 'entries_close' in parsedRequirements.deadlines) {
      const reqClose = parsedRequirements.deadlines.entries_close
      if (reqClose === null) {
        if (!closeInfo) addReason('open_time_unknown', 'deadlines.entries_close 为 null 且没有 close 信息')
      } else if (typeof reqClose === 'string') {
        const ts = parseIso(reqClose)
        if (ts === null) {
          addReason('open_time_unknown', `deadlines.entries_close 格式无效：${reqClose}`)
        } else {
          deadlineCandidates.push({ iso: reqClose, ts })
          if (ts <= nowMs()) addReason('closed', `entries_close ${reqClose} 已过`)
        }
      }
    }

    if (!closeOnly && !closeOpenEnded) {
      const listingDeadlineTs = parseIso(item.deadline)
      if (listingDeadlineTs === null) {
        if (!closeInfo && deadlineCandidates.length === 0) {
          addReason('closed', '缺少有效截止时间，无法确认仍在开放期')
        }
      } else if (listingDeadlineTs <= nowMs()) {
        deadlineCandidates.push({ iso: item.deadline as string, ts: listingDeadlineTs })
        addReason('closed', `截止时间 ${item.deadline} 已过`)
      } else {
        deadlineCandidates.push({ iso: item.deadline as string, ts: listingDeadlineTs })
      }
    }
    if (deadlineCandidates.length > 0) {
      deadlineCandidates.sort((a, b) => a.ts - b.ts)
      entriesClose = deadlineCandidates[0].iso
    } else if (closeOpenEnded) {
      entriesClose = null
    }

    if (feeStatus === 'paid') {
      addReason('paid_fee', `报名费 ${feeUsd} USDC，不自动进入开发`)
    } else if (feeStatus === 'unknown') {
      addReason('fee_unknown', '报名费不明，不自动进入开发')
    }

    const prereq = mergePrerequisites(item.prerequisites ?? null, parsedRequirements?.prerequisites ?? null)
    const check = checkPrerequisites(prereq)
    if (check.platformProblems.length > 0) {
      addReason('platform_unsupported', check.platformProblems.join('；'))
    }
    if (check.unverified.length > 0) {
      addReason('prerequisites_unverified', `前置条件未能自动核实：${check.unverified.join('、')}`)
    }

    const hardCodes = ['not_open', 'not_yet_open', 'closed', 'paid_fee', 'platform_unsupported']
    const uncertainCodes = [
      'prerequisites_unverified',
      'fee_unknown',
      'requirements_unavailable',
      'requirements_invalid',
      'open_time_unknown',
    ]
    const hardIneligible = reasons.some((r) => hardCodes.includes(r.code))
    const uncertain = reasons.some((r) => uncertainCodes.includes(r.code))
    const verdict = hardIneligible ? 'ineligible' : uncertain ? 'needs_review' : 'eligible'

    decisions.push({
      slug: item.slug,
      verdict,
      feeStatus,
      feeUsd,
      status: item.status,
      publishedAt: item.publishedAt ?? null,
      deadline: item.deadline ?? null,
      entriesClose,
      prerequisites: prereq,
      reasons,
      requirementsDigest,
      checkedAt: new Date(nowMs()).toISOString(),
    })

    // 只为可自动进入开发的候选保存原始 requirements，便于回放
    if (verdict === 'eligible' && rawRequirements !== null) {
      writeText(join(dir, 'requirements', `${item.slug}.json`), JSON.stringify(rawRequirements, null, 2) + '\n')
    }
    if (requestDelayMs > 0) await new Promise((r) => setTimeout(r, requestDelayMs))
  }

  // 清理已不再是 eligible 的旧 requirements 缓存，避免过期数据继续被引用
  const eligibleSlugs = new Set(decisions.filter((d) => d.verdict === 'eligible').map((d) => d.slug))
  const reqDir = join(dir, 'requirements')
  try {
    for (const file of readdirSync(reqDir)) {
      if (file.endsWith('.json') && !eligibleSlugs.has(file.slice(0, -5))) {
        unlinkSync(join(reqDir, file))
      }
    }
  } catch {
    // requirements 目录可能尚未创建
  }

  writeJson(join(dir, 'eligibility.json'), {
    fetchedAt: new Date(nowMs()).toISOString(),
    sourceFetchedAt: discovered.fetchedAt ?? null,
    sourceDigest: discoveredDigest(discovered.competitions),
    decisions,
  })
  return decisions
}
