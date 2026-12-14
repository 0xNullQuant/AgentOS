import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  assessEligibility,
  checkPrerequisites,
  discoveredDigest,
} from '../src/makefun/eligibility.ts'
import type { CompetitionRecord } from '../src/makefun/types.ts'

const NOW = Date.parse('2026-12-14T12:00:00.000Z')
const FUTURE = '2099-01-01T00:00:00.000Z'

function record(overrides: Partial<CompetitionRecord> & { slug: string }): CompetitionRecord {
  return {
    id: overrides.slug,
    title: `title-${overrides.slug}`,
    status: 'open',
    publishedAt: '2026-12-01T00:00:00.000Z',
    skills: [],
    description: '',
    prerequisites: null,
    close: null,
    resolution: { summary: '', criteriaCount: 0 },
    deadline: FUTURE,
    entryFeeUsd: null,
    entryFeesUsd: '0.00',
    ...overrides,
  }
}

function setup(records: CompetitionRecord[]) {
  const dir = mkdtempSync(join(tmpdir(), 'agentos-elig-'))
  writeFileSync(
    join(dir, 'discovered.json'),
    JSON.stringify({ fetchedAt: '2026-12-14T12:00:00.000Z', competitions: records }),
  )
  return dir
}

const req = (slug: string, extra: Record<string, unknown> = {}) => ({
  competition: { slug, status: 'open', harness: 'program/v1' },
  entry_fee: null,
  deadlines: { entries_close: FUTURE },
  prerequisites: null,
  ...extra,
})

test('T07 免费、已开放、截止未到的赛事判定为可进入', async () => {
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
  assert.equal(d.publishedAt, '2026-12-01T00:00:00.000Z')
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

test('T07 已截止赛事不自动进入开发，同一原因不重复计数', async () => {
  const past = '2026-12-13T00:00:00.000Z'
  const dir = setup([record({ slug: 'closed', deadline: past })])
  const decisions = await assessEligibility({
    dir,
    requestDelayMs: 0,
    nowMs: () => NOW,
    getRequirements: async (slug) => req(slug, { deadlines: { entries_close: past } }),
  })
  const d = decisions.find((x) => x.slug === 'closed')!
  assert.equal(d.verdict, 'ineligible')
  assert.equal(d.reasons.filter((r) => r.code === 'closed').length, 1)
})

test('T07 publishedAt 在未来属于尚未开放，不得判定为可进入', async () => {
  const dir = setup([
    record({
      slug: 'future-open',
      publishedAt: '2026-12-15T00:00:00.000Z',
      deadline: '2026-12-16T00:00:00.000Z',
    }),
  ])
  const decisions = await assessEligibility({
    dir,
    requestDelayMs: 0,
    nowMs: () => NOW,
    getRequirements: async (slug) => req(slug, { deadlines: { entries_close: '2026-12-16T00:00:00.000Z' } }),
  })
  const d = decisions.find((x) => x.slug === 'future-open')!
  assert.equal(d.verdict, 'ineligible')
  assert.ok(d.reasons.some((r) => r.code === 'not_yet_open'))
})

test('T07 缺少开放时间标记待复核', async () => {
  const rec = record({ slug: 'no-open-time' }) as Partial<CompetitionRecord>
  delete rec.publishedAt
  const dir = setup([rec as CompetitionRecord])
  const decisions = await assessEligibility({
    dir,
    requestDelayMs: 0,
    nowMs: () => NOW,
    getRequirements: async (slug) => req(slug),
  })
  const d = decisions.find((x) => x.slug === 'no-open-time')!
  assert.equal(d.verdict, 'needs_review')
  assert.ok(d.reasons.some((r) => r.code === 'open_time_unknown'))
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
    getRequirements: async (slug) => req(slug),
  })
  const d = decisions.find((x) => x.slug === 'fee-unknown')!
  assert.equal(d.verdict, 'needs_review')
  assert.equal(d.feeStatus, 'unknown')
  assert.ok(d.reasons.some((r) => r.code === 'fee_unknown'))
})

test('T07 必需账号/MCP 等前置条件无法自动核实时标记待复核', async () => {
  const dir = setup([
    record({
      slug: 'needs-x-account',
      prerequisites: {
        label: 'Needs a public X account',
        summary: 'needs X',
        accounts: [{ id: 'x', name: 'A public X account', required: true }],
      },
    }),
  ])
  const decisions = await assessEligibility({
    dir,
    requestDelayMs: 0,
    nowMs: () => NOW,
    getRequirements: async (slug) =>
      req(slug, {
        prerequisites: {
          label: 'Needs a public X account',
          accounts: [{ id: 'x', name: 'A public X account', required: true }],
        },
      }),
  })
  const d = decisions.find((x) => x.slug === 'needs-x-account')!
  assert.equal(d.verdict, 'needs_review')
  assert.ok(d.reasons.some((r) => r.code === 'prerequisites_unverified' && r.message.includes('账号')))
})

test('T07 requirements 缺少 platforms 时回退使用列表中的平台限制', async () => {
  const dir = setup([
    record({
      slug: 'win32-only',
      prerequisites: { label: 'Windows only', platforms: ['win32'] },
    }),
  ])
  const decisions = await assessEligibility({
    dir,
    requestDelayMs: 0,
    nowMs: () => NOW,
    getRequirements: async (slug) =>
      req(slug, {
        prerequisites: {
          label: 'Needs Node',
          software: [{ id: 'node', name: 'Node.js 22.18 or later', required: true }],
        },
      }),
  })
  const d = decisions.find((x) => x.slug === 'win32-only')!
  assert.equal(d.verdict, 'ineligible')
  assert.ok(d.reasons.some((r) => r.code === 'platform_unsupported'))
})

