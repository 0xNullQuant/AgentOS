import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdirSync,mkdtempSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {checkWeather} from '../src/weather-check.ts'

const dir=resolve('.runs')
mkdirSync(dir,{recursive:true,mode:0o700})
const html=`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>@keyframes blink{to{opacity:.7}}[data-weather]{animation:blink 1s infinite}
@media(prefers-reduced-motion:reduce){[data-weather]{animation:none}}</style>
<button data-city="北京">北京</button><button data-city="上海">上海</button><button data-city="广州">广州</button>
<div data-weather>晴</div><span data-temp></span><div data-trend><svg width="90" height="20"><path d="M0 0 L60 20" stroke="red"/></svg><span></span></div>
<script>
const buttons=[...document.querySelectorAll('button')];
buttons.forEach((b,i)=>b.onclick=()=>{
  const n=[26,21,30][i]
  buttons.forEach(x=>x.setAttribute('aria-pressed',x===b))
  document.querySelector('[data-weather]').setAttribute('aria-label',['晴','雨','多云'][i])
  document.querySelector('path').setAttribute('d','M0 0 L60 '+(n-15))
  document.querySelector('[data-temp]').textContent=n+'°'
  document.querySelector('[data-trend] span').textContent=Array.from({length:6},(_,k)=>n+k+'°').join(' ')
})
buttons[0].click()
</script>`

test('uses desktop and touch controls and rejects a stale hourly forecast',async()=>{
  const out=mkdtempSync(join(dir,'browser-'))
  const report=await checkWeather([
    {name:'A',html,sha256:'fixture'},
    {name:'B',html:html.replace('n+k','26+k'),sha256:'fixture'}
  ],out)
  assert.equal(report.ok,false)
  assert.deepEqual(report.checks.map(c=>c.ok),[true,true,false,false])
  for(const check of report.checks.slice(2))assert.match(check.errors[0],/城市趋势未更新/)
})
