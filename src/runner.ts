import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFileSync, mkdirSync, writeFileSync, renameSync, realpathSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export type Job = {
  root:string; cwd:string; prompt:string; role:string; timeoutMs?:number
  resumeFrom?:string; signal?:AbortSignal; model?:string; writable?:boolean
  effort?:string; fixture?:boolean; images?:string[]; outputSchema?:string; onEvent?:(type:string)=>void
}
type Usage = Record<string,number>
export type State = {
  ownerPid?:number; childPid?:number
  id:string; role:string; cwd:string; mode:'fixture'|'live'; model:string; started:number
  status:'running'|'completed'|'cancelled'|'timeout'|'paused'|'failed'
  session:string|null; usage:Usage|null; output:string; reason:string|null
  ended?:number; code?:number|null; parent?:string
}
export function save(file:string,value:unknown){
  const tmp=file+'.'+randomUUID()
  writeFileSync(tmp,JSON.stringify(value,null,2)+'\n',{mode:0o600})
  renameSync(tmp,file)
}
export function cliEnv(){
  const env={...process.env}
  for(const key of Object.keys(env)){
    if(/(_TOKEN|_PASSWORD|_SECRET|_API_KEY|_PRIVATE_KEY)$|^CODEX_(SESSION_ID|THREAD_ID|TOOL_CALL_ID)$/.test(key))delete env[key]
  }
  return env
}
export function reason(msg:string){
  if(/usage_limit_reached|usage limit|rate.limit|quota exceeded|\b429\b|model_paused|\bquota\b/i.test(msg))return 'limit'
  if(/not logged in|unauthorized|please log in|\b401\b/i.test(msg))return 'login'
  if(/operation not permitted|permission denied|unable to open database/i.test(msg))return 'permissions'
  if(/not supported|model_not_found/i.test(msg))return 'unsupported'
  if(/connection failed|network|dns error/i.test(msg))return 'network'
  return 'cli'
}
function failureRank(reason:string){
  if(reason==='limit')return 3
  if(['login','permissions','unsupported','spawn','stdin','protocol'].includes(reason))return 2
  return 1
}
function pickFailure(failure:string, stderrReason:string, bad:boolean, code:number|null):string{
  const recognizedStderr = stderrReason !== 'cli' ? stderrReason : ''
  const candidates:string[] = [failure, recognizedStderr]
  if(bad)candidates.push('protocol')
  const present = candidates.filter(Boolean)
  if(present.length===0)return code===0?'incomplete':'cli'
  let best = present[0]
  for (const current of present.slice(1)) {
    if (failureRank(current) > failureRank(best)) best = current
  }
  return best
}
function mergeFailure(current:string, incoming:string):string{
  if(!current)return incoming
  if(!incoming)return current
  return failureRank(incoming)>failureRank(current)?incoming:current
}
export class Lines {
  pending=''
  accept(chunk:string,fn:(line:string)=>void){
    const parts=(this.pending+chunk).split('\n')
    this.pending=parts.pop()!
    for(const part of parts)if(part.trim())fn(part.trim())
  }
}
export const uuid=/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
export function run(j:Job):Promise<State>{
  const id=randomUUID(), cwd=realpathSync(j.cwd)
  const dir=join(j.root,id), file=join(dir,'state.json')
  const state:State={id,cwd,ownerPid:process.pid,role:j.role,model:j.model||'gpt-6.2-sol',started:Date.now(),
    status:'running',session:null,usage:null,output:'',reason:null,mode:j.fixture?'fixture':'live',parent:j.resumeFrom}
  if(j.resumeFrom){
    if(!uuid.test(j.resumeFrom))throw Error('Invalid run ID')
    const prior:State=JSON.parse(readFileSync(join(j.root,j.resumeFrom,'state.json'),'utf8'))
    if(prior.id!==j.resumeFrom||prior.cwd!==cwd||prior.role!==j.role||prior.mode!==state.mode||!prior.session||!uuid.test(prior.session))
      throw Error('Session binding mismatch')
    if(prior.status!=='completed')throw Error('Only completed jobs may be resumed')
    state.session=prior.session
  }
  mkdirSync(dir,{recursive:true,mode:0o700})
  save(file,state)
  const args=['--no-daemon','exec','--json','--sandbox',j.writable?'workspace-write':'read-only','--model',state.model]
  if(j.effort)args.push('-c',`model_reasoning_effort=${j.effort}`)
  if(j.outputSchema){
    if(j.writable||j.resumeFrom)throw Error('Structured roles require a fresh read-only session')
    args.push('--disable','shell_tool','--disable','unified_exec',
      '-c','web_search="disabled"','--output-schema',j.outputSchema)
  }
  for(const path of j.images||[])args.push('--image',path)
  if(state.session)args.push('resume',state.session)
  args.push('-')
  if(j.signal?.aborted){
    state.status='cancelled';state.ended=Date.now();save(file,state);return Promise.resolve(state)
  }
  return new Promise(resolve=>{
    const customBin = !j.fixture && process.env.AGENTOS_CODEX_BIN
    const command = j.fixture ? process.execPath : (customBin || 'codex')
    const spawnArgs = j.fixture ? [join(import.meta.dirname,'../tests/fixture.mjs'),...args] : customBin ? [] : args
    const child=spawn(command,spawnArgs,
      {cwd,env:cliEnv(),detached:true,stdio:['pipe','pipe','pipe']})
    if(child.pid){
      state.childPid=child.pid
      save(file,state)
    }
    const lines=new Lines()
    let stderr='',bad=false,done=false,failure='',stop:'cancelled'|'timeout'|undefined
    let kill:ReturnType<typeof setTimeout>|undefined
    function signal(sig:NodeJS.Signals){
      if(child.pid)try{process.kill(-child.pid,sig)}catch{child.kill(sig)}
    }
    function halt(kind:'cancelled'|'timeout'){
      if(stop)return
      stop=kind;signal('SIGTERM');kill=setTimeout(()=>signal('SIGKILL'),1000)
    }
    const abort=()=>halt('cancelled')
    j.signal?.addEventListener('abort',abort,{once:true})
    const timer=setTimeout(()=>halt('timeout'),j.timeoutMs??90000)
    function parse(line:string){
      let e
      try{e=JSON.parse(line)}catch{bad=true;return}
      if(typeof e?.type!=='string'){bad=true;return}
      // Keep event metadata only. Tool outputs and stderr may contain credentials.
      const type=e.type
      appendFileSync(join(dir,'events.jsonl'),JSON.stringify({at:Date.now(),type})+'\n',{mode:0o600})
      if(type==='thread.started'){
        if(!uuid.test(e.thread_id)||state.session&&e.thread_id!==state.session)bad=true
        else {state.session=e.thread_id;save(file,state)}
      }
      if(type==='item.completed'&&e.item?.type==='agent_message'&&typeof e.item.text==='string')state.output=e.item.text
      if(type==='turn.completed'){
        done=true
        if(e.usage&&typeof e.usage==='object'){
          const entries=Object.entries(e.usage).filter(([k,v])=>k.endsWith('_tokens')&&typeof v==='number'&&v>=0)
          if(entries.length)state.usage=Object.fromEntries(entries) as Usage
        }
      }
      if(type==='turn.failed'||type==='error'){
        const classified=reason(JSON.stringify(e))
        // 不可重试/暂停类错误不能被后续普通错误覆盖
        if(!failure||failureRank(classified)>failureRank(failure))failure=classified
      }
      j.onEvent?.(type)
    }
    child.stdout.setEncoding('utf8').on('data',s=>lines.accept(s,parse))
    child.stderr.setEncoding('utf8').on('data',s=>{stderr=(stderr+s).slice(-8192)})
    child.on('error',()=>{failure=mergeFailure(failure,'spawn')})
    child.stdin.on('error',()=>{failure=mergeFailure(failure,'stdin')})
    child.stdin.end(j.prompt)
    child.once('close',code=>{
      clearTimeout(timer);clearTimeout(kill)
      if(stop)signal('SIGKILL')
      j.signal?.removeEventListener('abort',abort)
      lines.accept('\n',parse)
      state.ended=Date.now();state.code=code
      const stderrReason = reason(stderr)
      if(stop)state.status=stop
      else if(code===0&&!failure&&!bad&&done&&state.session&&state.output.trim()&&failureRank(stderrReason)<2)state.status='completed'
      else{
        state.reason=pickFailure(failure, stderrReason, bad, code)
        state.status=state.reason==='limit'?'paused':'failed'
      }
      save(file,state);resolve(state)
    })
  })
}
