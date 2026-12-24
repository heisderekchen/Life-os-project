import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { openStore, promotionModule, businessDay } from '../gateway.mjs'
import { importDrafts } from '../scripts/import-drafts.mjs'

const rows = {fast:{fen:10,windows:[]}, standard:{fen:20,windows:[],bids:{meituan:null,dianping:null}}}
test('import is idempotent and atomic, never activates the previous schedule', t => {
  const db = openStore(':memory:')
  t.after(()=>db.close())
  const first = {business_date:'2026-12-01', plan:JSON.stringify({...rows,automatic:true})}
  const second = {...first,business_date:'2026-12-02'}
  assert.equal(importDrafts(db,[{success:true,results:[first]}]).added,1)
  assert.equal(importDrafts(db,[first]).unchanged,1)
  assert.throws(()=>importDrafts(db,[second,{...first,orders:[]}]))
  assert.throws(()=>importDrafts(db,[second,{...first,plan:JSON.stringify({...rows,fast:{fen:50,windows:[]}})}]))
  const plans = db.prepare('SELECT plan FROM daily_operations_drafts').all()
  assert.equal(plans.length,1)
  assert.deepEqual(JSON.parse(plans[0].plan),{...rows,automatic:false})
  assert.equal(db.prepare('SELECT count(*) AS n FROM promotion_commands').get().n,0)
})
test('owner, machine and cross-site requests are separated, and only promotion.db persists', async t=>{
  const dir=mkdtempSync(join(tmpdir(),'promotion-'))
  const file=join(dir,'promotion.db')
  const token=crypto.randomUUID()
  const gateway=promotionModule(file,'/workbench',{MYOS_PROMOTION_SYNC_TOKEN:token})
  t.after(()=>{gateway.close();rmSync(dir,{recursive:true,force:true})})
  const owner={username:'owner'}
  const call=(suffix='',body,auth=owner,secure=true,allowed=true,headers={})=>gateway.handle(
    new Request('https://fixture.invalid/workbench/api/promotion'+suffix,{method:body?'POST':'GET',
      body:JSON.stringify(body),headers:{'content-type':'application/json',...headers}}),auth,secure,allowed)
  assert.equal((await call('',undefined,null)).status,403)
  assert.equal((await call('',undefined,owner,false)).status,403)
  assert.equal((await call('',{},owner,true,false)).status,403)
  const machine=(headers,body={},suffix='/sync?task=claim')=>call(suffix,body,null,true,false,headers)
  const bearer={authorization:'Bearer '+token}
  assert.equal((await machine({})).status,403)
  assert.equal((await machine({...bearer,cookie:'x=y'})).status,403)
  assert.equal((await machine({...bearer,origin:'https://fixture.invalid'})).status,403)
  assert.equal((await machine(bearer,{},'/sync?task=control-poll')).status,403)
  assert.equal(existsSync(file),false)
  assert.equal((await machine(bearer)).status,200)
  assert.equal((await machine(bearer,{day:businessDay(),capturedAt:Date.now(),flows:[{id:'booking'},{},{}]},'/sync')).status,400)
  assert.equal((await call('',{day:businessDay(),version:'new',rows})).status,200)
  assert.deepEqual((await (await call()).json()).plan.rows,rows)
  const db=openStore(file)
  try {
    const tables=db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all()
    assert.ok(tables.length>=9 && tables.every(r=>/^(promotion_|daily_operations_)/.test(r.name)))
    assert.equal(db.prepare('SELECT count(*) AS n FROM daily_operations_drafts').get().n,1)
  } finally {db.close()}
})
test('merchant reader never opens the booking system',()=>{
  const source=readFileSync(new URL('../scripts/promotion-reader.mjs',import.meta.url),'utf8')
  assert.doesNotMatch(source,/happyspa\.dev|booking|orders\(|external-preorder|apiRequest/)
})

test('a reused workbench outbox key cannot claim promotion tasks', async t=>{
  const token=crypto.randomUUID()
  const gateway=promotionModule(':memory:','/workbench',{
    HAPPYSPA_BENCH_OUTBOX_TOKEN:token,MYOS_PROMOTION_SYNC_TOKEN:token,MYOS_PROMOTION_CONTROL_TOKEN:token
  })
  t.after(()=>gateway.close())
  for(const task of ['claim','control-poll']){
    const req=new Request('https://fixture.invalid/workbench/api/promotion/sync?task='+task,{
      method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:'{}'
    })
    assert.equal((await gateway.handle(req,null,true,false)).status,403)
  }
})
