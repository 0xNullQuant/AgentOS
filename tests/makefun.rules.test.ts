import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import {
  approveRules,
  assertRulesReady,
  snapshotRules,
  SKILL_URL,
  HEARTBEAT_URL,
} from '../src/makefun/rules.ts'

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
  assert.equal(snapshot.approvedVersion, '1.5.382')
  assert.doesNotThrow(() => assertRulesReady(d))
})

test('T05 同版本文本变化持续待复核，并阻止下游直到显式 approve', async () => {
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
  assert.throws(() => assertRulesReady(d), /待复核/)
  // 再次抓取相同新内容不能自动清除待复核状态
  const repeat = await snapshotRules({ dir: d, get: getSecond })
  assert.equal(repeat.needsReview, true)
  assert.throws(() => assertRulesReady(d), /待复核/)
  const approved = approveRules(d)
  assert.equal(approved.needsReview, false)
  assert.equal(approved.approvedSkillSha256, sha256(second.skillText))
  assert.doesNotThrow(() => assertRulesReady(d))
})

test('T05 版本升级后同样阻止下游直到 approve', async () => {
  const d = dir()
  const first = fixture('1.5.382', 'body')
  const second = fixture('1.5.383', 'body')
  await snapshotRules({
    dir: d,
    get: async (url) => (url === SKILL_URL ? first.skillText : first.heartbeatText),
  })
  const snapshot = await snapshotRules({
    dir: d,
    get: async (url) => (url === SKILL_URL ? second.skillText : second.heartbeatText),
  })
  assert.equal(snapshot.changed.version, true)
  assert.equal(snapshot.approvedVersion, '1.5.382')
  assert.equal(snapshot.needsReview, true)
  assert.throws(() => assertRulesReady(d), /待复核/)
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
  assert.throws(() => approveRules(d), /完整性/)
  assert.throws(() => assertRulesReady(d), /完整性/)
})

test('T05 本地规则文件被改动后阻止下游', async () => {
  const d = dir()
  const { skillText, heartbeatText } = fixture('1.5.382', 'body')
  const get = async (url: string) => (url === SKILL_URL ? skillText : heartbeatText)
  await snapshotRules({ dir: d, get })
  assert.doesNotThrow(() => assertRulesReady(d))
  const fs = await import('node:fs')
  fs.writeFileSync(join(d, 'skill.md'), skillText + '\ntampered', 'utf8')
  assert.throws(() => assertRulesReady(d), /不一致/)
})

test('T05 needsReview 时 CLI discover 实际被阻止', async () => {
  const d = dir()
  const rulesDir = join(d, 'rules')
  const first = fixture('1.5.382', 'body')
  const second = fixture('1.5.382', 'body changed')
  await snapshotRules({
    dir: rulesDir,
    get: async (url) => (url === SKILL_URL ? first.skillText : first.heartbeatText),
  })
  await snapshotRules({
    dir: rulesDir,
    get: async (url) => (url === SKILL_URL ? second.skillText : second.heartbeatText),
  })
  const child = spawnSync(process.execPath, ['src/makefun/cli.ts', 'discover', '--no-delay'], {
    cwd: process.cwd(),
    env: { ...process.env, AGENTOS_MAKEFUN_DATA: d },
    encoding: 'utf8',
  })
  assert.notEqual(child.status, 0)
  assert.match(child.stderr, /待复核/)
})
