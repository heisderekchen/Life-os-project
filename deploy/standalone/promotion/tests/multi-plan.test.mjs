import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,writeFileSync,readFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {DatabaseSync} from 'node:sqlite'
import {readdirSync} from 'node:fs'
import {openStore} from '../gateway.mjs'
import {createApp,shopDate} from './helpers/harness.mjs'
import {compileGroup,extra} from '../src/campaigns.mjs'

const day=shopDate(),time=s=>Date.parse(day+'T'+s+':00+08:00')
const req=()=>({day,version:'new',stageVersion:'new',automatic:true,
    group:{ids:extra.slice(0,3),on:true,a:600,b:1200,split:'weight',paused:false,held:[]},
    rows:{fast:{fen:null,windows:[]},standard:{fen:4000,bids:{meituan:null,dianping:null},
        windows:extra.slice(0,3).map((id,i)=>({id,start:['10:00','12:00','16:00'][i],end:['12:00','16:00','20:00'][i],fen:i===1?2000:1000}))}}})
const base='/workbench/api/promotion',sync=base+'/sync',multi=base+'?multi=1'
function setup(t){
    t.mock.timers.enable({apis:['Date'],now:time('10:30')})
    const token=crypto.randomUUID(),read=crypto.randomUUID()
    const app=createApp({env:{DAILY_OPERATIONS_SYNC_TOKEN:read,PROMOTION_CONTROL_TOKEN:token,PROMOTION_SCHEDULE_ENABLED:'1'}})
    const send=(action,data)=>app.post(sync+'?task=control-'+action,data,{bearer:token,headers:{'X-Promotion-Scheduler':'1'}})
    const device={fast:false,standard:false,page:'ready',pending:0,...Object.fromEntries(extra.map(id=>[id,false]))}
    async function observe(changes={},standard='已暂停'){
        t.mock.timers.tick(2000)
        const id=(await app.post(sync+'?task=poll',{},{bearer:read})).body.requestId
        assert.ok(id)
        const capturedAt=Date.now(),last=new Date(capturedAt+28800000).toISOString().slice(11,19)
        const m={status:'已暂停',spent:0,budget:20000,clicks:0,observed:new Date().toISOString()}
        const campaigns=Object.fromEntries(extra.map(id=>[id,{...m,...changes[id]}]))
        const flows=['fast','standard'].map(id=>({id,last,metrics:{...m,status:id==='standard'?standard:'已暂停'},
            state:'待执行',step:0,passed:[],evidence:[],action:'',source:'',issue:''}))
        const catalog={spa:{bids:[['测试',120,130]],premium:0,squares:1,private:'drop'},
            fascia:{bids:[['<script>',120,130]],premium:0,squares:1}}
        const res=await app.post(sync,{day,capturedAt,campaigns,catalog,flows,hourly:{asOf:day,profiles:[],daily:[],samples:[]}},
            {bearer:read,headers:{'X-Verification-Id':id}})
        assert.equal(res.status,200,res.text)
    }
    const poll=async(d=device)=>(await send('poll',{device:d})).body.job
    const receipt=async job=>assert.equal((await send('result',{id:job.id,channel:job.channel,status:job.target,state:'verified'})).status,200)
    return {app,device,observe,poll,receipt,send}
}

