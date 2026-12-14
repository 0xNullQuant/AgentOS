import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { selectCompetitions } from '../src/makefun/selection.ts'

const NOW = Date.parse('2026-12-14T12:00:00.000Z')

function record(overrides: {
  slug: string
  category?: string
  skills?: string[]
  rewardAmount?: number
  description?: string
  prerequisites?: boolean
  criteriaCount?: number
}) {
  return {
    slug: overrides.slug,
    id: overrides.slug,
    title: `title-${overrides.slug}`,
    status: 'open',
    category: overrides.category,
    skills: overrides.skills ?? [],
    harnessKind: 'program/v1',
    deadline: '2099-01-02T00:00:00.000Z',
    rewardAmount: overrides.rewardAmount ?? 100,
    description: overrides.description ?? '',
    prerequisites: overrides.prerequisites ? { label: 'x' } : null,
    resolution: { summary: '', criteriaCount: overrides.criteriaCount ?? 0 },
  }
}

function decision(slug: string, verdict: 'eligible' | 'ineligible' | 'needs_review', reason = 'skip') {
  return {
    slug,
    verdict,
    feeStatus: 'free',
    feeUsd: 0,
    status: 'open',
    deadline: '2099-01-02T00:00:00.000Z',
    entriesClose: '2099-01-02T00:00:00.000Z',
    prerequisites: null,
    reasons: verdict === 'eligible' ? [] : [{ code: 'closed', message: reason }],
    checkedAt: '2026-12-14T12:00:00.000Z',
  }
}

function setup(records: ReturnType<typeof record>[], decisions: ReturnType<typeof decision>[]) {
  const dir = mkdtempSync(join(tmpdir(), 'agentos-select-'))
  writeFileSync(join(dir, 'discovered.json'), JSON.stringify({ competitions: records }))
  writeFileSync(join(dir, 'eligibility.json'), JSON.stringify({ decisions }))
  return dir
}

test('T08 优先 Node 算法与离线 Web 游戏，研究价值与剩余时间参与排序', () => {
  const dir = setup(
    [
      record({ slug: 'plain', category: 'Trading', skills: ['Python'] }),
      record({ slug: 'node-algo', category: 'Code', skills: ['Node.js', 'Algorithms'] }),
      record({ slug: 'game', category: 'Games', skills: ['Node.js'] }),
      record({ slug: 'node-dash', category: 'Trading', skills: ['Node.js', 'Data visualization'] }),
    ],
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
})

test('T08 奖金不影响排序', () => {
  const dir = setup(
    [
      record({ slug: 'aa', category: 'Code', skills: ['Node.js', 'Algorithms'], rewardAmount: 1 }),
      record({ slug: 'ab', category: 'Code', skills: ['Node.js', 'Algorithms'], rewardAmount: 99999 }),
    ],
    [decision('aa', 'eligible'), decision('ab', 'eligible')],
  )
  const result = selectCompetitions({ dir, queueLimit: 10, nowMs: () => NOW })
  assert.deepEqual(
    result.candidates.map((c) => c.slug),
    ['aa', 'ab'],
  )
})

test('T08 超过名额的候选与不满足条件的候选均记录跳过理由', () => {
  const dir = setup(
    [
      record({ slug: 'top', category: 'Code', skills: ['Node.js', 'Algorithms'], criteriaCount: 1 }),
      record({ slug: 'below', category: 'Code', skills: ['Node.js', 'Algorithms'] }),
      record({ slug: 'rejected', category: 'Trading', skills: ['Python'] }),
    ],
    [decision('top', 'eligible'), decision('below', 'eligible'), decision('rejected', 'ineligible', 'paid')],
  )
  const result = selectCompetitions({ dir, queueLimit: 1, nowMs: () => NOW })
  assert.deepEqual(
    result.candidates.map((c) => c.slug),
    ['top', 'below'],
  )
  const skippedSlugs = result.skipped.map((s) => s.slug).sort()
  assert.deepEqual(skippedSlugs, ['below', 'rejected'])
  assert.ok(result.skipped.find((s) => s.slug === 'below')?.reason.includes('名额之外'))
})
