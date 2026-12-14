import {develop,checkout,testBuild,verifyTests,type Build} from './web.ts'
import {basename,join} from 'node:path'
import {copyFileSync,mkdtempSync,unlinkSync} from 'node:fs'
import {save} from '../runner.ts'
import assert from 'node:assert/strict'
import {digest,roles,snapshot,validate,type Role} from './roles.ts'
import {read,init,batch,open,generate} from './session.ts'

async function perform(root:string,role:Role){
  const {task,data}=open(root)
  if(role==='Manager'){
    const {output,commit}=await generate(root,role)
    assert.ok('checks' in output)
    commit({...output,constraints:task.constraints,workflow:roles,permissions:{publish:false,pay:false},
      dependencies:roles.map((name,i)=>({name,requires:roles.slice(Math.max(i-1,0),i)}))})
    assert.equal(output.blockers.length,0,'Manager blocked')
    return
  }
  const plan=data.Manager as {blockers:string[]}|undefined
  assert.ok(plan&&!plan.blockers.length,'Manager plan missing or blocked')
  if(role==='Researcher'||role==='Product'||role==='Designer'){
    const {output,commit}=await generate(root,role)
    commit(output)
    return
  }
  if(role==='Developer'){
    const {output,commit}=await generate(root,role)
    commit(develop(root,task,output))
    return
  }
  const build=data.Developer as Build
  assert.ok(build,'missing development')
  checkout(root,build)
  if(role==='Tester'){
    const {output,commit}=await generate(root,role)
    const tests=await testBuild(root,task,build,output)
    commit(tests)
    console.log('Browser checks',tests.results.filter(r=>r.passed).length,'/',tests.results.length)
    return
  }
  const tests=data.Tester as Awaited<ReturnType<typeof testBuild>>
  assert.ok(tests,'missing tests')
  const images=verifyTests(root,task,build,tests)
  const {output,commit}=await generate(root,role,images)
  verifyTests(root,task,build,tests)
  commit({...output,commit:build.commit})
  console.log('Verdict:',output.verdict)
  if(output.verdict==='block')process.exitCode=2
}

async function main(){
  const [cmd,arg,role]=process.argv.slice(2)
  if(cmd==='list'){
    for(const r of roles){
      const {version,capability,file}=snapshot(r)
      console.log(r,version,capability,file)
    }
  }else if(cmd==='init'){
    console.log(basename(init(read(arg))))
  }else if(cmd==='run'){
    assert.ok(roles.includes(role as Role))
    await perform(batch(arg),role as Role)
  }else if(cmd==='retest'){
    const root=batch(arg)
    const {manifest,data,task}=open(root)
    assert.ok(data.Tester,'No test report to replace')
    const build=data.Developer as Build
    const previous=data.Tester as Awaited<ReturnType<typeof testBuild>>
    assert.equal(previous.commit,build.commit,'stale test plan')
    const plan=validate('Tester',previous.plan,task)
    const tests=await testBuild(root,task,build,plan)
    verifyTests(root,task,build,tests)
    assert.deepEqual(open(root).manifest,manifest,'batch changed')
    const archive=mkdtempSync(join(root,'history-'))
    const files=data.Reviewer?['tests.json','review.json']:['tests.json']
    for(const file of ['manifest.json',...files])copyFileSync(join(root,file),join(archive,file))
    manifest.entries=manifest.entries.slice(0,roles.indexOf('Reviewer'))
    manifest.entries.at(-1)!.artifactHash=digest(JSON.stringify(tests))
    save(join(root,'tests.json'),tests)
    save(join(root,'manifest.json'),manifest)
    if(data.Reviewer)unlinkSync(join(root,'review.json'))
    console.log('Reused Tester plan. Browser checks:',tests.results.filter(r=>r.passed).length,'/',tests.results.length)
    if(!tests.passed)process.exitCode=2
  }else if(cmd==='demo'){
    const root=init(read(arg))
    console.log(basename(root))
    for(const r of roles)await perform(root,r)
  }else throw Error('Usage: p1 list | init task.json | run p1-xxxxxx Role | retest p1-xxxxxx | demo task.json')
}
main().catch(e=>{console.error(e.message);process.exitCode=1})