test('staging does not replace a managed legacy plan or create work, stale and unauthorized writes fail',async t=>{
    const {app,poll,observe}=setup(t)
    const draft=req()
    const rows={fast:{fen:500,windows:[{start:'13:00',end:'14:00',fen:500}]},standard:{fen:null,bids:draft.rows.standard.bids,windows:[]}}
    const legacy=await app.post(base,{day,version:'new',automatic:true,rows})
    assert.equal(legacy.status,200)
    draft.version=legacy.body.version
    assert.equal((await app.post(multi,draft)).status,409)
    draft.automatic=false
    assert.equal((await app.post(multi,draft)).status,200)
    assert.equal((await app.post(multi,draft)).status,409)
    await observe()
    const data=(await app.get(base)).body
    assert.deepEqual(data.plan.rows,rows)
    assert.equal(data.plan.automatic,true)
    assert.deepEqual(data.plan.multi.catalog,{spa:{bids:[['测试',120,130]],premium:0,squares:1}})
    assert.equal(data.plan.multi.metrics.spa.spent,0)
    assert.equal(data.plan.multi.staged.rows.standard.windows.length,3)
    assert.equal(data.plan.multi.live,null)
    assert.equal(await poll(),null)
    assert.equal(app.rows('SELECT * FROM promotion_commands').length,0)
})
test('per-plan cap, authorization, receipt and hold are independent of legacy channels',async t=>{
    const {app,device,observe,poll,send,receipt}=setup(t)
    app.env.PROMOTION_MULTI_ENABLED='1'
    const draft=req()
    const saved=await app.post(multi,draft)
    assert.equal(saved.status,200,saved.text)
    await observe()
    assert.equal(await poll({...device,massage_morning:undefined}),null)
    assert.equal(await poll({...device,massage_morning:true}),null)
    const job=await poll()
    assert.equal(job.channel,'massage_morning')
    assert.equal(job.budget,1000)
    app.env.PROMOTION_MULTI_ENABLED='0'
    assert.equal((await send('check',{id:job.id})).status,409)
    app.env.PROMOTION_MULTI_ENABLED='1'
    assert.equal((await send('check',{id:job.id})).status,200)
    await receipt(job)
    await observe({massage_morning:{status:'推广中',spent:1000}})
    const stop=await poll()
    assert.equal(stop.channel,job.channel)
    assert.equal(stop.target,'已暂停')
    await receipt(stop)
    draft.version=saved.body.version
    draft.group.held=['massage_midday']
    const held=await app.post(multi,draft)
    assert.equal(held.status,200)
    t.mock.timers.setTime(time('12:30'))
    await observe()
    assert.equal(await poll(),null)
})
test('legacy or sibling massage running, missing or stale prevents a segmented start',async t=>{
    const {app,observe,poll}=setup(t)
    app.env.PROMOTION_MULTI_ENABLED='1'
    assert.equal((await app.post(multi,req())).status,200)
    await observe({},'推广中')
    assert.equal(await poll(),null)
    t.mock.timers.tick(245000)
    await observe({massage_evening:{observed:'invalid'}})
    assert.equal(await poll(),null)
})
test('validate bounds, overlap, rounding, alias whitelist and unified stop',()=>{
    for(const change of [
        g=>g.ids.push('standard'),g=>g.ids.push('fast'),g=>g.ids.push('spa'),
        (g,w)=>w[0].fen--,(g,w)=>w[0].end='12:05',(g,w)=>{g.on=false;w.push({...w[0]})}
    ]){
        const {group,rows}=req()
        change(group,rows.standard.windows)
        assert.throws(()=>compileGroup(day,rows,group))
    }
    const {group,rows}=req()
    rows.standard.fen++
    rows.standard.windows[1].fen++
    assert.equal(compileGroup(day,rows,group).massage_midday.fen,2001)
    group.paused=true
    assert.equal(compileGroup(day,rows,group).massage_midday,undefined)
})
test('upgrade a populated two-channel sqlite database without losing foreign key references',t=>{
    const dir=mkdtempSync(join(tmpdir(),'multi-'))
    t.after(()=>rmSync(dir,{recursive:true,force:true}))
    const file=join(dir,'fixture.db')
    let db=new DatabaseSync(file)
    db.exec(readFileSync(new URL('../schema.sql',import.meta.url),'utf8').replaceAll(",'massage_morning','massage_midday','massage_evening','fascia','spa'",''))
    db.exec("INSERT INTO promotion_commands VALUES('old','2026-12-01','standard','已暂停',10,'scheduler','v',2,NULL,NULL,'verified')")
    db.exec("INSERT INTO promotion_pause_reasons(request_id,reason) VALUES('old','daily')")
    db.close()
    db=openStore(file)
    const backup=new DatabaseSync(join(dir,readdirSync(dir).find(x=>x.includes('.pre-multi-'))),{readOnly:true})
    assert.equal(backup.prepare('SELECT request_id FROM promotion_commands').get().request_id,'old')
    backup.close()
    assert.equal(db.prepare('SELECT request_id FROM promotion_pause_reasons JOIN promotion_commands USING(request_id)').get().request_id,'old')
    assert.deepEqual(db.prepare('pragma foreign_key_check').all(),[])
    db.exec("INSERT INTO promotion_commands VALUES('new','2026-12-01','spa','已暂停',10,'scheduler','v',2,NULL,NULL,'verified')")
    db.close()
})
test('read-only device binding cannot dispatch even a forged scheduled start',async t=>{
    const dir=mkdtempSync(join(tmpdir(),'device-'))
    t.after(()=>rmSync(dir,{recursive:true,force:true}))
    const path=join(dir,'fixture.json')
    process.env.MYOS_PROMOTION_DEVICE_FILE=path
    writeFileSync(path,JSON.stringify({store:'10',fast:'11',standard:'12',
        campaigns:{spa:{name:'AI·精油SPA·专项',launchId:'13',planId:'14',allowControl:false}}}))
    const {applyPlan}=await import('../scripts/promotion-control.mjs')
    let touched=false
    const r=await applyPlan({goto(){touched=true}},{day,channel:'spa',scheduled:true,target:'推广中',expiresAt:Date.now()+50000})
    assert.equal(r.state,'failed')
    assert.equal(touched,false)
})

