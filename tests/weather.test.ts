import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdirSync,mkdtempSync,realpathSync,symlinkSync,writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {names,readPage,loadBuild} from '../src/weather.ts'

function workspace(){
  const base=resolve('.runs')
  mkdirSync(base,{recursive:true,mode:0o700})
  return realpathSync(mkdtempSync(join(base,'source-')))
}

test('reject a changed page before browser checks or review',()=>{
  const root=workspace()
  const manifest=names.map(name=>{
    mkdirSync(join(root,name))
    writeFileSync(join(root,name,'index.html'),name.repeat(200))
    const {sha256}=readPage(root,name)
    return {name,sha256}
  })
  writeFileSync(join(root,'build.json'),JSON.stringify(manifest))
  assert.equal(loadBuild(root).pages.length,2)
  writeFileSync(join(root,'A','index.html'),'B'.repeat(200))
  assert.throws(()=>loadBuild(root),/differs/)
})

test('reject a symbolic link outside a developer directory',()=>{
  const root=workspace()
  mkdirSync(join(root,'A'))
  writeFileSync(join(root,'other.html'),'x'.repeat(200))
  symlinkSync('../other.html',join(root,'A','index.html'))
  assert.throws(()=>readPage(root,'A'),/Unexpected weather file path/)
})
