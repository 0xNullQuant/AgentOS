import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { selectCompetitions } from '../src/makefun/selection.ts'
import { discoveredDigest } from '../src/makefun/eligibility.ts'
import type { CompetitionRecord } from '../src/makefun/types.ts'

const NOW = Date.parse('2026-12-14T12:00:00.000Z')
const FUTURE = '2099-01-02T00:00:00.000Z'

function record(overrides: Partial<CompetitionRecord> & { slug: string }): CompetitionRecord {
  return {
    id: overrides.slug,
    title: `title-${overrides.slug}`,
    status: 'open',
    publishedAt: '2026-12-01T00:00:00.000Z',
    skills: [],
    harnessKind: 'program/v1',
    deadline: FUTURE,
    rewardAmount: 100,
    entryFeeUsd: null,
    description: '',
    prerequisites: null,
    resolution: { summary: '', criteriaCount: 0 },
    ...overrides,
  }
}

function decision(
  slug: string,
  verdict: 'eligible' | 'ineligible' | 'needs_review',
  options: { reason?: string; entriesClose?: string | null } = {},
) {
  return {
    slug,
    verdict,
    feeStatus: 'free',
    feeUsd: 0,
    status: 'open',
    publishedAt: '2026-12-01T00:00:00.000Z',
    deadline: FUTURE,
    entriesClose: options.entriesClose === undefined ? FUTURE : options.entriesClose,
    prerequisites: null,
    reasons: verdict === 'eligible' ? [] : [{ code: 'closed', message: options.reason ?? 'skip' }],
    checkedAt: '2026-12-14T12:00:00.000Z',
  }
}

function setup(
  records: CompetitionRecord[],
  decisions: ReturnType<typeof decision>[],
  options: { sourceDigest?: string } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), 'agentos-select-'))
  writeFileSync(
    join(dir, 'discovered.json'),
    JSON.stringify({ fetchedAt: '2026-12-14T12:00:00.000Z', competitions: records }),
  )
  writeFileSync(
    join(dir, 'eligibility.json'),
    JSON.stringify({
      fetchedAt: '2026-12-14T12:00:00.000Z',
      sourceDigest: options.sourceDigest ?? discoveredDigest(records),
      decisions,
    }),
  )
  return dir
}

test('T08 优先 Node 算法与离线 Web 游戏，研究价值与剩余时间参与排序', () => {
  const records = [
    record({ slug: 'plain', category: 'Trading', skills: ['Python'] }),
    record({ slug: 'node-algo', category: 'Code', skills: ['Node.js', 'Algorithms'] }),
    record({ slug: 'game', category: 'Games', skills: ['Node.js'] }),
    record({ slug: 'node-dash', category: 'Trading', skills: ['Node.js', 'Data visualization'] }),
  ]
  const dir = setup(
    records,
    [
      decision('plain', 'eligible'),
      decision('node-algo', 'eligible'),
      decision('game', 'eligible'),
      decision('node-dash', 'eligible'),
    ],
  )
  const result = selectCompetitions({ dir, queueLimit: 10, nowMs: () => NOW })
  assert.equal(result.candidates.length, 4)
  assert.deepEqual(
    result.candidates.map((c) => c.slug),
    ['game', 'node-algo', 'node-dash', 'plain'],
  )
  assert.equal(result.candidates[0].offlineWebGame, true)
  assert.equal(result.candidates[1].nodeAlgorithm, true)
  assert.deepEqual(result.selected, ['game', 'node-algo', 'node-dash', 'plain'])
  assert.deepEqual(result.beyondQueueLimit, [])
})

