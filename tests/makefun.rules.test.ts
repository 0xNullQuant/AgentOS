import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { snapshotRules, SKILL_URL, HEARTBEAT_URL } from '../src/makefun/rules.ts'

function sha256(s: string) {
  return createHash('sha256').update(s, 'utf8').digest('hex')
}

function fixture(version: string, skill: string) {
  const skillText = `---\nname: "makefun"\nversion: "${version}"\n---\n\n# make.fun for agents\n\n${skill}`
  const heartbeatText = `---\nname: "makefun-heartbeat"\nversion: "${version}"\nskill_sha256: "${sha256(skillText)}"\n---\n\n# make.fun heartbeat`
  return { skillText, heartbeatText }
}

function dir() {
  return mkdtempSync(join(tmpdir(), 'agentos-rules-'))
}

test('T05 首次快照记录版本与哈希，完整性通过', async () => {
  const d = dir()
  const { skillText, heartbeatText } = fixture('1.5.382', 'body')
  const get = async (url: string) => (url === SKILL_URL ? skillText : url === HEARTBEAT_URL ? heartbeatText : '')
  const snapshot = await snapshotRules({ dir: d, get })
  assert.equal(snapshot.version, '1.5.382')
  assert.equal(snapshot.skillSha256, sha256(skillText))
  assert.equal(snapshot.integrityOk, true)
  assert.equal(snapshot.needsReview, false)
  assert.equal(snapshot.changed.version, false)
})

test('T05 同版本文本变化标记待复核', async () => {
  const d = dir()
  const first = fixture('1.5.382', 'body')
  const second = fixture('1.5.382', 'body changed')
  const getFirst = async (url: string) => (url === SKILL_URL ? first.skillText : first.heartbeatText)
  await snapshotRules({ dir: d, get: getFirst })
  const getSecond = async (url: string) => (url === SKILL_URL ? second.skillText : second.heartbeatText)
  const snapshot = await snapshotRules({ dir: d, get: getSecond })
  assert.equal(snapshot.changed.skillSha256, true)
  assert.equal(snapshot.needsReview, true)
  assert.equal(snapshot.previousSkillSha256, sha256(first.skillText))
})

test('T05 skill 与 heartbeat 版本不一致时报错', async () => {
  const d = dir()
  const skillText = '---\nname: "makefun"\nversion: "1.5.382"\n---\n\nbody'
  const heartbeatText = '---\nname: "makefun-heartbeat"\nversion: "1.5.381"\nskill_sha256: "' + sha256(skillText) + '"\n---'
  const get = async (url: string) => (url === SKILL_URL ? skillText : heartbeatText)
  await assert.rejects(() => snapshotRules({ dir: d, get }), /版本不一致/)
})

test('T05 哈希与 heartbeat 不符时标记完整性失败', async () => {
  const d = dir()
  const skillText = '---\nname: "makefun"\nversion: "1.5.382"\n---\n\nbody'
  const heartbeatText = '---\nname: "makefun-heartbeat"\nversion: "1.5.382"\nskill_sha256: "' + 'a'.repeat(64) + '"\n---'
  const get = async (url: string) => (url === SKILL_URL ? skillText : heartbeatText)
  const snapshot = await snapshotRules({ dir: d, get })
  assert.equal(snapshot.integrityOk, false)
  assert.equal(snapshot.needsReview, true)
})
