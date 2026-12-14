import { join } from 'node:path'
import { dataRoot, readJson } from './store.ts'
import { approveRules, assertRulesReady, snapshotRules, type RulesSnapshot } from './rules.ts'
import { discoverCompetitions, type DiscoverResult } from './discover.ts'
import { assessEligibility, discoveredDigest } from './eligibility.ts'
import { selectCompetitions } from './selection.ts'
import type { CompetitionRecord, EligibilityDecision } from './types.ts'

function usage(): never {
  console.error(
    '用法：node src/makefun/cli.ts <snapshot|approve|discover|eligibility|select|run|status> [--limit N] [--queue N] [--no-delay]',
  )
  process.exit(2)
}

function argValue(name: string): string | undefined {
  const i = process.argv.indexOf(name)
  return i >= 0 ? process.argv[i + 1] : undefined
}

function hasFlag(name: string): boolean {
  return process.argv.includes(name)
}

async function main() {
  const cmd = process.argv[2] ?? usage()
  const limit = argValue('--limit')
  const queue = argValue('--queue')
  const delay = hasFlag('--no-delay') ? 0 : 1200
  switch (cmd) {
    case 'snapshot': {
      const snapshot = await snapshotRules()
      console.log(JSON.stringify(snapshot, null, 2))
      if (snapshot.needsReview) process.exitCode = 2
      break
    }
    case 'approve': {
      const snapshot = approveRules()
      console.log(JSON.stringify({ version: snapshot.version, approvedAt: snapshot.approvedAt, needsReview: snapshot.needsReview }, null, 2))
      break
    }
    case 'discover': {
      assertRulesReady()
      const result = await discoverCompetitions({
        limit: limit ? Number.parseInt(limit, 10) : 100,
        requestDelayMs: delay,
      })
      console.log(
        JSON.stringify(
          {
            fetchedAt: result.fetchedAt,
            status: result.status,
            pages: result.pages,
            count: result.count,
            seen: result.seen,
            newSeen: result.newSeen,
            boardStale: result.boardStale,
            stalePages: result.stalePages,
          },
          null,
          2,
        ),
      )
      break
    }
    case 'eligibility': {
      assertRulesReady()
      const decisions = await assessEligibility({ requestDelayMs: delay })
      const reasonCounts: Record<string, number> = {}
      for (const d of decisions) {
        for (const code of new Set(d.reasons.map((r) => r.code))) {
          reasonCounts[code] = (reasonCounts[code] ?? 0) + 1
        }
      }
      const summary = {
        eligible: decisions.filter((d) => d.verdict === 'eligible').length,
        ineligible: decisions.filter((d) => d.verdict === 'ineligible').length,
        needs_review: decisions.filter((d) => d.verdict === 'needs_review').length,
        reasonCounts,
      }
      console.log(JSON.stringify(summary, null, 2))
      break
    }
    case 'select': {
      assertRulesReady()
      const result = selectCompetitions({ queueLimit: queue ? Number.parseInt(queue, 10) : 5 })
      console.log(
        JSON.stringify(
          {
            candidates: result.candidates.length,
            selected: result.selected,
            beyondQueueLimit: result.beyondQueueLimit.length,
            skipped: result.skipped.length,
          },
          null,
          2,
        ),
      )
      break
    }
    case 'run': {
      await snapshotRules()
      assertRulesReady()
      await discoverCompetitions({
        limit: limit ? Number.parseInt(limit, 10) : 100,
        requestDelayMs: delay,
      })
      await assessEligibility({ requestDelayMs: delay })
      selectCompetitions({ queueLimit: queue ? Number.parseInt(queue, 10) : 5 })
      console.log('P1 流水线完成：snapshot → discover → eligibility → select')
      break
    }
    case 'status': {
      const discovered = readJson<{ fetchedAt?: string; count?: number; competitions?: CompetitionRecord[]; boardStale?: boolean }>(
        join(dataRoot, 'discovered.json'),
      )
      const eligibility = readJson<{ fetchedAt?: string; sourceDigest?: string; decisions?: EligibilityDecision[] }>(
        join(dataRoot, 'eligibility.json'),
      )
      const queue = readJson<{ fetchedAt?: string; sourceDigest?: string; candidates?: unknown[]; selected?: string[]; skipped?: unknown[]; beyondQueueLimit?: unknown[] }>(
        join(dataRoot, 'queue.json'),
      )
      const snapshot = readJson<RulesSnapshot>(join(dataRoot, 'rules', 'snapshot.json'))
      let rulesReady = false
      let rulesError: string | null = null
      try {
        assertRulesReady()
        rulesReady = true
      } catch (err) {
        rulesError = err instanceof Error ? err.message : String(err)
      }
      const currentDigest = discovered?.competitions ? discoveredDigest(discovered.competitions) : null
      console.log(
        JSON.stringify(
          {
            rules: snapshot
              ? {
                  version: snapshot.version,
                  needsReview: snapshot.needsReview,
                  integrityOk: snapshot.integrityOk,
                  approvedVersion: snapshot.approvedVersion ?? null,
                  ready: rulesReady,
                  error: rulesError,
                }
              : null,
            discovered: discovered
              ? {
                  count: discovered.count ?? discovered.competitions?.length ?? null,
                  fetchedAt: discovered.fetchedAt ?? null,
                  boardStale: discovered.boardStale ?? null,
                }
              : null,
            eligibility: eligibility
              ? {
                  decisions: eligibility.decisions?.length ?? null,
                  fetchedAt: eligibility.fetchedAt ?? null,
                  stale: !currentDigest || eligibility.sourceDigest !== currentDigest,
                }
              : null,
            queue: queue
              ? {
                  candidates: queue.candidates?.length ?? null,
                  selected: queue.selected?.length ?? null,
                  beyondQueueLimit: queue.beyondQueueLimit?.length ?? null,
                  skipped: queue.skipped?.length ?? null,
                  fetchedAt: queue.fetchedAt ?? null,
                  stale: !currentDigest || queue.sourceDigest !== currentDigest,
                }
              : null,
          },
          null,
          2,
        ),
      )
      break
    }
    default:
      usage()
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err))
  process.exitCode = 1
})
