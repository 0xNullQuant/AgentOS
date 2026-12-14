import { join } from 'node:path'
import { getJsonWithHeaders, sleep } from './http.ts'
import { competitionListSchema, type CompetitionItem, type CompetitionRecord } from './types.ts'
import { dataRoot, readJson, writeJson } from './store.ts'

const MAX_PAGES = 20
const MAX_SNIPPET = 2000

export type DiscoverResult = {
  fetchedAt: string
  status: string
  pages: number
  count: number
  seen: number
  newSeen: number
  nextCursor: string | null
  boardStale: boolean
  stalePages: number[]
  competitions: CompetitionRecord[]
}

export type SeenIndex = Record<string, { firstSeenAt: string; lastSeenAt: string; times: number }>

function snippet(text: string | undefined | null): string {
  if (!text) return ''
  return text.length > MAX_SNIPPET ? text.slice(0, MAX_SNIPPET) + '…' : text
}

function normalize(item: CompetitionItem): CompetitionRecord {
  return {
    slug: item.slug,
    id: item.id,
    title: item.title,
    status: item.status,
    url: item.url,
    category: item.category,
    skills: item.skills ?? [],
    harnessKind: item.harnessKind,
    deadline: item.deadline ?? null,
    publishedAt: item.publishedAt ?? null,
    entryFeeUsd: item.entryFeeUsd ?? null,
    entryFeesUsd: item.entryFeesUsd ?? null,
    rewardAmount: item.rewardAmount,
    paidPlaces: item.paidPlaces,
    description: snippet(item.summary || item.description),
    prerequisites: item.prerequisites ?? null,
    close: item.close ?? null,
    resolution: {
      method: item.resolution?.method,
      summary: snippet(item.resolution?.summary),
      criteriaCount: item.resolution?.criteria?.length ?? 0,
    },
  }
}

export type DiscoverOptions = {
  dir?: string
  status?: string
  limit?: number
  requestDelayMs?: number
  fetchPage?: (cursor: string | null) => Promise<unknown>
}

type PageResult = { body: unknown; stale: boolean }

function asPageResult(raw: unknown): PageResult {
  if (
    raw &&
    typeof raw === 'object' &&
    'body' in raw &&
    'stale' in raw &&
    typeof (raw as { stale?: unknown }).stale === 'boolean'
  ) {
    return raw as PageResult
  }
  return { body: raw, stale: false }
}

export async function discoverCompetitions(options: DiscoverOptions = {}): Promise<DiscoverResult> {
  const dir = options.dir ?? dataRoot
  const status = options.status ?? 'open'
  const limit = options.limit ?? 100
  const requestDelayMs = options.requestDelayMs ?? 1200
  const fetchPage =
    options.fetchPage ??
    (async (cursor: string | null) => {
      const query = new URLSearchParams({ status, limit: String(limit) })
      if (cursor) query.set('cursor', cursor)
      const { data, headers } = await getJsonWithHeaders(`/api/competitions?${query.toString()}`)
      return { body: data, stale: headers.get('x-board-stale') === '1' }
    })

  const bySlug = new Map<string, CompetitionRecord>()
  const seen = readJson<SeenIndex>(join(dir, 'seen.json')) ?? {}
  const now = new Date().toISOString()
  let cursor: string | null = null
  let pages = 0
  const visited = new Set<string>()
  const stalePages: number[] = []

  while (pages < MAX_PAGES) {
    // http 层已按 Retry-After 重试；仍失败则直接抛出，保留已有数据不覆盖
    const raw = await fetchPage(cursor)
    const pageResult = asPageResult(raw)
    pages += 1
    if (pageResult.stale) stalePages.push(pages)
    const page = competitionListSchema.parse(pageResult.body)
    for (const item of page.items) {
      if (!bySlug.has(item.slug)) bySlug.set(item.slug, normalize(item))
      if (seen[item.slug]) {
        seen[item.slug].lastSeenAt = now
        seen[item.slug].times += 1
      } else {
        seen[item.slug] = { firstSeenAt: now, lastSeenAt: now, times: 1 }
      }
    }
    const next = page.next_cursor ?? null
    if (!next) {
      cursor = null
      break
    }
    if (visited.has(next)) {
      cursor = null
      break
    }
    visited.add(next)
    cursor = next
    if (requestDelayMs > 0) await sleep(requestDelayMs)
  }

  const previous = readJson<DiscoverResult>(join(dir, 'discovered.json'))
  const previousSlugs = new Set((previous?.competitions ?? []).map((c) => c.slug))
  const competitions = [...bySlug.values()].sort((a, b) => a.slug.localeCompare(b.slug))
  const result: DiscoverResult = {
    fetchedAt: now,
    status,
    pages,
    count: competitions.length,
    seen: Object.keys(seen).length,
    newSeen: competitions.filter((c) => !previousSlugs.has(c.slug)).length,
    nextCursor: cursor,
    boardStale: stalePages.length > 0,
    stalePages,
    competitions,
  }
  writeJson(join(dir, 'discovered.json'), result)
  writeJson(join(dir, 'seen.json'), seen)
  return result
}
