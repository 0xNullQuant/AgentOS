import { existsSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { PermissionDenied } from '@agentos/shared'
import type { CliPlan } from './execution.ts'

// Paths are passed as parameters, never interpolated into the profile.
// System libraries and metadata are needed by the dynamic loader and Node.
const profile = `(version 1)
(deny default)
(allow process-exec (literal (param "EXE")))
(allow sysctl-read file-read-metadata)
(allow file-read* (literal "/") (subpath "/System") (subpath "/usr/lib") (subpath "/usr/share") (literal "/dev/urandom") (literal "/dev/random") (literal (param "EXE")) (literal (param "SCRIPT")) (subpath (param "DIR")))
(allow file-read* file-write* (literal "/dev/null"))
(allow file-write* (subpath (param "DIR")))
(deny file-read* file-write* (subpath (param "GIT")))
`

export function sandboxCommand(plan: CliPlan, cwd: string) {
  const { command, args } = plan.job
  if (process.platform !== 'darwin') {
    // Only fixed built-ins are trusted on platforms without this backend.
    if (plan.type === 'legacy.cli') throw new PermissionDenied('process.sandbox')
    return { command, args }
  }
  const sandbox = '/usr/bin/sandbox-exec'
  if (!existsSync(sandbox)) throw new PermissionDenied('process.sandbox')
  const dir = realpathSync.native(cwd)
  const binary = realpathSync.native(command)
  const script = plan.type === 'markdown.headings' ? args[0] : plan.readScript
  const read = script ? realpathSync.native(script) : binary
  return {
    command: sandbox,
    args: [
      '-D', 'EXE=' + binary, '-D', 'DIR=' + dir, '-D', 'SCRIPT=' + read, '-D', 'GIT=' + join(dir, '.git'),
      '-p', profile + (plan.allowFork ? '(allow process-fork)' : ''), binary, ...args,
    ],
  }
}
