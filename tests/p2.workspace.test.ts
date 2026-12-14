import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  WorkspacePathError,
  assertSafeSegment,
  cleanupWorkspace,
  commitOnRoleBranch,
  createWorkspace,
  detectContainerRuntime,
  listRemotes,
  materializeCommit,
  resolveInside,
  resolveWorkspaceDir,
  runInContainer,
} from '@agentos/workspaces'

function tempRoot() {
  const root = join(process.cwd(), 'workspaces', `p2-test-${randomUUID()}`)
  mkdirSync(root, { recursive: true, mode: 0o700 })
  return root
}

function gitShow(repo: string, spec: string) {
  return execFileSync('git', ['-C', repo, 'show', spec], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

test('T12 任务 ID、相对路径与符号链接越界均被拒绝', () => {
  const root = tempRoot()
  try {
    assert.throws(() => assertSafeSegment('../escape'), WorkspacePathError)
    assert.throws(() => assertSafeSegment('/absolute'), WorkspacePathError)
    assert.throws(() => assertSafeSegment('a/b'), WorkspacePathError)
    assert.throws(() => assertSafeSegment('..'), WorkspacePathError)
    assert.throws(() => resolveWorkspaceDir(root, '../escape'), WorkspacePathError)

    const outside = join(root, 'outside')
    mkdirSync(outside)
    symlinkSync(outside, join(root, 'evil-link'))
    assert.throws(() => resolveWorkspaceDir(root, 'evil-link'), /symbolic|directory|realpath/)

    const ws = createWorkspace(root, 'task-a')
    assert.throws(() => resolveInside(ws.repoDir, '../outside'), WorkspacePathError)
    assert.throws(() => resolveInside(ws.repoDir, '/etc/passwd'), WorkspacePathError)
    assert.throws(() => resolveInside(ws.repoDir, '.git/config'), WorkspacePathError)
    symlinkSync(outside, join(ws.repoDir, 'link-out'))
    assert.throws(() => resolveInside(ws.repoDir, 'link-out/file.txt'), /symbolic link/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('T12 每场独立 Git 仓库、角色独占分支与本地提交互不干扰', () => {
  const root = tempRoot()
  try {
    const a = createWorkspace(root, 'task-a')
    const b = createWorkspace(root, 'task-b')
    assert.notEqual(a.dir, b.dir)
    assert.notEqual(a.initialCommit, b.initialCommit)
    assert.deepEqual(listRemotes(a), [])
    assert.deepEqual(listRemotes(b), [])

    const devCommit = commitOnRoleBranch(
      a,
      'developer',
      [{ path: 'index.html', content: '<h1>A</h1>' }],
      'developer feature',
    )
    const testCommit = commitOnRoleBranch(
      a,
      'tester',
      [{ path: 'tests.json', content: '{"passed":true}' }],
      'tester evidence',
    )
    assert.notEqual(devCommit, testCommit)
    assert.equal(gitShow(a.repoDir, 'agent/developer:index.html'), '<h1>A</h1>')
    assert.equal(gitShow(a.repoDir, 'agent/tester:tests.json'), '{"passed":true}')
    assert.equal(gitShow(a.repoDir, 'main:.agentos-baseline.json').includes('task-a'), true)
    assert.throws(() => gitShow(a.repoDir, 'main:index.html'))
    assert.throws(() => gitShow(a.repoDir, 'agent/developer:tests.json'))
    assert.throws(() => gitShow(b.repoDir, 'agent/developer:index.html'))
    assert.throws(() => commitOnRoleBranch(a, '../developer', [{ path: 'x', content: 'x' }], 'bad'), WorkspacePathError)

    const snapshot = materializeCommit(a, devCommit)
    assert.equal(existsSync(join(snapshot, 'index.html')), true)
    assert.equal(readFileSync(join(snapshot, 'index.html'), 'utf8'), '<h1>A</h1>')
    assert.equal(existsSync(join(snapshot, 'tests.json')), false)
    assert.equal(existsSync(join(snapshot, '.git')), false)
    assert.throws(() => materializeCommit(a, 'not-a-sha'), WorkspacePathError)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('T12 清理仅影响目标任务工作空间', () => {
  const root = tempRoot()
  try {
    const a = createWorkspace(root, 'task-a')
    const b = createWorkspace(root, 'task-b')
    assert.equal(existsSync(a.dir), true)
    assert.equal(existsSync(b.dir), true)
    assert.equal(cleanupWorkspace(root, 'task-a'), true)
    assert.equal(existsSync(a.dir), false)
    assert.equal(existsSync(b.dir), true)
    assert.equal(existsSync(join(b.repoDir, '.git')), true)
    assert.equal(cleanupWorkspace(root, 'task-a'), false)
    assert.throws(() => cleanupWorkspace(root, '../outside'), WorkspacePathError)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test(
  'T12 真实容器只挂载指定版本与输出目录，无网络且无法读取宿主/其他工作空间凭据',
  { timeout: 60_000 },
  async (t) => {
    const runtime = detectContainerRuntime()
    if (!runtime.available) {
      t.skip(`Docker runtime unavailable: ${runtime.error}`)
      return
    }
    const root = tempRoot()
    const previousSecret = process.env.AGENTOS_TEST_SECRET
    process.env.AGENTOS_TEST_SECRET = 'host-secret-value'
    try {
      const a = createWorkspace(root, 'task-a')
      const b = createWorkspace(root, 'task-b')
      writeFileSync(join(root, 'host-secret.txt'), 'do-not-read')
      commitOnRoleBranch(b, 'developer', [{ path: 'B_SECRET.txt', content: 'task-b-secret' }], 'b secret')
      const commit = commitOnRoleBranch(
        a,
        'developer',
        [{ path: 'ALLOWED.txt', content: 'task-a' }],
        'a allowed',
      )
      const script = [
        'set -eu',
        'test "$(cat /workspace/ALLOWED.txt)" = "task-a"',
        'test ! -e /workspace/B_SECRET.txt',
        'test ! -e /workspace/host-secret.txt',
        'test ! -e /Users/Project/AgentOS/package.json',
        'test ! -e /var/run/docker.sock',
        'test ! -e /workspaces',
        'if env | grep -q "^AGENTOS_TEST_SECRET="; then echo env-leaked; exit 21; fi',
        'if (echo hack > /workspace/should-fail.txt) 2>/dev/null; then echo workspace-writable; exit 22; fi',
        'echo output-ok > /output/result.txt',
        'if wget -q -T 2 -O /dev/null http://1.1.1.1 2>/dev/null; then echo network-up; exit 23; fi',
        'echo CONTAINER_ISOLATION_OK',
      ].join('\n')
      const result = await runInContainer(a, {
        commit,
        command: ['sh', '-c', script],
        timeoutMs: 30_000,
      })
      assert.equal(result.ok, true, `stdout=${result.stdout}\nstderr=${result.stderr}`)
      assert.match(result.stdout, /CONTAINER_ISOLATION_OK/)
      assert.equal(readFileSync(join(a.outputsDir, 'result.txt'), 'utf8').trim(), 'output-ok')
      assert.equal(existsSync(join(b.outputsDir, 'result.txt')), false)
      assert.equal(existsSync(join(a.repoDir, 'should-fail.txt')), false)
    } finally {
      if (previousSecret === undefined) delete process.env.AGENTOS_TEST_SECRET
      else process.env.AGENTOS_TEST_SECRET = previousSecret
      rmSync(root, { recursive: true, force: true })
    }
  },
)
