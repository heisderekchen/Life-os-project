import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { promotionModule, openStore, businessDay } from '../gateway.mjs'

const key=()=>randomBytes(32).toString('hex')
const digest=k=>createHash('sha256').update(k).digest('hex')
const binding=k=>({action:'bind',fingerprint:'sha256:'+digest(k)})
function fixture(t,settings={}){
    const dir=mkdtempSync(join(tmpdir(),'binding-'))
    const file=join(dir,'promotion.db')
    let gateway=promotionModule(file,'/workbench',settings)
    t.after(()=>{gateway.close();rmSync(dir,{recursive:true,force:true})})
    function request(path,body,token){
        const req=new Request('https://fixture.invalid/workbench/api/promotion'+(path?'/'+path:''),{
            method:body?'POST':'GET',body:JSON.stringify(body),
            headers:{'content-type':'application/json','X-Promotion-Scheduler':'1',...token?{authorization:'Bearer '+token}:{}}
        })
        return gateway.handle(req,token?null:{username:'fixture'},true,true,true)
    }
    return {file,controller:body=>request('controller',body),board:()=>request('').then(r=>r.json()),manage:body=>request('collector',body),sync:(token,task='claim')=>request('sync?task='+task,{},token),
        restart:()=>{gateway.close();gateway=promotionModule(file,'/workbench',settings)}}
}

test('binding persists a single verifier, rejects replay and never grants control',async t=>{
    const secret=key(),control=key()
    const {file,manage,sync,restart}=fixture(t,{MYOS_PROMOTION_CONTROL_TOKEN:control})
    assert.equal((await sync(secret)).status,403)
    assert.equal((await manage(binding(control))).status,400)
    assert.equal((await manage({action:'bind',fingerprint:secret})).status,400)
    const result=await (await manage(binding(secret))).json()
    assert.equal(result.mode,'bound')
    assert.equal(result.suffix,digest(secret).slice(-10))
    assert.ok(!readFileSync(file).includes(Buffer.from(secret)))
    assert.equal((await manage(binding(key()))).status,409)
    restart()
    assert.equal((await sync(secret)).status,200)
    assert.equal((await sync(digest(secret))).status,403)
    for (const task of ['control-poll','control-result','control-check','control-pulse'])
        assert.equal((await sync(secret,task)).status,403)
    const revoke={action:'revoke',revision:result.revision}
    assert.equal((await manage(revoke)).status,200)
    assert.equal((await sync(secret)).status,403)
    const other=key()
    assert.equal((await manage(binding(other))).status,200)
    assert.equal((await manage(revoke)).status,409)
    assert.equal((await sync(other)).status,200)
})

test('an existing environment key stays authoritative',async t=>{
    const secret=key(),other=key()
    const {manage,sync}=fixture(t,{MYOS_PROMOTION_SYNC_TOKEN:secret})
    assert.deepEqual(await (await manage()).json(),{mode:'managed'})
    assert.equal((await manage(binding(other))).status,409)
    assert.equal((await sync(other)).status,403)
    assert.equal((await sync(secret)).status,200)
})

const pair=secret=>({...binding(secret),enableSchedule:true})
test('separate controller enables an idle scheduler, never promotes a collector or replays a job',async t=>{
    const {file,manage,controller,board,sync,restart}=fixture(t)
    const secret=key(), reader=key()
    assert.equal((await manage(binding(reader))).status,200)
    assert.equal((await controller(pair(reader))).status,409)
    assert.equal((await controller(binding(secret))).status,400)
    const result=await (await controller(pair(secret))).json()
    assert.equal(result.mode,'bound')
    assert.equal(result.suffix,digest(secret).slice(-10))
    restart()
    assert.equal((await board()).control.online,false)
    assert.equal((await sync(reader,'control-poll')).status,403)
    assert.equal((await sync(digest(secret),'control-poll')).status,403)
    assert.equal((await sync(secret)).status,403)
    assert.deepEqual(await (await sync(secret,'control-poll')).json(),{job:null})
    assert.equal((await controller(pair(key()))).status,409)
    const data=await board()
    assert.equal(data.control.online,true)
    assert.equal(data.control.scheduler,true)
    assert.equal(data.plan.canSchedule,true)
    assert.ok(!data.plan.automatic)
    assert.ok(!readFileSync(file).includes(Buffer.from(secret)))
    assert.equal((await controller({action:'revoke',revision:result.revision})).status,200)
    assert.equal((await sync(secret,'control-poll')).status,403)
    assert.equal((await board()).plan.canSchedule,false)
    assert.equal((await sync(reader)).status,200)
    assert.equal((await controller(pair(key()))).status,200)
    assert.equal((await board()).control.online,false)
    assert.equal((await board()).control.scheduler,false)
})
test('server credential takes priority and cannot be shared',async t=>{
    const secret=key()
    const fixed=fixture(t,{MYOS_PROMOTION_CONTROL_TOKEN:secret})
    assert.equal((await fixed.controller(pair(key()))).status,409)
    assert.equal((await fixed.manage(binding(secret))).status,400)
    const reader=fixture(t,{MYOS_PROMOTION_SYNC_TOKEN:secret})
    assert.equal((await reader.controller(pair(secret))).status,400)
})

