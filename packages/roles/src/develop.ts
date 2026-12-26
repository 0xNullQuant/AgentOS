import { runtimeEnv } from '@agentos/shared'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { commitOnRoleBranch, type WorkspaceInfo } from '@agentos/workspaces'
import { testBuild, verifyTests } from '../../../src/p1/web.ts'
import { digest, validate, type Output, type TaskSpec } from './types.ts'

export type DeveloperArtifact = {
  summary: string
  instructions: string
  knownIssues: string[]
  commit: string
  sha256: string
  selfCheck: { missing: string[]; passed: boolean }
}

export type TesterArtifact = Awaited<ReturnType<typeof testBuild>>

function git(cwd: string, ...args: string[]) {
  return execFileSync(
    'git',
    [
      '-c',
      'core.hooksPath=/dev/null',
      '-c',
      'commit.gpgSign=false',
      '-c',
      'user.name=AgentOS',
      '-c',
      'user.email=agentos@localhost',
      ...args,
    ],
    {
      cwd, encoding: 'utf8', timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...runtimeEnv(), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
    },
  ).trim()
}

function gitShowHtml(workspace: WorkspaceInfo, commit: string): string {
  return git(workspace.repoDir, 'show', `${commit}:index.html`)
}

function existingBranchHtml(workspace: WorkspaceInfo, ref: string): string | null {
  try {
    return git(workspace.repoDir, 'show', `${ref}:index.html`)
  } catch {
    return null
  }
}

export function developWeb(
  workspace: WorkspaceInfo,
  task: TaskSpec,
  output: Output<'Developer'>,
  round: number,
): DeveloperArtifact {
  const { html, ...notes } = validate('Developer', output, task)
  const missing = [...new Set(task.requirements.flatMap((r) => [r.target, ...r.click]))].filter(
    (id) => !new RegExp(`\\bid=["']${id}["']`).test(html),
  )
  const currentHtml = existingBranchHtml(workspace, 'agent/developer')
  const commit =
    currentHtml === html
      ? git(workspace.repoDir, 'rev-parse', 'agent/developer')
      : commitOnRoleBranch(
          workspace,
          'developer',
          [{ path: 'index.html', content: html }],
          `Developer round ${round}`,
        )
  return {
    summary: notes.summary,
    instructions: notes.instructions,
    knownIssues: notes.knownIssues,
    commit,
    sha256: digest(html),
    selfCheck: { missing, passed: missing.length === 0 },
  }
}

export async function testWeb(
  workspace: WorkspaceInfo,
  task: TaskSpec,
  developer: DeveloperArtifact,
  plan: Output<'Tester'>,
  round: number,
  signal?: AbortSignal,
  runId?: string,
): Promise<TesterArtifact> {
  const html = gitShowHtml(workspace, developer.commit)
  const webRoot = join(workspace.tmpDir, 'web')
  mkdirSync(webRoot, { recursive: true, mode: 0o700 })
  const repoName = `source-${randomUUID().slice(0, 6)}`
  const repoDir = join(webRoot, repoName)
  mkdirSync(repoDir, { recursive: true, mode: 0o700 })
  git(repoDir, 'init', '-q', '-b', 'task')
  writeFileSync(join(repoDir, 'index.html'), html)
  git(repoDir, 'add', '--', 'index.html')
  git(repoDir, 'commit', '-qm', 'Task snapshot')
  const commit = git(repoDir, 'rev-parse', 'HEAD')
  const build = {
    repository: repoName,
    commit,
    sha256: digest(html),
    html,
    summary: developer.summary,
    instructions: developer.instructions,
    knownIssues: developer.knownIssues,
    selfCheck: developer.selfCheck,
  }
  const tests = await testBuild(webRoot, task, build, plan, signal)
  signal?.throwIfAborted()
  verifyTests(webRoot, task, build, tests)
  // 测试器报告必须指向 Developer 的真实提交，而不是浏览器检查用的临时物化仓库提交
  tests.commit = developer.commit
  if (runId && !/^[a-zA-Z0-9_-]+$/.test(runId)) throw new Error('invalid run id')
  const folder = runId ? `tests-${round}-${runId}` : `tests-${round}`
  const outDir = join(workspace.outputsDir, folder)
  mkdirSync(outDir, { recursive: true, mode: 0o700 })
  for (const row of tests.results) {
    const source = join(webRoot, row.shot)
    const name = basename(row.shot)
    copyFileSync(source, join(outDir, name))
    row.shot = `${folder}/${name}`
  }
  return tests
}