test('group ceiling includes spend before switching a plan',async t=>{
    const {app,observe,poll}=setup(t)
    app.env.PROMOTION_MULTI_ENABLED='1'
    assert.equal((await app.post(multi,req())).status,200)
    await observe({spa:{spent:3950}})
    const job=await poll()
    assert.equal(job.budget,50)
})
test('a unified pause stops an active plan and persists a separate hold after resume',async t=>{
    const {app,observe,poll,receipt}=setup(t)
    app.env.PROMOTION_MULTI_ENABLED='1'
    const draft=req()
    let save=await app.post(multi,draft)
    await observe()
    await receipt(await poll())
    draft.group.paused=true
    draft.group.held=['massage_midday']
    draft.version=save.body.version
    save=await app.post(multi,draft)
    assert.equal(save.status,200,save.text)
    await observe({massage_morning:{status:'推广中',spent:50}})
    const stop=await poll()
    assert.equal(stop.target,'已暂停')
    assert.equal(stop.channel,'massage_morning')
    await receipt(stop)
    t.mock.timers.tick(2000)
    draft.group.paused=false
    draft.version=save.body.version
    save=await app.post(multi,draft)
    assert.equal(save.status,200,save.text)
    await observe({massage_morning:{spent:50}})
    assert.equal((await poll()).channel,'massage_morning')
    const live=(await app.get(base)).body.plan.multi.live
    assert.deepEqual(live.group.held,['massage_midday'])
})
test('a specialist-only hourly report never becomes an original massage sample',async t=>{
    const {promotionHours}=await import('../scripts/promotion-hours.mjs')
    const {app}=setup(t)
    const yesterday=new Date(Date.parse(day)-86400000).toISOString().slice(0,10)
    const partialAds=promotionHours([{dates:[yesterday,yesterday],page:1,more:false,total:[4,700,2],
        rows:[[yesterday.slice(5),'11:00~12:00','spa',4,700,2]]}])
    const r=await app.post(sync+'?task=ad-history',{partialAds},{bearer:app.env.DAILY_OPERATIONS_SYNC_TOKEN})
    assert.equal(r.status,200,r.text)
    const [actual]=(await app.get(base+'?adHistory=all')).body.partialAds
    assert.equal(actual.spa.dealOrders[11],2)
    assert.equal(actual.standard,null)
    assert.equal(actual.fast,null)
})

test('existing locks stay intact and newly authorized bindings start locked',async t=>{
    const {pathToFileURL}=await import('node:url')
    const {execFileSync}=await import('node:child_process')
    const dir=mkdtempSync(join(tmpdir(),'guard-'))
    t.after(()=>rmSync(dir,{recursive:true,force:true}))
    const cfg=join(dir,'device.json'),file=join(dir,'locks.json')
    writeFileSync(cfg,JSON.stringify({store:'10',fast:'11',standard:'12',
        campaigns:{spa:{name:'AI·精油SPA·专项',launchId:'13',planId:'14',allowControl:true}}}))
    writeFileSync(file,JSON.stringify({version:1,locks:{'gaoxinyuan:11':true,'gaoxinyuan:12':false}}))
    const src=`import {createPauseGuard} from '${new URL('../scripts/promotion-control.mjs',import.meta.url)}';
        const guard=await createPauseGuard(new URL('${pathToFileURL(file)}'));
        console.log(await guard.locked('spa'));await guard.set('spa',false)`
    const result=execFileSync(process.execPath,['--input-type=module','-e',src],
        {encoding:'utf8',env:{...process.env,MYOS_PROMOTION_DEVICE_FILE:cfg}})
    assert.equal(result.trim(),'true')
    assert.deepEqual(JSON.parse(readFileSync(file)).locks,{'gaoxinyuan:11':true,'gaoxinyuan:12':false,'gaoxinyuan:13':false})
})