test('pairing cannot activate a saved schedule or take over an existing command',async t=>{
    const {file,controller}=fixture(t)
    const db=openStore(file)
    t.after(()=>db.close())
    db.prepare('INSERT INTO daily_operations_drafts(business_date,revision,plan) VALUES(?,?,?)')
        .run(businessDay(),'draft',JSON.stringify({automatic:true}))
    assert.equal((await controller(pair(key()))).status,409)
    db.exec('DELETE FROM daily_operations_drafts')
    db.prepare(`INSERT INTO promotion_commands
        (request_id,business_date,channel,target,captured_ms,actor,revision,requested_ms,state)
        VALUES(?,?,?,?,?,?,?,?,?)`).run('pending',businessDay(),'fast','已暂停',Date.now(),'test','draft',Date.now(),'queued')
    assert.equal((await controller(pair(key()))).status,409)
    assert.equal((await (await controller()).json()).mode,'empty')
})

test('owner authorization is pairing-specific, survives restart and never promotes a draft',async t=>{
    const {file,manage,controller,board,sync,restart}=fixture(t)
    const secret=key()
    const {revision}=await (await controller(pair(secret))).json()
    const approval={action:'enableMulti',revision}
    const db=openStore(file)
    t.after(()=>db.close())
    db.prepare("INSERT INTO promotion_group_drafts VALUES(?,?,?)").run(businessDay(),'stage','{}')
    assert.equal((await controller({...approval,revision:'wrong'})).status,409)
    assert.equal((await controller({...approval,automatic:true})).status,400)
    assert.equal((await manage(approval)).status,400)
    assert.equal((await board()).plan.multi.allowed,false)
    assert.equal((await (await controller(approval)).json()).multiEnabled,true)
    restart()
    const data=await board()
    assert.equal(data.plan.multi.allowed,true)
    assert.equal(data.plan.multi.live,null)
    assert.equal(data.plan.multi.stageVersion,'stage')
    assert.deepEqual(await (await sync(secret,'control-poll')).json(),{job:null})
    for(const name of ['daily_operations_drafts','promotion_commands','promotion_rechecks']){
        assert.equal(db.prepare('SELECT count(*) AS n FROM '+name).get().n,0)
    }
    assert.equal((await controller({action:'disableMulti',revision})).status,200)
    assert.equal((await board()).plan.multi.allowed,false)
    assert.equal((await controller(approval)).status,200)
    assert.equal((await controller({action:'revoke',revision})).status,200)
    assert.equal((await controller(pair(key()))).status,200)
    assert.equal((await board()).plan.multi.allowed,false)
    assert.equal((await controller(approval)).status,409)
})

test('grant cannot override a server veto, resume future managed plans or claim queued work',async t=>{
    const fixed=fixture(t,{MYOS_PROMOTION_MULTI_ENABLED:'0'})
    const fixedBinding=await (await fixed.controller(pair(key()))).json()
    assert.equal((await fixed.controller({action:'enableMulti',revision:fixedBinding.revision})).status,409)
    const {file,controller}=fixture(t)
    const {revision}=await (await controller(pair(key()))).json()
    const db=openStore(file)
    t.after(()=>db.close())
    const enable=()=>controller({action:'enableMulti',revision})
    db.prepare('INSERT INTO daily_operations_drafts(business_date,revision,plan) VALUES(?,?,?)')
        .run('2999-01-01','live',JSON.stringify({automatic:true,group:{}}))
    assert.equal((await enable()).status,409)
    db.exec('DELETE FROM daily_operations_drafts')
    db.prepare(`INSERT INTO promotion_commands
        (request_id,business_date,channel,target,captured_ms,actor,revision,requested_ms,state)
        VALUES(?,?,?,?,?,?,?,?,?)`).run('pending',businessDay(),'spa','已暂停',Date.now(),'scheduler','draft',Date.now(),'queued')
    assert.equal((await enable()).status,409)
    assert.equal((await (await controller()).json()).multiEnabled,false)
})
