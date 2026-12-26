import type { DatabaseSync } from 'node:sqlite'
import type { TaskRecord } from '@agentos/db'

type Application = {
  deadline?: (db: DatabaseSync, task: TaskRecord) => unknown
}

// Only registered sources can be claimed. A missing optional application
// must never turn an application task into a local command.
export const applications = new Map<string, Application>([['local', {}]])
if (process.env.AGENTOS_MAKEFUN_ENABLED !== '0') {
  try {
    const { competitionDeadline } = await import('@agentos/makefun')
    applications.set('competition', { deadline: competitionDeadline })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ERR_MODULE_NOT_FOUND') throw error
    console.warn('Competition application unavailable. Its queue will remain pending.')
  }
}
