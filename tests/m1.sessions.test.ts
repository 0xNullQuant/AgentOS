import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { linkSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { appendMessage, createProject, createSession, listMessages, openDatabase, readProjectText, migrate, MIGRATIONS } from '@agentos/db'

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'm1-'))
  const file = join(dir,'test.db')
  const db = openDatabase(file)
  function add(name:string) {
    const root = join(dir,name)
    mkdirSync(root)
    writeFileSync(join(root,'同名.md'),name)
    return createSession(db,createProject(db,'同名',root))
  }
  const a = add('a'), b = add('b')
  return { db, file, dir, a, b, cleanup() {
    if (db.isOpen) db.close()
    rmSync(dir,{recursive:true,force:true})
  }}
}
const msg = {clientMessageId:'first',role:'user',body:'开始'} as const

test('G15 persists across reopen and deduplicates clients per session', t => {
  const f = fixture()
  t.after(f.cleanup)
  const id = appendMessage(f.db,f.a,msg)
  f.db.close()
  const db = openDatabase(f.file)
  try {
    assert.equal(appendMessage(db,f.a,msg),id)
    assert.throws(()=>appendMessage(db,f.a,{...msg,body:'changed'}),/conflict/)
    appendMessage(db,f.a,{clientMessageId:'second',role:'assistant',body:'完成'})
    assert.deepEqual(listMessages(db,f.a).map(r=>r.body),['开始','完成'])
    assert.equal(listMessages(db,f.a,id)[0].scopeVersion,1)
    assert.equal(listMessages(db,f.b).length,0)
    assert.notEqual(appendMessage(db,f.b,msg),id)
  } finally { db.close() }
})

test('G15 rejects mismatched project on read, append and attachment lookup', t=>{
  const f = fixture()
  t.after(f.cleanup)
  const bad = {...f.a,projectId:f.b.projectId}
  assert.equal(readProjectText(f.db,f.a,'同名.md'),'a')
  assert.equal(readProjectText(f.db,f.b,'同名.md'),'b')
  assert.throws(()=>listMessages(f.db,bad),/unknown_session/)
  assert.throws(()=>appendMessage(f.db,bad,msg),/unknown_session/)
  assert.throws(()=>readProjectText(f.db,bad,'同名.md'),/unknown_session/)
  assert.throws(()=>f.db.prepare("INSERT INTO messages VALUES(NULL,?,?,'x','user','x',1,'now')").run(bad.projectId,bad.sessionId),/FOREIGN KEY/)
})

test('G15 blocks path escape, links, replaced root and credential persistence', t=>{
  const f = fixture()
  t.after(f.cleanup)
  const root=join(f.dir,'a'), outside=join(f.dir,'b','同名.md')
  symlinkSync(outside,join(root,'soft.md'))
  linkSync(outside,join(root,'hard.md'))
  const secret='Bearer '+'synthetic'.repeat(3)
  writeFileSync(join(root,'secret.txt'),secret)
  writeFileSync(join(root,'large.txt'),Buffer.alloc(256001))
  for(const name of ['../b/同名.md',outside,'.env.txt','soft.md','hard.md','secret.txt','large.txt'])
    assert.throws(()=>readProjectText(f.db,f.a,name))
  assert.throws(()=>appendMessage(f.db,f.a,{...msg,body:secret}),/permission_denied/)
  assert.equal(listMessages(f.db,f.a).length,0)
  renameSync(root,root+'old')
  mkdirSync(root)
  writeFileSync(join(root,'同名.md'),'replaced')
  assert.throws(()=>readProjectText(f.db,f.a,'同名.md'))
})

test('G15 schema 3 upgrade rolls back cleanly and retries once',()=>{
  const db=openDatabase(':memory:',{migrate:false})
  try {
    db.exec('CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY,name TEXT,applied_at TEXT)')
    for(const m of MIGRATIONS.slice(0,3)){
      db.exec(m.sql)
      db.prepare("INSERT INTO schema_migrations VALUES(?,?,'now')").run(m.version,m.name)
    }
    assert.throws(()=>migrate(db,()=>{throw new Error('injected')}),/injected/)
    assert.throws(()=>db.prepare('SELECT * FROM projects'),/no such table/)
    assert.equal(migrate(db),1)
    assert.equal(migrate(db),0)
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
  } finally {db.close()}
})
