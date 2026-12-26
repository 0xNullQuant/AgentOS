export const toolActions = [
  'workspace.read', 'workspace.write', 'process.run', 'process.fork',
  'model.invoke', 'repository.commit', 'browser.offline', 'network.request', 'external.write',
] as const
export type ToolAction = (typeof toolActions)[number]
export type Denial = ToolAction | 'policy.invalid' | 'workspace.path' | 'process.sandbox' | 'credential.exposure'

export class PermissionDenied extends Error {
  readonly action: Denial
  readonly actor: string
  constructor(action: Denial, actor = 'Worker') {
    super('permission_denied')
    this.action = action
    this.actor = actor
  }
}

// Check both the original text and parsed objects. Never include the matched
// string in an exception, persisted diagnostic or event.
export function containsCredential(text: string): boolean {
  if (/-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----|\bBearer\s+[\w.~-]{8,}|\b(?:sk-|ghp_|github_pat_)[\w-]{12,}/i.test(text)) return true
  if (/(?:api[_-]?key|password|access[_-]?token|client[_-]?secret)["']?\s*[:=]\s*["']?[^\s"',}]{6,}/i.test(text)) return true
  return Object.entries(process.env).some(([name, value]) =>
    /(?:^|_)(?:TOKEN|PASSWORD|SECRET|API_KEY|PRIVATE_KEY|CREDENTIALS?|AUTHORIZATION)$/i.test(name) &&
    value !== undefined && value.length >= 6 && (text.includes(value) || text.includes(JSON.stringify(value).slice(1, -1))))
}

export function assertNoCredentials(value: unknown, actor = 'Worker') {
  if (containsCredential(typeof value === 'string' ? value : JSON.stringify(value) ?? '')) {
    throw new PermissionDenied('credential.exposure', actor)
  }
}

export function runtimeEnv(): Record<string, string> {
  return Object.fromEntries(['PATH','LANG','LC_ALL','TZ','TMPDIR','HOME','USER','LOGNAME']
    .flatMap(key => process.env[key] ? [[key, process.env[key]!]] : []))
}
