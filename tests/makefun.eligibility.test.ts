import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assessEligibility } from '../src/makefun/eligibility.ts'
import type { CompetitionRecord } from '../src/makefun/types.ts'

const NOW = Date.parse('2026-12-14T12:00:00.000Z')

function record(overrides: Partial<CompetitionRecord> & { slug: string }): CompetitionRecord {
  return {
    id: overrides.slug,
    title: `title-${overrides.slug}`,
    status: 'open',
    skills: [],
    description: '',
    prerequisites: null,
    resolution: { summary: '', criteriaCount: 0 },
    deadline: '2099-01-01T00:00:00.000Z',
    entryFeeUsd: null,
    entryFeesUsd: '0.00',
    ...overrides,
  }
}

function setup(records: CompetitionRecord[]) {
  const dir = mkdtempSync(join(tmpdir(), 'agentos-elig-'))
  writeFileSync(join(dir, 'discovered.json'), JSON.stringify({ competitions: records }))
  return dir
}

const req = (slug: string, extra: Record<string, unknown> = {}) => ({
  competition: { slug, status: 'open', harness: 'program/v1' },
  entry_fee: null,
  deadlines: { entries_close: '2099-01-02T00:00:00.000Z' },
  prerequisites: null,
  ...extra,
})

test('T07 免费、开放、截止未到的赛事判定为可进入', async () => {
  const dir = setup([record({ slug: 'free-open' })])
  const decisions = await assessEligibility({
    dir,
    requestDelayMs: 0,
    nowMs: () => NOW,
    getRequirements: async (slug) => req(slug),
  })
  const d = decisions.find((x) => x.slug === 'free-open')!
  assert.equal(d.verdict, 'eligible')
  assert.equal(d.feeStatus, 'free')
  assert.deepEqual(d.reasons, [])
})

test('T07 收费赛事不自动进入开发', async () => {
  const dir = setup([record({ slug: 'paid', entryFeeUsd: '1.06', entryFeesUsd: '1.06' })])
  const decisions = await assessEligibility({
    dir,
    requestDelayMs: 0,
    nowMs: () => NOW,
    getRequirements: async (slug) =>
      req(slug, { entry_fee: { amount_usd: '1.06', amount_base_units: '1060000' } }),
  })
  const d = decisions.find((x) => x.slug === 'paid')!
  assert.equal(d.verdict, 'ineligible')
  assert.equal(d.feeStatus, 'paid')
  assert.ok(d.reasons.some((r) => r.code === 'paid_fee'))
})

test('T07 已截止赛事不自动进入开发', async () => {
  const dir = setup([record({ slug: 'closed', deadline: '2026-12-13T00:00:00.000Z' })])
  const decisions = await assessEligibility({
    dir,
    requestDelayMs: 0,
    nowMs: () => NOW,
    getRequirements: async (slug) => req(slug),
  })
  const d = decisions.find((x) => x.slug === 'closed')!
  assert.equal(d.verdict, 'ineligible')
  assert.ok(d.reasons.some((r) => r.code === 'closed'))
})

test('T07 费用不明标记待复核', async () => {
  const rec = record({ slug: 'fee-unknown' }) as Partial<CompetitionRecord>
  delete rec.entryFeeUsd
  delete rec.entryFeesUsd
  const dir = setup([rec as CompetitionRecord])
  const decisions = await assessEligibility({
    dir,
    requestDelayMs: 0,
    nowMs: () => NOW,
    getRequirements: async (slug) => req(slug, { entry_fee: undefined }),
  })
  const d = decisions.find((x) => x.slug === 'fee-unknown')!
  assert.equal(d.verdict, 'needs_review')
  assert.equal(d.feeStatus, 'unknown')
})

test('T07 前置条件无法自动核实时标记待复核', async () => {
  const dir = setup([
    record({
      slug: 'needs-browser',
      prerequisites: {
        label: 'Needs browser',
        summary: 'needs a browser',
        software: [{ id: 'browser', name: 'Chrome', required: true }],
      },
    }),
  ])
  const decisions = await assessEligibility({
    dir,
    requestDelayMs: 0,
    nowMs: () => NOW,
    getRequirements: async (slug) => req(slug),
  })
  const d = decisions.find((x) => x.slug === 'needs-browser')!
  assert.equal(d.verdict, 'needs_review')
  assert.ok(d.reasons.some((r) => r.code === 'prerequisites_unverified'))
})

test('T07 requirements 不可用时标记待复核', async () => {
  const dir = setup([record({ slug: 'no-req' })])
  const decisions = await assessEligibility({
    dir,
    requestDelayMs: 0,
    nowMs: () => NOW,
    getRequirements: async () => {
      throw new Error('network down')
    },
  })
  const d = decisions.find((x) => x.slug === 'no-req')!
  assert.equal(d.verdict, 'needs_review')
  assert.ok(d.reasons.some((r) => r.code === 'requirements_unavailable'))
})
