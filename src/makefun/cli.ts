import { join } from 'node:path'
import { dataRoot, readJson } from './store.ts'
import { snapshotRules } from './rules.ts'
import { discoverCompetitions } from './discover.ts'
import { assessEligibility } from './eligibility.ts'
import { selectCompetitions } from './selection.ts'

function usage(): never {
  console.error(
    '用法：node src/makefun/cli.ts <snapshot|discover|eligibility|select|run|status> [--limit N] [--queue N] [--no-delay]',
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
    case 'discover': {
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
          },
          null,
          2,
        ),
      )
      break
    }
    case 'eligibility': {
      const decisions = await assessEligibility({ requestDelayMs: delay })
      const summary = {
        eligible: decisions.filter((d) => d.verdict === 'eligible').length,
        ineligible: decisions.filter((d) => d.verdict === 'ineligible').length,
        needs_review: decisions.filter((d) => d.verdict === 'needs_review').length,
      }
      console.log(JSON.stringify(summary, null, 2))
      break
    }
    case 'select': {
      const result = selectCompetitions({ queueLimit: queue ? Number.parseInt(queue, 10) : 5 })
      console.log(JSON.stringify({ candidates: result.candidates.map((c) => c.slug), skipped: result.skipped.length }, null, 2))
      break
    }
    case 'run': {
      const snapshot = await snapshotRules()
      if (!snapshot.integrityOk) throw new Error('规则快照完整性校验失败，中止流水线')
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
      const discovered = readJson<{ count: number; fetchedAt: string }>(join(dataRoot, 'discovered.json'))
      const eligibility = readJson<{ decisions: unknown[] }>(join(dataRoot, 'eligibility.json'))
      const queue = readJson<{ candidates: unknown[] }>(join(dataRoot, 'queue.json'))
      const snapshot = readJson<{ version: string; needsReview: boolean }>(join(dataRoot, 'rules', 'snapshot.json'))
      console.log(
        JSON.stringify(
          {
            rules: snapshot ? { version: snapshot.version, needsReview: snapshot.needsReview } : null,
            discovered: discovered?.count ?? null,
            eligibilityDecisions: eligibility?.decisions.length ?? null,
            queueLength: queue?.candidates.length ?? null,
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
