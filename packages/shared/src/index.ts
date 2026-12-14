export const SERVICE_NAME = 'agentos'
export const PACKAGE_VERSION = '0.2.0'
export const MAKEFUN_PLATFORM = 'make.fun'

export function nowIso(now: Date = new Date()): string {
  return now.toISOString()
}

export function isIsoWithZone(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) &&
    Number.isFinite(Date.parse(value))
  )
}
