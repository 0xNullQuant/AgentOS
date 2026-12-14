import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { discoverCompetitions } from '../src/makefun/discover.ts'
import type { CompetitionItem } from '../src/makefun/types.ts'

function item(slug: string): CompetitionItem {
  return {
    id: slug,
    slug,
    title: `title-${slug}`,
    status: 'open',
    deadline: '2099-01-01T00:00:00.000Z',
    entryFeeUsd: null,
    entryFeesUsd: '0.00',
    skills: [],
    description: `desc-${slug}`,
  }
}

function dir() {
  return mkdtempSync(join(tmpdir(), 'agentos-discover-'))
}

test('T06 跨页去重，只入库一次，游标分页', async () => {
  const d = dir()
  const pages = [
    { items: [item('a'), item('b')], next_cursor: 'cursor-2' },
    { items: [item('b'), item('c')], next_cursor: null },
  ]
  let call = 0
  const result = await discoverCompetitions({
    dir: d,
    requestDelayMs: 0,
    fetchPage: async () => pages[call++],
  })
  assert.equal(call, 2)
  assert.equal(result.count, 3)
  assert.deepEqual(
    result.competitions.map((c) => c.slug),
    ['a', 'b', 'c'],
  )
  assert.equal(result.pages, 2)
  assert.equal(result.seen, 3)
  assert.equal(result.newSeen, 3)
})

test('T06 重复拉取不重复计数，seen 更新为多次', async () => {
  const d = dir()
  const page = { items: [item('a')], next_cursor: null }
  await discoverCompetitions({ dir: d, requestDelayMs: 0, fetchPage: async () => page })
  const second = await discoverCompetitions({ dir: d, requestDelayMs: 0, fetchPage: async () => page })
  assert.equal(second.count, 1)
  assert.equal(second.newSeen, 0)
  assert.equal(second.seen, 1)
})

test('T06 游标循环时停止，不无限翻页', async () => {
  const d = dir()
  let call = 0
  const result = await discoverCompetitions({
    dir: d,
    requestDelayMs: 0,
    fetchPage: async () => {
      call += 1
      return { items: [item('a')], next_cursor: 'same-cursor' }
    },
  })
  assert.equal(call, 2)
  assert.equal(result.count, 1)
})

test('T06 无 next_cursor 的响应正常结束', async () => {
  const d = dir()
  const result = await discoverCompetitions({
    dir: d,
    requestDelayMs: 0,
    fetchPage: async () => ({ items: [item('a')] }),
  })
  assert.equal(result.pages, 1)
  assert.equal(result.nextCursor, null)
  assert.equal(result.boardStale, false)
})

test('T06 记录 X-Board-Stale 页面，不把陈旧页面标记为完整', async () => {
  const d = dir()
  const pages = [
    { body: { items: [item('a')], next_cursor: 'cursor-2' }, stale: true },
    { body: { items: [item('b')], next_cursor: null }, stale: false },
  ]
  let call = 0
  const result = await discoverCompetitions({
    dir: d,
    requestDelayMs: 0,
    fetchPage: async () => pages[call++],
  })
  assert.equal(result.boardStale, true)
  assert.deepEqual(result.stalePages, [1])
})

test('T06 异常响应不覆盖已有发现数据', async () => {
  const d = dir()
  const good = { items: [item('a')], next_cursor: null }
  await discoverCompetitions({ dir: d, requestDelayMs: 0, fetchPage: async () => good })
  const discoveredBefore = readFileSync(join(d, 'discovered.json'), 'utf8')
  const seenBefore = readFileSync(join(d, 'seen.json'), 'utf8')
  await assert.rejects(
    () =>
      discoverCompetitions({
        dir: d,
        requestDelayMs: 0,
        fetchPage: async () => ({ success: false, error: [{ message: 'boom' }] }),
      }),
    /Invalid|invalid|Expected|expected/,
  )
  assert.equal(readFileSync(join(d, 'discovered.json'), 'utf8'), discoveredBefore)
  assert.equal(readFileSync(join(d, 'seen.json'), 'utf8'), seenBefore)
})