test('T08 奖金不影响排序', () => {
  const records = [
    record({ slug: 'aa', category: 'Code', skills: ['Node.js', 'Algorithms'], rewardAmount: 1 }),
    record({ slug: 'ab', category: 'Code', skills: ['Node.js', 'Algorithms'], rewardAmount: 99999 }),
  ]
  const dir = setup(records, [decision('aa', 'eligible'), decision('ab', 'eligible')])
  const result = selectCompetitions({ dir, queueLimit: 10, nowMs: () => NOW })
  assert.deepEqual(
    result.candidates.map((c) => c.slug),
    ['aa', 'ab'],
  )
})

test('T08 候选、已选与跳过集合口径互不重叠，超名额单独记录', () => {
  const records = [
    record({ slug: 'top', category: 'Code', skills: ['Node.js', 'Algorithms'], resolution: { summary: '', criteriaCount: 1 } }),
    record({ slug: 'below', category: 'Code', skills: ['Node.js', 'Algorithms'] }),
    record({ slug: 'rejected', category: 'Trading', skills: ['Python'] }),
  ]
  const dir = setup(records, [
    decision('top', 'eligible'),
    decision('below', 'eligible'),
    decision('rejected', 'ineligible', { reason: 'paid' }),
  ])
  const result = selectCompetitions({ dir, queueLimit: 1, nowMs: () => NOW })
  assert.deepEqual(result.candidates.map((c) => c.slug), ['top', 'below'])
  assert.deepEqual(result.selected, ['top'])
  assert.deepEqual(result.beyondQueueLimit.map((x) => x.slug), ['below'])
  assert.equal(result.beyondQueueLimit[0].rank, 2)
  assert.deepEqual(result.skipped.map((s) => s.slug), ['rejected'])

  const candidateSlugs = new Set(result.candidates.map((c) => c.slug))
  const skippedSlugs = new Set(result.skipped.map((s) => s.slug))
  assert.equal([...candidateSlugs].filter((s) => skippedSlugs.has(s)).length, 0)
  assert.equal(candidateSlugs.size + skippedSlugs.size, 3)
  const selectedOrBeyond = new Set([...result.selected, ...result.beyondQueueLimit.map((x) => x.slug)])
  assert.deepEqual([...selectedOrBeyond].sort(), [...candidateSlugs].sort())
})

test('T08 资格判定与当前发现数据不一致时拒绝使用过期结果', () => {
  const records = [record({ slug: 'a', category: 'Code', skills: ['Node.js'] })]
  const dir = setup(records, [decision('a', 'eligible')], { sourceDigest: 'stale-digest' })
  assert.throws(
    () => selectCompetitions({ dir, queueLimit: 5, nowMs: () => NOW }),
    /不一致|过期/,
  )
})

test('T08 资格判定后已过截止时间的候选不再入队', () => {
  const records = [record({ slug: 'expired', category: 'Code', skills: ['Node.js'] })]
  const dir = setup(records, [
    decision('expired', 'eligible', { entriesClose: '2026-12-13T00:00:00.000Z' }),
  ])
  const result = selectCompetitions({ dir, queueLimit: 5, nowMs: () => NOW })
  assert.equal(result.candidates.length, 0)
  assert.deepEqual(result.selected, [])
  assert.equal(result.skipped.length, 1)
  assert.equal(result.skipped[0].code, 'expired')
})

test('T08 缺少发现记录或重复 slug 时不会静默丢项或重复入队', () => {
  const records = [record({ slug: 'a', category: 'Code', skills: ['Node.js'] })]
  const dir = setup(records, [decision('a', 'eligible'), decision('missing', 'eligible')])
  const result = selectCompetitions({ dir, queueLimit: 5, nowMs: () => NOW })
  assert.deepEqual(result.candidates.map((c) => c.slug), ['a'])
  assert.equal(result.skipped.find((s) => s.slug === 'missing')?.code, 'missing_record')

  const dupDir = setup(records, [decision('a', 'eligible'), decision('a', 'eligible')])
  assert.throws(
    () => selectCompetitions({ dir: dupDir, queueLimit: 5, nowMs: () => NOW }),
    /重复 slug/,
  )
})
