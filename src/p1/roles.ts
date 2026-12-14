import {z} from 'zod'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'

export const roles=['Manager','Researcher','Product','Designer','Developer','Tester','Reviewer'] as const
export type Role=typeof roles[number]
export const files:Record<Role,string>={Manager:'plan',Researcher:'research',Product:'product',
  Designer:'design',Developer:'development',Tester:'tests',Reviewer:'review'}
const text=z.string().trim().min(1)
const key=text.regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/)
const list=z.array(text)
const obj=z.strictObject
export const taskSchema=obj({
  title:text,goal:text,constraints:list.min(1),
  sources:z.array(obj({id:key,text})),
  requirements:z.array(obj({id:key,text,target:key,click:z.array(key).max(5),expect:text,visible:z.boolean()})).min(1).max(30)
}).superRefine((t,ctx)=>{
  for(const rows of [t.sources,t.requirements]){
    if(new Set(rows.map(x=>x.id)).size!==rows.length)ctx.addIssue({code:'custom',message:'duplicate ID'})
  }
})
export type Task=z.infer<typeof taskSchema>
export const schemas={
  Manager:obj({objective:text,checks:z.array(obj({id:key,check:text,owner:z.enum(roles)})),deliverables:list.min(1),blockers:list}),
  Researcher:obj({facts:z.array(obj({sourceId:key,quote:text,finding:text})),assumptions:list,unknowns:list,directions:list.min(1)}),
  Product:obj({audience:text,journey:list.min(1),features:list.min(1),nonGoals:list.min(1),
    scenarios:z.array(obj({id:key,priority:z.literal('must'),given:text,when:text,then:text}))}),
  Designer:obj({layout:text,visuals:text,mobile:text,focus:text,motion:text,assets:list.min(1),
    states:z.array(obj({state:z.enum(['initial','interaction','result','error']),feedback:text,screenshot:text}))}),
  Developer:obj({html:text.max(120000),summary:text,instructions:text,knownIssues:list}),
  Tester:obj({cases:z.array(obj({id:key,setup:text,steps:list.min(1),expected:text,impact:text})),
    extra:z.enum(['keyboard','narrow','repeat']),risk:text}),
  Reviewer:obj({verdict:z.enum(['pass','block']),summary:text,
    coverage:z.array(obj({id:key,met:z.boolean(),evidence:text})),
    issues:z.array(obj({severity:z.enum(['blocker','suggestion']),location:text,evidence:text,
      owner:z.enum(['Manager','Researcher','Product','Designer','Developer','Tester']),fix:text}))})
}
export type Output<R extends Role>=z.infer<(typeof schemas)[R]>
export const digest=(data:string|Buffer)=>createHash('sha256').update(data).digest('hex')
export function snapshot(role:Role){
  const name='agentos-'+role.toLowerCase()
  const skill=readFileSync(join(import.meta.dirname,'../../skills',name,'SKILL.md'),'utf8')
  const version=skill.match(/^  version: "([0-9]+\.[0-9]+\.[0-9]+)"$/m)?.[1]
  assert.ok(version&&skill.includes('name: '+name+'\n'),'invalid skill')
  const schema=z.toJSONSchema(schemas[role])
  const capability=role==='Developer'?'local-html-commit':role==='Tester'?'offline-browser':'report-only'
  return {role,version,skill,schema,capability,file:files[role]+'.json',sandbox:'read-only'}
}
function match(actual:string[],expected:string[]){
  assert.deepEqual([...actual].sort(),[...expected].sort(),'missing, duplicate or unknown coverage')
}
export function validate<R extends Role>(role:R,input:unknown,task:Task,testPassed?:boolean):Output<R>{
  const result=schemas[role].parse(input)
  const ids=task.requirements.map(r=>r.id)
  if('checks' in result)match(result.checks.map(x=>x.id),ids)
  if('facts' in result){
    for(const fact of result.facts)assert.ok(task.sources.some(s=>s.id===fact.sourceId&&s.text.includes(fact.quote)),'unknown source or quote')
  }
  if('scenarios' in result)match(result.scenarios.map(x=>x.id),ids)
  if('states' in result)match(result.states.map(x=>x.state),['initial','interaction','result','error'])
  if('html' in result){
    assert.match(result.html,/^<!doctype html>/i)
    assert.doesNotMatch(result.html,/<\s*(script|iframe|object|embed|base|form|link|a|foreignObject|frame|audio|video)\b|\bon\w+\s*=|\b(?:src|href|action|http-equiv|srcset)\s*=|@import|url\s*\(\s*["']?[^#\s"']/i,'active or external content')
  }
  if('cases' in result)match(result.cases.map(x=>x.id),ids)
  if('verdict' in result){
    match(result.coverage.map(x=>x.id),ids)
    const blockers=result.issues.some(i=>i.severity==='blocker')
    if(result.verdict==='pass')assert.ok(testPassed===true&&!blockers&&result.coverage.every(x=>x.met),'pass requires complete passing evidence')
    else assert.ok(blockers,'missing blocker')
  }
  return result as Output<R>
}
