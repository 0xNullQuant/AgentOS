import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase, listEvents, listTasks } from '@agentos/db'
import {
  createTaskForCompetition,
  HEARTBEAT_URL,
  SKILL_URL,
  TaskGateError,
  discoveredDigest,
  snapshotRules,
  verifyCompetitionForTask,
} from '@agentos/makefun'
import type { CompetitionRecord, EligibilityDecision } from '@agentos/makefun'

const NOW = new Date('2026-12-14T12:05:00.000Z')
const FETCHED_AT = '2026-12-14T12:00:00.000Z'
const SLUG = 'test-competition'

function sha256(value: string) {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

function rulesFixture(version = '1.5.382', body = 'body') {
  const skill = `---\nname: "makefun"\nversion: "${version}"\n---\n\n${body}`
  const heartbeat = `---\nname: "makefun-heartbeat"\nversion: "${version}"\nskill_sha256: "${sha256(skill)}"\n---\n`
  return {
    skill,
    heartbeat,
    get: async (url: string) => (url === SKILL_URL ? skill : url === HEARTBEAT_URL ? heartbeat : ''),
  }
}

function baseRecord(overrides: Partial<CompetitionRecord> = {}): CompetitionRecord {
  return {
    slug: SLUG,
    id: SLUG,
    title: 'Test Competition',
    status: 'open',
    publishedAt: '2026-12-14T11:00:00.000Z',
    deadline: '2099-01-01T00:00:00.000Z',
    entryFeeUsd: null,
    entryFeesUsd: '0.00',
    skills: ['Node.js'],
    description: 'desc',
    prerequisites: null,
    resolution: { summary: '', criteriaCount: 0 },
    ...overrides,
  }
}

function baseDecision(overrides: Partial<EligibilityDecision> = {}): EligibilityDecision {
  return {
    slug: SLUG,
    verdict: 'eligible',
    feeStatus: 'free',
    feeUsd: 0,
    status: 'open',
    publishedAt: '2026-12-14T11:00:00.000Z',
    deadline: '2099-01-01T00:00:00.000Z',
    entriesClose: '2099-01-01T00:00:00.000Z',
    prerequisites: null,
    reasons: [],
    requirementsDigest: 'r'.repeat(64),
    checkedAt: FETCHED_AT,
    ...overrides,
  }
}

function writeState(
  dir: string,
  input: {
    record?: CompetitionRecord
    decision?: EligibilityDecision
    boardStale?: boolean
    fetchedAt?: string
  } = {},
) {
  const record = input.record ?? baseRecord()
  const decision = input.decision ?? baseDecision()
  const fetchedAt = input.fetchedAt ?? FETCHED_AT
  writeFileSync(
    join(dir, 'discovered.json'),
    JSON.stringify({
      fetchedAt,
      status: 'open',
      pages: 1,
      count: 1,
      seen: 1,
      newSeen: 1,
      nextCursor: null,
      boardStale: input.boardStale ?? false,
      stalePages: input.boardStale ? [1] : [],
      competitions: [record],
    }),
  )
  writeFileSync(
    join(dir, 'eligibility.json'),
    JSON.stringify({
      fetchedAt: FETCHED_AT,
      sourceFetchedAt: fetchedAt,
      sourceDigest: discoveredDigest([record]),
      decisions: [decision],
    }),
  )
  writeRequirements(dir, record.slug)
}

function writeRequirements(
  dir: string,
  slug: string,
  overrides: Record<string, unknown> = {},
) {
  writeFileSync(
    join(dir, 'requirements', `${slug}.json`),
    JSON.stringify({
      competition: { slug, status: 'open', harness: 'program/v1' },
      entry_fee: null,
      deadlines: { entries_close: '2099-01-01T00:00:00.000Z' },
      prerequisites: null,
      ...overrides,
    }),
  )
}

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'agentos-gate-'))
  const { mkdirSync } = await import('node:fs')
  mkdirSync(join(dir, 'rules'), { recursive: true })
  mkdirSync(join(dir, 'requirements'), { recursive: true })
  await snapshotRules({ dir: join(dir, 'rules'), get: rulesFixture().get })
  writeState(dir)
  return dir
}

test('T11 任务门禁通过时创建任务并记录比赛与门禁事件；重复创建幂等', async () => {
  const dir = await setup()
  const db = openDatabase(':memory:')
  try {
    const first = await createTaskForCompetition(db, SLUG, { dataDir: dir, now: NOW, payload: { version: 1, type: 'node.version', input: {} } })
    assert.equal(first.created, true)
    assert.equal(first.task.state, 'queued')
    assert.equal(first.gate.rules.version, '1.5.382')
    assert.equal(first.gate.refreshAttempts, 0)
    assert.equal(first.gate.decision.feeStatus, 'free')
    const events = listEvents(db, first.task.id)
    assert.ok(events.some((e) => e.kind === 'task.gate_verified'))
    const comp = db.prepare('SELECT * FROM competitions WHERE slug = ?').get(SLUG) as { eligibility_verdict: string }
    assert.equal(comp.eligibility_verdict, 'eligible')

    const second = await createTaskForCompetition(db, SLUG, { dataDir: dir, now: NOW, payload: { version: 1, type: 'node.version', input: {} } })
    assert.equal(second.created, false)
    assert.equal(second.task.id, first.task.id)
    assert.equal(listTasks(db).length, 1)
  } finally {
    db.close()
  }
})

