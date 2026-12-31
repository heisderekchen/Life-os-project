import test from 'node:test'
import assert from 'node:assert/strict'
import {standardSummary} from '../src/standard-summary.mjs'
import {widgetSnapshot} from '../src/widget-watch.mjs'
import {extra,standardIds} from '../src/campaigns.mjs'
const day='2026-12-31',now=Date.parse(day+'T10:52:00+08:00')
function sample(){
    const metrics=Object.fromEntries(standardIds.map(id=>[id,{status:'已暂停',spent:0,last:'10:51:44',clicks:0,views:0}]))
    for(const id of ['massage_morning','fascia','spa'])metrics[id].status='推广中'
    Object.assign(metrics.massage_morning,{spent:250,views:30,clicks:1})
    const windows=extra.map((id,i)=>({id,start:['09:00','12:00','16:00'][i]||'09:00',end:['12:00','16:00'][i]||'20:00',fen:[583,1167,583,584,583][i]}))
    const group={ids:extra,held:[],paused:false}
    const rows={fast:{fen:12000,windows:[]},standard:{fen:3500,windows:[]}}
    const live={group,rows:{standard:{fen:3500,windows}}}
    return {day,rows,automatic:true,mode:'manual',version:'x',multi:{metrics,live,allowed:true,catalog:{private:'not-for-widget'}}}
}
test('standard summary counts actual plans, not the paused legacy card, and preserves shared spend',()=>{
    const p=sample()
    const s=standardSummary(p,{},now)
    assert.deepEqual([s.active,s.waiting,s.items.length,s.status],[3,2,5,'推广中'])
    assert.deepEqual([s.totals.spent,s.totals.views,s.totals.clicks,s.totals.budget],[250,30,1,3500])
    assert.equal(s.totals.calls,null)
    p.multi.metrics.standard.spent=50
    assert.equal(standardSummary(p,{},now).totals.spent,300)
    Object.assign(p.multi.metrics.massage_morning,{spent:633,status:'已暂停'})
    assert.equal(standardSummary(p,{},now).items[0].phase,'预算已用完')
    p.multi.live=null
    assert.equal(standardSummary(p,{},now),null)
})
test('separate missed starts, held schedules, missing and outdated observations from upcoming plans',()=>{
    const p=sample()
    p.multi.metrics.massage_morning.status='已暂停'
    p.multi.live.group.held=['massage_midday']
    delete p.multi.metrics.fascia
    p.multi.metrics.spa.last='10:00:00'
    const s=standardSummary(p,{},now)
    assert.deepEqual(s.items.map(r=>r.phase),['时段内暂停','暂停排期','待投放','待核验','待核验'])
    assert.equal(s.totals.spent,null)
    assert.equal(s.status,'待核验')
})
test('compact widget supports old non-overlapping schedule readers and new per-plan snapshots',async()=>{
    const plan=sample()
    plan.multi.summary=standardSummary(plan,{},now)
    const flows=[{id:'fast'},{id:'standard',metrics:plan.multi.metrics.standard}]
    const data=await (await widgetSnapshot(Response.json({day,capturedAt:now,plan,flows}))).json()
    assert.equal(data.flows[1].metrics.status,'推广中')
    assert.equal(data.flows[1].metrics.spent,250)
    assert.deepEqual(data.plan.rows.standard.windows,[{start:'09:00',end:'20:00',fen:3500}])
    assert.equal(data.plan.standardPlans.length,5)
    assert.equal(data.plan.standardPlans[1].phase,'待投放')
    assert.ok(!JSON.stringify(data).includes('not-for-widget'))
})
test('missing unused legacy plan does not hide current readings and empty selections are not ended',()=>{
    const plan=sample()
    delete plan.multi.metrics.standard
    const s=standardSummary(plan,{},now)
    assert.equal(s.uncertain,false)
    assert.equal(s.last,'10:51:44')
    assert.equal(s.totals.spent,250)
    assert.equal(s.items.length,5)
    plan.multi.live.group.ids=[]
    plan.multi.metrics={}
    assert.equal(standardSummary(plan,{},now).status,'待核验')
})
