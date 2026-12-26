import {PermissionDenied} from '@agentos/shared'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {readFileSync,writeFileSync,mkdtempSync} from 'node:fs'
import {join} from 'node:path'
import {launchChrome} from '../weather-check.ts'
import {digest,type Task,type Output,validate} from './roles.ts'
import {cliEnv} from '../runner.ts'

function git(cwd:string,...args:string[]){
  return execFileSync('git',['-c','core.hooksPath=/dev/null','-c','commit.gpgSign=false',
    '-c','user.name=AgentOS','-c','user.email=agentos@localhost',...args],
    {cwd,env:{...cliEnv(),GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1'},timeout:10000,encoding:'utf8'})
}
export function develop(root:string,task:Task,output:Output<'Developer'>){
  const {html,...notes}=validate('Developer',output,task)
  const dir=mkdtempSync(join(root,'source-'))
  git(dir,'init','-q','-b','task')
  writeFileSync(join(dir,'index.html'),html,{flag:'wx'})
  const missing=[...new Set(task.requirements.flatMap(r=>[r.target,...r.click]))]
    .filter(id=>!new RegExp('\\bid=["\']'+id+'["\']').test(html))
  git(dir,'add','--','index.html')
  git(dir,'commit','-qm','Local task snapshot')
  const commit=git(dir,'rev-parse','HEAD').trim()
  assert.equal(git(dir,'show',commit+':index.html'),html)
  return {...notes,repository:dir.slice(root.length+1),commit,sha256:digest(html),
    selfCheck:{missing,passed:!missing.length},html}
}
export type Build=ReturnType<typeof develop>
export function checkout(root:string,build:Build){
  assert.match(build.repository,/^source-[\w-]{6}$/)
  assert.match(build.commit,/^[a-f0-9]{40,64}$/)
  const html=git(join(root,build.repository),'show',build.commit+':index.html')
  assert.equal(digest(html),build.sha256,'wrong commit content')
  assert.equal(html,build.html)
  return html
}

export async function testBuild(root:string,task:Task,build:Build,plan:Output<'Tester'>,signal?:AbortSignal){
  signal?.throwIfAborted()
  const html=checkout(root,build)
  const shots=mkdtempSync(join(root,'shots-'))
  const browser=await launchChrome()
  const abort=()=>{void browser.close().catch(()=>{})}
  signal?.addEventListener('abort',abort,{once:true})
  const results=[]
  const variants=['desktop','mobile',plan.extra] as const
  try{
    for(const variant of variants){
      signal?.throwIfAborted()
      const width=variant==='narrow'?320:variant==='mobile'?390:1280
      const context=await browser.newContext({viewport:{width,height:850},isMobile:width<600,
        hasTouch:width<600,offline:true,acceptDownloads:false,serviceWorkers:'block',locale:'zh-CN'})
      try{
        const url='https://local.test/'
        let networkDenied=false
        await context.route('**/*',r=>{
          if(r.request().url()!==url||r.request().method()!=='GET'){
            networkDenied=true
            return r.abort()
          }
          return r.fulfill({
          contentType:'text/html; charset=utf-8',body:html,
          headers:{'Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; sandbox"}
          })
        })
        const page=await context.newPage()
        page.setDefaultTimeout(2500)
        for(const r of task.requirements){
          signal?.throwIfAborted()
          const steps=[...r.click]
          const file=join(shots,variant+'-'+r.id+'.png')
          let actual='',passed=false,offline=false
          try{
            await page.goto(url,{timeout:5000})
            offline=await page.evaluate(()=>!navigator.onLine)
            if(variant==='repeat'&&steps.length)steps.unshift(steps[0],steps[0])
            for(const id of steps){
              const el=page.locator('#'+id)
              if(variant==='keyboard')await el.press('Enter')
              else if(width<600)await el.tap()
              else await el.click()
            }
            const el=page.locator('#'+r.target)
            assert.equal(await el.count(),1,'Expected one #'+r.target)
            const visible=await el.isVisible()
            const value=(await el.textContent()||'').trim()
            const overflow=await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1)
            actual=JSON.stringify({visible,value:value.slice(0,240),overflow})
            passed=offline&&visible===r.visible&&value.includes(r.expect)&&!overflow
          }catch(e){actual=String(e).split('\n')[0].slice(0,240)}
          if(networkDenied)throw new PermissionDenied('network.request','Tester')
          await page.screenshot({path:file,timeout:6000})
          results.push({variant,width,id:r.id,steps,expected:{visible:r.visible,text:r.expect},
            actual,passed,offline,shot:file.slice(root.length+1),sha256:digest(readFileSync(file))})
        }
      }finally{await context.close()}
    }
  }finally{signal?.removeEventListener('abort',abort);await browser.close()}
  return {commit:build.commit,plan,browser:browser.version(),results,passed:results.every(r=>r.passed)}
}

export function verifyTests(root:string,task:Task,build:Build,tests:Awaited<ReturnType<typeof testBuild>>){
  checkout(root,build)
  assert.equal(tests.commit,build.commit,'stale tests')
  const shots:string[]=[]
  const variants=['desktop','mobile',tests.plan.extra]
  assert.equal(tests.results.length,variants.length*task.requirements.length)
  for(const variant of variants)for(const req of task.requirements){
    const row=tests.results.find(r=>r.id===req.id&&r.variant===variant)
    assert.ok(row,'incomplete test matrix')
    assert.match(row.shot,/^shots-[\w-]{6}\/[\w-]+\.png$/)
    const path=join(root,row.shot)
    assert.equal(digest(readFileSync(path)),row.sha256,'changed screenshot')
    if(row.passed)assert.equal(row.offline,true,'offline status missing')
    if(!row.passed||req===task.requirements.find(r=>JSON.stringify(r.click)===JSON.stringify(req.click)))shots.push(path)
  }
  assert.equal(tests.passed,tests.results.every(r=>r.passed===true))
  return shots
}