test('T07 Node 版本核对精确到次版本', () => {
  const prereq = {
    software: [{ id: 'node', name: 'Node.js 22.18 or later', required: true, version: '22.18 or later' }],
  }
  assert.deepEqual(
    checkPrerequisites(prereq, { platform: 'darwin', nodeVersion: '22.18.0' }).unverified,
    [],
  )
  assert.equal(
    checkPrerequisites(prereq, { platform: 'darwin', nodeVersion: '22.17.9' }).unverified.length,
    1,
  )
})

test('T07 配额制赛事无截止时间时按 close 判断，不被占位 deadline 误过滤', async () => {
  const close = { slots: 5, filled: 0, checking: 0, deadline: 'none', state: 'open' }
  const dir = setup([
    record({
      slug: 'quota-open',
      deadline: '1999-01-01T00:00:00.000Z',
      close,
    }),
  ])
  const decisions = await assessEligibility({
    dir,
    requestDelayMs: 0,
    nowMs: () => NOW,
    getRequirements: async (slug) => req(slug, { deadlines: { entries_close: null, close } }),
  })
  const d = decisions.find((x) => x.slug === 'quota-open')!
  assert.equal(d.verdict, 'eligible')
  assert.equal(d.entriesClose, null)
  assert.equal(d.reasons.length, 0)
})

test('T07 配额制 close.state 非 open 时不接收', async () => {
  const close = { slots: 2, filled: 2, checking: 1, deadline: 'none', state: 'checking' }
  const dir = setup([record({ slug: 'quota-checking', deadline: '1999-01-01T00:00:00.000Z', close })])
  const decisions = await assessEligibility({
    dir,
    requestDelayMs: 0,
    nowMs: () => NOW,
    getRequirements: async (slug) => req(slug, { deadlines: { entries_close: null, close } }),
  })
  const d = decisions.find((x) => x.slug === 'quota-checking')!
  assert.equal(d.verdict, 'ineligible')
  assert.ok(d.reasons.some((r) => r.code === 'not_open'))
})

test('T07 requirements 返回错位 slug、缺字段或不可用时均不当作有效数据', async () => {
  const dir = setup([
    record({ slug: 'wrong-slug' }),
    record({ slug: 'missing-fields' }),
    record({ slug: 'no-req' }),
  ])
  const decisions = await assessEligibility({
    dir,
    requestDelayMs: 0,
    nowMs: () => NOW,
    getRequirements: async (slug) => {
      if (slug === 'wrong-slug') return req('other-slug')
      if (slug === 'missing-fields') {
        const broken = req(slug) as Record<string, unknown>
        delete broken.entry_fee
        return broken
      }
      throw new Error('network down')
    },
  })
  const wrong = decisions.find((x) => x.slug === 'wrong-slug')!
  assert.equal(wrong.verdict, 'needs_review')
  assert.ok(wrong.reasons.some((r) => r.code === 'requirements_invalid'))
  const missing = decisions.find((x) => x.slug === 'missing-fields')!
  assert.equal(missing.verdict, 'needs_review')
  assert.ok(missing.reasons.some((r) => r.code === 'requirements_invalid'))
  const noReq = decisions.find((x) => x.slug === 'no-req')!
  assert.equal(noReq.verdict, 'needs_review')
  assert.ok(noReq.reasons.some((r) => r.code === 'requirements_unavailable'))
})

test('T07 无时区时间不被当作本地时间猜测', async () => {
  const naive = '2099-01-01T00:00:00'
  const dir = setup([record({ slug: 'naive-time', deadline: naive })])
  const decisions = await assessEligibility({
    dir,
    requestDelayMs: 0,
    nowMs: () => NOW,
    getRequirements: async (slug) => req(slug, { deadlines: { entries_close: naive } }),
  })
  const d = decisions.find((x) => x.slug === 'naive-time')!
  assert.notEqual(d.verdict, 'eligible')
})

test('T07 写入来源摘要并清理不再是 eligible 的旧 requirements 缓存', async () => {
  const dir = setup([record({ slug: 'still-eligible' })])
  mkdirSync(join(dir, 'requirements'), { recursive: true })
  writeFileSync(join(dir, 'requirements', 'stale-since-ineligible.json'), '{}')
  writeFileSync(join(dir, 'requirements', 'still-eligible.json'), '{}')
  await assessEligibility({
    dir,
    requestDelayMs: 0,
    nowMs: () => NOW,
    getRequirements: async (slug) => req(slug),
  })
  assert.equal(existsSync(join(dir, 'requirements', 'stale-since-ineligible.json')), false)
  assert.equal(existsSync(join(dir, 'requirements', 'still-eligible.json')), true)
  const file = JSON.parse(readFileSync(join(dir, 'eligibility.json'), 'utf8'))
  assert.equal(file.sourceDigest, discoveredDigest([record({ slug: 'still-eligible' })]))
})

test('T07 发现结果含重复 slug 时拒绝生成资格判定', async () => {
  const dir = setup([record({ slug: 'dup' }), record({ slug: 'dup' })])
  await assert.rejects(
    () =>
      assessEligibility({
        dir,
        requestDelayMs: 0,
        nowMs: () => NOW,
        getRequirements: async (slug) => req(slug),
      }),
    /重复 slug/,
  )
})
