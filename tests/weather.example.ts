import {resolve,join} from 'node:path'
import {readFileSync,mkdirSync,mkdtempSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {checkWeather} from '../src/weather-check.ts'
import assert from 'node:assert/strict'

const base=resolve('.runs')
mkdirSync(base,{recursive:true,mode:0o700})
const out=mkdtempSync(join(base,'example-'))
console.log('Evidence:',out)
const html=readFileSync('examples/weather/index.html','utf8')
const sha256=createHash('sha256').update(html).digest('hex')
const report=await checkWeather([{name:'B',html,sha256}],out,[
  {width:1280,height:900},{width:390,height:844},{width:320,height:740}
])
assert.ok(report.ok,'See tests.json in '+out)
