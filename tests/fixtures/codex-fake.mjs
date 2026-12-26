#!/usr/bin/env node
import { appendFileSync } from 'node:fs'
if (process.env.FAKE_ARGV_LOG) appendFileSync(process.env.FAKE_ARGV_LOG, JSON.stringify(process.argv.slice(2)) + '\n')
let input = ''
for await (const chunk of process.stdin) input += chunk
const emit = (value) => console.log(JSON.stringify(value))
const mode = process.env.FAKE_CODEX_MODE || 'success'

if (mode === 'sensitive-output') {
  emit({ type: 'thread.started', thread_id: '00000000-0000-4000-8000-000000000000' })
  emit({ type: 'item.completed', item: { type: 'agent_message', text: 'synthetic-private-value-for-v16' } })
  emit({ type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } })
} else if (mode === 'long-limit') {
  process.stderr.write('usage_lim')
  await new Promise(resolve => setTimeout(resolve, 30))
  process.stderr.write('it_reached ' + 'x'.repeat(10000) + ' private-diagnostic-marker')
  emit({type:'turn.failed', error:{message:'request failed'}})
  process.exitCode = 1
} else if (mode === 'usage-limit-stderr') {
  console.error('usage_limit_reached')
  emit({ type: 'turn.failed', error: { message: 'request failed' } })
  process.exit(1)
} else if (mode === 'model-not-found') {
  emit({ type: 'error', message: 'model_not_found' })
  emit({ type: 'turn.failed', error: { message: 'request failed' } })
  process.exit(1)
} else if (mode === 'network') {
  emit({ type: 'turn.failed', error: { message: 'connection failed: network down' } })
  process.exit(1)
} else {
  emit({ type: 'thread.started', thread_id: '00000000-0000-4000-8000-000000000000' })
  emit({ type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } })
  process.exit(0)
}