test('T11 陈旧发现数据有界刷新后确认可继续', async () => {
  const dir = await setup()
  writeState(dir, { boardStale: true })
  let calls = 0
  const gate = await verifyCompetitionForTask(SLUG, {
    dataDir: dir,
    now: NOW,
    maxRefreshAttempts: 3,
    refreshDelayMs: 1,
    refresh: async () => {
      calls += 1
      if (calls >= 2) writeState(dir, { boardStale: false, fetchedAt: FETCHED_AT })
      return { boardStale: calls < 2 }
    },
  })
  assert.equal(calls, 2)
  assert.equal(gate.refreshAttempts, 2)
})

test('T11 陈旧数据重试有上限，仍未经确认时拒绝创建任务', async () => {
  const dir = await setup()
  writeState(dir, { boardStale: true })
  let calls = 0
  const db = openDatabase(':memory:')
  try {
    await assert.rejects(
      () =>
        createTaskForCompetition(db, SLUG, {
          payload: { version: 1, type: 'node.version', input: {} },
          dataDir: dir,
          now: NOW,
          maxRefreshAttempts: 3,
          refreshDelayMs: 1,
          refresh: async () => {
            calls += 1
            return { boardStale: true }
          },
        }),
      (err: unknown) => err instanceof TaskGateError && err.code === 'STALE_PLATFORM_DATA',
    )
    assert.equal(calls, 3)
    assert.equal(listTasks(db).length, 0)
  } finally {
    db.close()
  }
})

test('T11 过期发现数据触发刷新，刷新后仍过期则拒绝', async () => {
  const dir = await setup()
  const old = '2026-12-14T10:00:00.000Z'
  writeState(dir, { fetchedAt: old })
  let calls = 0
  await assert.rejects(
    () =>
      verifyCompetitionForTask(SLUG, {
        dataDir: dir,
        now: NOW,
        maxDiscoveryAgeMs: 5 * 60_000,
        maxRefreshAttempts: 2,
        refreshDelayMs: 0,
        refresh: async () => {
          calls += 1
          return { boardStale: false, fetchedAt: old }
        },
      }),
    (err: unknown) => err instanceof TaskGateError && err.code === 'STALE_PLATFORM_DATA',
  )
  assert.equal(calls, 2)
})

test('T11 规则未批准时拒绝启动任务且不触发刷新', async () => {
  const dir = await setup()
  await snapshotRules({
    dir: join(dir, 'rules'),
    get: rulesFixture('1.5.382', 'changed body').get,
  })
  let calls = 0
  await assert.rejects(
    () =>
      verifyCompetitionForTask(SLUG, {
        dataDir: dir,
        now: NOW,
        refresh: async () => {
          calls += 1
          return { boardStale: false }
        },
      }),
    (err: unknown) => err instanceof TaskGateError && err.code === 'RULES_NOT_APPROVED',
  )
  assert.equal(calls, 0)
})

test('T11 资格不满足、截止已过、非免费与 requirements 异常均拒绝创建任务', async () => {
  const cases: {
    name: string
    prepare: (dir: string) => void
    code: string
  }[] = [
    {
      name: 'not eligible',
      prepare: (dir) =>
        writeState(dir, {
          decision: baseDecision({
            verdict: 'needs_review',
            reasons: [{ code: 'prerequisites_unverified', message: 'browser' }],
          }),
        }),
      code: 'NOT_ELIGIBLE',
    },
    {
      name: 'closed',
      prepare: (dir) =>
        writeState(dir, {
          decision: baseDecision({ entriesClose: '2026-12-14T11:30:00.000Z' }),
        }),
      code: 'COMPETITION_CLOSED',
    },
    {
      name: 'paid',
      prepare: (dir) =>
        writeState(dir, {
          decision: baseDecision({ feeStatus: 'paid', feeUsd: 1 }),
        }),
      code: 'FEE_NOT_FREE',
    },
    {
      name: 'wrong requirements slug',
      prepare: (dir) =>
        writeRequirements(dir, SLUG, {
          competition: { slug: 'another-slug', status: 'open' },
        }),
      code: 'DATA_INVALID',
    },
  ]
  for (const c of cases) {
    const dir = await setup()
    c.prepare(dir)
    await assert.rejects(
      () => verifyCompetitionForTask(SLUG, { dataDir: dir, now: NOW }),
      (err: unknown) => err instanceof TaskGateError && err.code === c.code,
      c.name,
    )
  }
})

test('T11 已过 publishedAt 之前或未开放状态拒绝启动', async () => {
  const dir = await setup()
  writeState(dir, {
    record: baseRecord({ publishedAt: '2026-12-14T13:00:00.000Z' }),
    decision: baseDecision({ publishedAt: '2026-12-14T13:00:00.000Z' }),
  })
  await assert.rejects(
    () => verifyCompetitionForTask(SLUG, { dataDir: dir, now: NOW }),
    (err: unknown) => err instanceof TaskGateError && err.code === 'COMPETITION_NOT_OPEN',
  )
})
