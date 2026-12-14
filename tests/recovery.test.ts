import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {mkdirSync,mkdtempSync,readFileSync,readdirSync,symlinkSync,writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {randomUUID} from 'node:crypto'
import {setTimeout as pause} from 'node:timers/promises'
import {locate} from '../src/recover.ts'
import {run,save,uuid} from '../src/runner.ts'

function setup(){
  const runs=resolve('.runs')
  mkdirSync(runs,{recursive:true,mode:0o700})
  const base=mkdtempSync(join(runs,'restart-'))
  const root=mkdtempSync(join(base,'p0-'))
  const cwd=join(root,'A')
  mkdirSync(cwd)
  return {base,root,cwd,fixture:true,role:'A'}
}

function fresh(code:string,dir:string,expected=0){
  const child=spawnSync(process.execPath,['--input-type=module','-e',code,dir],
    {encoding:'utf8',timeout:6000})
  assert.equal(child.status,expected,child.stderr)
  return child.stdout
}

test('new process finds a task after executor exits between start and completion',async()=>{
  const {base,root}=setup()
  fresh(`import {run} from './src/runner.ts'
    const root=process.argv[1]
    await run({root,cwd:root+'/A',fixture:true,role:'A',prompt:'exit',
      onEvent:kind=>{if(kind==='thread.started')process.exit(23)}})`,root,23)
  const id=readdirSync(root).find(name=>uuid.test(name))!
  const file=join(root,id,'state.json'),before=readFileSync(file,'utf8')
  // Allow the independently launched fixture to exit and be reaped.
  for(let i=0;i<40&&locate(base).records[0]?.observed==='unverified';i++)await pause(50)
  const report=JSON.parse(fresh(`import {locate} from './src/recover.ts'
    console.log(JSON.stringify(locate(process.argv[1])))`,base))
  assert.deepEqual(report.unreadable,[])
  assert.equal(report.records.length,1)
  const job=report.records[0]
  assert.equal(job.id,id)
  assert.equal(job.observed,'interrupted')
  assert.equal(job.status,'running')
  assert.equal(job.hasSession,true)
  assert.equal(job.workspace,'A')
  assert.equal(readFileSync(file,'utf8'),before)
})

test('completed work can be located and resumed across two independent processes',()=>{
  const {root,base}=setup()
  const start=`import {run} from './src/runner.ts'
    const root=process.argv[1], options={root,cwd:root+'/A',role:'A',fixture:true};`
  const first=JSON.parse(fresh(start+`
    console.log(JSON.stringify(await run({...options,prompt:'MARK restart-marker'})))`,root))
  const second=JSON.parse(fresh(start+`
    import {locate} from './src/recover.ts'
    const [record]=locate(root+'/..').records
    console.log(JSON.stringify(await run({...options,prompt:'repeat',resumeFrom:record.id})))`,root))
  assert.equal(second.status,'completed')
  assert.equal(second.parent,first.id)
  assert.equal(second.session,first.session)
  assert.equal(second.output,'restart-marker')
  const report=locate(base,first.id)
  assert.equal(report.records.length,1)
  for(const privateValue of [first.output,first.session,root])assert.ok(!JSON.stringify(report).includes(privateValue))
})

test('unknown or potentially active jobs are never declared interrupted',async()=>{
  const opts=setup()
  const state=await run({...opts,prompt:'ok'})
  const file=join(opts.root,state.id,'state.json')
  for(const pids of [{ownerPid:undefined,childPid:undefined},{ownerPid:process.pid},{childPid:process.pid}]){
    save(file,{...state,status:'running',...pids})
    assert.equal(locate(opts.base).records[0].observed,'unverified')
    assert.throws(()=>run({...opts,prompt:'repeat',resumeFrom:state.id}))
  }
})

test('paused work stays paused across scans without retries',async()=>{
  const opts=setup()
  const state=await run({...opts,prompt:'quota'})
  for(let i=0;i<2;i++){
    const {records}=locate(opts.base)
    assert.equal(records.length,1)
    assert.equal(records[0].observed,'paused')
  }
  assert.throws(()=>run({...opts,prompt:'repeat',resumeFrom:state.id}))
})

test('invalid, linked or mismatched records are isolated from valid ones',async()=>{
  const opts=setup()
  const valid=await run({...opts,prompt:'ok'})
  for(const data of ['{',JSON.stringify(valid)]){
    const dir=join(opts.root,randomUUID())
    mkdirSync(dir)
    writeFileSync(join(dir,'state.json'),data)
  }
  symlinkSync(join(opts.root,valid.id),join(opts.root,randomUUID()))
  const result=locate(opts.base)
  assert.equal(result.unreadable.length,3)
  assert.deepEqual(result.records.map(r=>r.id),[valid.id])
  assert.throws(()=>locate(opts.base,'../../'),/Invalid run ID/)
  assert.deepEqual(locate(opts.base,randomUUID()).records,[])
})
