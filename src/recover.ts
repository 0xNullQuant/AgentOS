import {lstatSync, readFileSync, readdirSync, realpathSync} from 'node:fs'
import {basename,join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {uuid,type State} from './runner.ts'

const statuses=new Set(['running','completed','cancelled','timeout','paused','failed'])
const batch=/^p0-[\w-]{6}$/

// A PID may be reused. Only ESRCH establishes that the recorded process is absent.
function absent(pid:number|undefined){
  if(!pid||!Number.isSafeInteger(pid)||pid<=0||pid>2147483647)return false
  try{process.kill(pid,0);return false}
  catch(err){return (err as NodeJS.ErrnoException).code==='ESRCH'}
}

function readRecord(root:string,id:string){
  const dir=join(root,id),file=join(dir,'state.json')
  if(!lstatSync(dir).isDirectory()||!lstatSync(file).isFile())throw Error('Invalid record')
  const state:State=JSON.parse(readFileSync(file,'utf8'))
  const {role,mode,cwd,status,session,parent,started,ended}=state
  if(state.id!==id||!statuses.has(status)||!['live','fixture'].includes(mode)||
    typeof role!=='string'||!role||!Number.isSafeInteger(started)||
    (session!==null&&(typeof session!=='string'||!uuid.test(session)))||
    (parent!==undefined&&(typeof parent!=='string'||!uuid.test(parent)))||
    (status==='completed'&&!session)||
    (status!=='running'&&(!Number.isSafeInteger(ended)||ended!<started))||
    typeof cwd!=='string'||cwd!==join(root,basename(cwd))||basename(cwd)==='..'){
    throw Error('Invalid record')
  }
  let workspaceAvailable=false
  try{workspaceAvailable=lstatSync(cwd).isDirectory()}catch{}
  // A missing launcher does not imply its detached CLI also stopped.
  const observed=status!=='running'?status:
    absent(state.ownerPid)&&absent(state.childPid)?'interrupted':'unverified'
  return {batch:basename(root),id,role,mode,workspace:basename(cwd),workspaceAvailable,
    status,observed,hasSession:!!session,parent,started,ended}
}

export function locate(base:string,filter?:string){
  if(filter&&!uuid.test(filter))throw Error('Invalid run ID')
  const records:ReturnType<typeof readRecord>[]=[]
  const unreadable:string[]=[]
  const canonical=realpathSync(base)
  for(const entry of readdirSync(canonical,{withFileTypes:true})){
    if(!batch.test(entry.name)||!entry.isDirectory())continue
    const root=join(canonical,entry.name)
    let ids:string[]
    try{ids=readdirSync(root)}catch{unreadable.push(entry.name);continue}
    for(const id of ids){
      if(!uuid.test(id)||(filter&&id!==filter))continue
      try{records.push(readRecord(root,id))}
      catch{unreadable.push(join(entry.name,id))}
    }
  }
  records.sort((a,b)=>b.started-a.started)
  return {records,unreadable}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    if(process.argv.length>3)throw Error('Usage: recover [run-id]')
    const id=process.argv[2]
    const report=locate(resolve(import.meta.dirname,'../.runs'),id)
    console.log(JSON.stringify(report,null,2))
    if(report.unreadable.length||(id&&report.records.length!==1))process.exitCode=1
  }catch(e){
    console.error(e instanceof Error?e.message:'Unable to read run records')
    process.exitCode=1
  }
}
