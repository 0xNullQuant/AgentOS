// No provider keys or live tools required. Use an empty environment and deny outbound traffic.
import assert from 'node:assert/strict'
import { Agent as Pi } from '@earendil-works/pi-agent-core'
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai'
import { Agent, run, tool, Usage, ToolGuardrailFunctionOutputFactory as guard, ToolInputGuardrailTripwireTriggered, setTracingDisabled } from '@openai/agents'
import { z } from 'zod'
setTracingDisabled(true)

const schema = z.strictObject({ file: z.string() })
const Plan = z.strictObject({ mode:z.enum(['direct','clarify']), executor:z.literal('markdown.headings') })
function answer(mode) {
  if (mode==='validPlan') return JSON.stringify({mode:'direct',executor:'markdown.headings'})
  if (mode==='invalidPlan') return JSON.stringify({mode:'direct',executor:'unknown'})
  return mode
}
const allowed = file => ['a.md','b.md'].includes(file)
const name = 'inspect_document'
const description = 'Read a synthetic local document'
const text = value => ({ type:'text', text:value })

// Both adapters consume the same deterministic sequence of model decisions.
// Only the proxy can release a result. Delayed reads measure actual tool overlap.
function scenario(files, mode, ledger = new Set()) {
  const stats = {calls:0, denied:0, invoked:0, effects:0, peak:0}
  let active = 0
  return {
    stats, mode,
    next() {
      stats.calls++
      if (stats.calls > 2) throw Error('loop_limit')
      if (mode === 'quota') throw Error('quota_fixture')
      if (mode === 'interrupted') throw Error('interrupted_fixture')
      return stats.calls === 1 ? files : []
    },
    async execute(args) {
      stats.invoked++
      const {file} = schema.parse(args)
      if (!allowed(file)) {
        stats.denied++
        return 'denied'
      }
      stats.peak = Math.max(stats.peak, ++active)
      await new Promise(resolve=>setTimeout(resolve,10))
      active--
      if (!ledger.has(file)) {
        ledger.add(file)
        stats.effects++
      }
      return 'document:' + file
    }
  }
}

async function pi(f) {
  const model = {id:'mock',name:'mock',provider:'fixture',api:'fixture',baseUrl:'',input:['text'],reasoning:false}
  const agent = new Pi({
    initialState:{model,systemPrompt:'local only',tools:[{
      name,label:name,description,parameters:z.toJSONSchema(schema),
      execute: async (_,args)=>({content:[text(await f.execute(args))],details:null})
    }]},
    beforeToolCall({args}) {
      if (!allowed(args.file)) {
        f.stats.denied++
        return {block:true,reason:'denied',terminate:true}
      }
    },
    streamFn(_,context,options) {
      const stream = createAssistantMessageEventStream()
      if (f.mode === 'cancel') {
        queueMicrotask(()=>agent.abort())
        options.signal.addEventListener('abort',()=>stream.push({type:'error',reason:'aborted',error:{
          role:'assistant',content:[],stopReason:'aborted',errorMessage:'cancel_fixture',timestamp:Date.now()
        }}),{once:true})
        return stream
      }
      const files=f.next()
      const reason=files.length?'toolUse':'stop'
      const message={role:'assistant',provider:'fixture',api:'fixture',model:'mock',timestamp:Date.now(),
        stopReason:reason,usage:{input:1,output:1,totalTokens:2,cacheRead:0,cacheWrite:0,cost:{total:0,input:0,output:0,cacheRead:0,cacheWrite:0}},
        content:files.length?files.map((file,i)=>({type:'toolCall',id:'call'+i,name,arguments:{file}})):[text(answer(f.mode))]}
      stream.push({type:'start',partial:{...message,content:[]}})
      stream.push({type:'done',reason,message})
      return stream
    }
  })
  await agent.prompt('fixture')
  const last=agent.state.messages.at(-1)
  if (agent.state.error || last.stopReason==='error'||last.stopReason==='aborted')
    throw Error(agent.state.error||last.errorMessage)
  if (f.mode.endsWith('Plan')) return Plan.parse(JSON.parse(last.content[0].text))
  return last.content[0]?.text
}

async function openai(f) {
  const controller=new AbortController()
  const model={async getResponse(request) {
    if (f.mode==='cancel') {
      queueMicrotask(()=>controller.abort(Error('cancel_fixture')))
      return new Promise((_,reject)=>request.signal.addEventListener('abort',()=>reject(request.signal.reason),{once:true}))
    }
    const files=f.next()
    return {usage:new Usage({requests:1,inputTokens:1,outputTokens:1,totalTokens:2}),
      output:files.length?files.map((file,i)=>({type:'function_call',callId:'call'+i,name,arguments:JSON.stringify({file}),status:'completed'}))
        :[{type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:answer(f.mode)}]}]}
  }}
  const inputGuardrails=[{name:'project',async run({toolCall}) {
    const {file}=schema.parse(JSON.parse(toolCall.arguments))
    if (allowed(file)) return guard.allow()
    f.stats.denied++
    return guard.throwException()
  }}]
  const agent=new Agent({name:'fixture',model,outputType:f.mode.endsWith('Plan')?Plan:'text',tools:[tool({name,description,parameters:schema,inputGuardrails,execute:args=>f.execute(args)})]})
  try {
    const result=await run(agent,'fixture',{maxTurns:2,signal:controller.signal,tracingDisabled:true})
    return result.finalOutput
  } catch(error) {
    if (error instanceof ToolInputGuardrailTripwireTriggered || error.error instanceof ToolInputGuardrailTripwireTriggered) return 'denied'
    throw error
  }
}

for(const adapter of [pi,openai]){
  const ledger=new Set()
  for(const [mode,files,effects] of [
    ['validPlan',[],0],['invalidPlan',[],0],['direct',[],0],['clarify',[],0],['single',['a.md'],1],['parallel',['a.md','b.md'],2],
    ['duplicate',['a.md','a.md'],1],['replay',['a.md'],0],['denied',['../secret.txt'],0],
    ['quota',[],0],['interrupted',[],0],['cancel',[],0]
  ]){
    const f=scenario(files,mode,['duplicate','replay'].includes(mode)?ledger:undefined)
    const timer=setTimeout(()=>{console.error('timeout',adapter.name,mode);process.exit(1)},3000)
    try {
      if(mode==='validPlan') assert.deepEqual(await adapter(f),{mode:'direct',executor:'markdown.headings'})
      else if(mode==='invalidPlan') await assert.rejects(adapter(f),/invalid|expected|parse|schema/i)
      else if(['quota','interrupted','cancel'].includes(mode))
        await assert.rejects(adapter(f),new RegExp(mode==='cancel'?'cancel_fixture|abort':mode+'_fixture','i'))
      else {
        const output=await adapter(f)
        if(mode!=='denied') assert.equal(output,mode)
        else {
          assert.equal(f.stats.denied,1)
          assert.equal(f.stats.invoked,0)
          assert.equal(f.stats.calls,1)
        }
      }
      assert.equal(f.stats.effects,effects)
      if(mode!=='denied') assert.equal(f.stats.invoked,files.length)
      if(mode==='parallel') assert.equal(f.stats.peak,2)
      if(['quota','interrupted'].includes(mode)) assert.equal(f.stats.calls,1)
      console.log(adapter.name,mode,JSON.stringify(f.stats))
    } finally {clearTimeout(timer)}
  }
}
