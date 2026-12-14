import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,readFileSync,mkdirSync} from 'node:fs'
import {resolve,join} from 'node:path'
import {run,Lines,reason,cliEnv} from '../src/runner.ts'
const base=resolve('.runs')
mkdirSync(base,{recursive:true})
const root=mkdtempSync(join(base,'tests-'))
function opts(prompt:string){
  return {root,cwd:mkdtempSync(join(root,'sandbox-')),prompt,role:'developer',fixture:true}
}
test('JSONL partial, CRLF, blank and joined events',()=>{
  const lines=new Lines(),out:string[]=[]
  for(const part of ['{"msg":"中','文"}\r\n\n{}\n{"ok":','true}\n'])lines.accept(part,l=>out.push(l))
  assert.deepEqual(out,['{"msg":"中文"}','{}','{"ok":true}'])
})
test('trailing line, stdout isolated from stderr, real usage fields',async()=>{
  const r=await run(opts('中文消息'))
  assert.equal(r.output,'中文消息')
  assert.equal(r.status,'completed')
  assert.equal(r.usage?.input_tokens,9)
  const data=readFileSync(join(root,r.id,'events.jsonl'),'utf8')
  assert.ok(!data.includes('diagnostic')&&!data.includes('中文消息'))
})
test('unknown usage is null',async()=>assert.equal((await run(opts('unknown'))).usage,null))
for(const [input,status,error] of [['invalid','failed','protocol'],['quota','paused','limit'],['empty','failed','incomplete'],['exit','failed','cli']]){
  test(input+' -> '+status,async()=>{
    const r=await run(opts(input))
    assert.equal(r.status,status);assert.equal(r.reason,error)
  })
}
test('cancel running process',async()=>{
  const c=new AbortController()
  const r=await run({...opts('wait'),signal:c.signal,onEvent:()=>c.abort(),timeoutMs:3000})
  assert.equal(r.status,'cancelled')
})
test('timeout',async()=>assert.equal((await run({...opts('wait'),timeoutMs:250})).status,'timeout'))
test('parallel workspaces and disk resume',async()=>{
  const a=opts('MARK one'),b=opts('MARK two')
  const [x,y]=await Promise.all([run(a),run(b)])
  assert.ok(x.started<y.ended!&&y.started<x.ended!)
  assert.notEqual(x.session,y.session)
  assert.equal(readFileSync(join(b.cwd,'marker.txt'),'utf8'),'two')
  const z=await run({...a,prompt:'repeat',resumeFrom:x.id})
  assert.equal(z.output,'one');assert.equal(z.session,x.session)
  assert.throws(()=>run({...b,resumeFrom:x.id}),/mismatch/)
  assert.throws(()=>run({...a,role:'review',resumeFrom:x.id}),/mismatch/)
  assert.throws(()=>run({...a,resumeFrom:'../'}),/Invalid/)
})
test('credential filtering and failure types',()=>{
  assert.ok(!('OPENAI_API_KEY' in cliEnv()))
  assert.equal(reason('Operation not permitted'),'permissions')
  assert.equal(reason('not logged in'),'login')
  assert.equal(reason('rate limit'),'limit')
  assert.equal(reason('dns error'),'network')
})
