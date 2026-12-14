// Run the same probe in a macOS login terminal and a detached non-interactive shell.
import {spawnSync} from 'node:child_process'
import {mkdtempSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs'
import {join, resolve} from 'node:path'
import {userInfo,homedir} from 'node:os'
import {createHash} from 'node:crypto'

const root=resolve(import.meta.dirname,'..')
const digest=s=>createHash('sha256').update(s).digest('hex')
const options={cwd:root,encoding:'utf8',timeout:10000,stdio:['ignore','pipe','pipe']}
const probe=(cmd,args)=>spawnSync(cmd,args,options)

if(process.argv[2]==='sample'){
  const tools={}
  for(const name of ['node','git','codex']){
    const path=probe('/usr/bin/which',[name])
    const version=probe(name,['--version'])
    tools[name]={
      path:path.status===0?path.stdout.trim().replace(homedir(),'~'):null,
      version:version.status===0?version.stdout.trim().split('\n')[0]:null
    }
  }
  const proxyNames=['HTTPS_PROXY','HTTP_PROXY','ALL_PROXY','NO_PROXY']
    .flatMap(k=>[k,k.toLowerCase()]).filter(k=>process.env[k])
  const snapshot={
    user:userInfo().username,tty:!!process.stdin.isTTY,tools,proxyNames,
    pathOrder:(process.env.PATH||'').split(':').map(digest),
    noDaemon:probe('codex',['--no-daemon','exec','--help']).status===0
  }
  writeFileSync(process.argv[3],JSON.stringify(snapshot),{flag:'wx',mode:0o600})
}else{
  const base=join(root,'.runs')
  mkdirSync(base,{recursive:true,mode:0o700})
  const dir=mkdtempSync(join(base,'environment-'))
  function collect(kind,tty){
    const file=join(dir,kind)
    const command='cd "$AGENTOS_PROBE_ROOT" && "$AGENTOS_PROBE_NODE" scripts/environment.mjs sample "$AGENTOS_PROBE_FILE.raw" && /bin/bash -c \'set -e; source scripts/node-env.sh; node scripts/environment.mjs sample "$AGENTOS_PROBE_FILE.ready"\''
    const shell=['/bin/zsh',tty?'-lic':'-lc',command]
    const [cmd,...args]=tty?['/usr/bin/script','-q','/dev/null',...shell]:shell
    const r=spawnSync(cmd,args,{...options,timeout:60000,detached:true,env:{...process.env,PATH:process.env.AGENTOS_ORIGINAL_PATH||process.env.PATH,
      AGENTOS_PROBE_ROOT:root,AGENTOS_PROBE_NODE:process.execPath,AGENTOS_PROBE_FILE:file}})
    if(r.status!==0)throw Error(kind+' shell probe failed: '+(r.error?.message||r.status))
    const load=suffix=>JSON.parse(readFileSync(file+suffix,'utf8'))
    const raw=load('.raw'),ready=load('.ready')
    if(raw.tty!==tty||ready.tty!==tty)throw Error(kind+' unexpected terminal mode')
    return {raw,ready}
  }
  const terminal=collect('terminal',true),background=collect('background',false)
  const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b)
  function compare(stage){
    const a=terminal[stage],b=background[stage]
    const result={
      pathOrderEqual:same(a.pathOrder,b.pathOrder),
      onlyTerminal:a.pathOrder.filter(p=>!b.pathOrder.includes(p)).length,
      onlyBackground:b.pathOrder.filter(p=>!a.pathOrder.includes(p)).length,
      proxyNamesEqual:same(a.proxyNames,b.proxyNames),toolsEqual:same(a.tools,b.tools)
    }
    delete a.pathOrder
    delete b.pathOrder
    return result
  }
  const differences={raw:compare('raw'),ready:compare('ready')}
  const required='v'+readFileSync(join(root,'.nvmrc'),'utf8').trim()
  const ok=differences.ready.toolsEqual&&terminal.ready.user===background.ready.user&&
    terminal.ready.tools.node.version===required&&[terminal.ready,background.ready].every(s=>
      s.noDaemon&&Object.values(s.tools).every(t=>t.path&&t.version))
  const report={ok,required,terminal,background,differences}
  writeFileSync(join(dir,'report.json'),JSON.stringify(report,null,2)+'\n',{mode:0o600})
  console.log('Evidence:',dir)
  console.log(JSON.stringify(report,null,2))
  if(!ok)process.exitCode=1
}
