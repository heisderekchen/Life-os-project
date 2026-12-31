import test from 'node:test'
import assert from 'node:assert/strict'
import {allocate,divide,insertRange,sharedRanges,limits} from '../public/linked-slots.mjs'
import {compileGroup,extra} from '../src/campaigns.mjs'
import {createApp,shopDate,addDays} from './helpers/harness.mjs'

const thursday='2026-12-31'
const clock=n=>[Math.floor(n/60),n%60].map(v=>String(v).padStart(2,'0')).join(':')
const full={a:540,b:1200}
const five=divide(full,5)
const group={ids:extra,on:true,paused:false,held:['spa'],spans:five,split:'weight'}
function rows(g,day=thursday,fen=6000){
    const windows=allocate(g,day,fen).map(({id,a,b,fen})=>({id,start:clock(a),end:clock(b),fen}))
    return {fast:{fen:1500,windows:[{start:'12:30',end:'13:15',fen:1500}]},
        standard:{bids:{meituan:null,dianping:null},fen,windows}}
}

test('old locked drafts still open, each boundary is valid for the campaign and weekday',()=>{
    assert.deepEqual(sharedRanges(full,thursday),[full])
    assert.deepEqual(limits('spa','2027-01-01'),[600,1200])
    assert.throws(()=>sharedRanges(group,'2027-01-01'))
    assert.throws(()=>sharedRanges({...group,spans:[]},thursday))
    assert.throws(()=>sharedRanges({...group,spans:[{a:540,b:601}]},thursday))
    assert.throws(()=>sharedRanges({...group,spans:[full,full]},thursday))
    assert.throws(()=>divide({a:540,b:560},5))
    const legacy={...group,spans:undefined,...full}
    assert.deepEqual(compileGroup(thursday,rows({...group,spans:[full]}),legacy).group.spans,[full])
})

test('five shared slots respect each plan, keep holds, day caps and exact cents',()=>{
    const r=rows(group)
    const plan=compileGroup(thursday,r,group)
    assert.deepEqual(plan.fast,r.fast)
    assert.equal(plan.spa,undefined)
    assert.deepEqual(extra.map(id=>plan.group.windows.filter(w=>w.id===id).length),[2,3,2,5,5])
    assert.deepEqual(extra.map(id=>plan.group.windows.filter(w=>w.id===id).reduce((n,w)=>n+w.fen,0)),[1000,2000,1000,1000,1000])
    assert.equal(plan.massage_morning.windows.at(-1).end,'12:00')
    assert.equal(plan.massage_midday.windows[0].start,'12:00')
    assert.equal(plan.massage_evening.windows[0].start,'16:00')
    for(const split of ['equal','weight']){
        for(const n of [1,2,5,11,20]){
            const g={...group,split,spans:n===1?[full]:divide(full,n)}
            const compiled=compileGroup(thursday,rows(g,thursday,6023),g)
            assert.equal(compiled.group.windows.reduce((n,w)=>n+w.fen,0),6023)
        }
    }
})

test('delete, insert, shorten and extend propagate to both specialist plans, gaps remain gaps',()=>{
    const removed=five.filter((_,i)=>i!==2)
    for(const spans of [removed,insertRange(removed,thursday),insertRange(five,thursday),
        [{a:575,b:600},{a:690,b:720}],[{a:540,b:620},{a:690,b:730}]]){
        const g={...group,spans,held:[]}
        const compiled=compileGroup(thursday,rows(g),g)
        for(const id of ['fascia','spa']){
            assert.deepEqual(compiled[id].windows.map(w=>[w.start,w.end]),spans.map(s=>[clock(s.a),clock(s.b)]))
        }
    }
    assert.equal(insertRange(five,thursday).length,6)
    assert.equal(insertRange(removed,thursday).length,5)
})

test('locked projection rejects forged edges or per-slot amounts even when the sum is unchanged',()=>{
    const r=rows(group)
    const [first,second]=r.standard.windows
    first.fen++;second.fen--
    assert.throws(()=>compileGroup(thursday,r,group))
    first.fen--;second.fen++
    first.start='09:25'
    assert.throws(()=>compileGroup(thursday,r,group))
    const detached=compileGroup(thursday,r,{...group,on:false})
    assert.equal(detached.massage_morning.windows[0].start,'09:25')
    assert.equal(detached.fascia.windows[0].start,'09:00')
    assert.deepEqual(detached.group.spans,five)
})

test('shared draft round-trip and local override do not create any live tasks',async()=>{
    const app=createApp()
    const base='/workbench/api/promotion'
    const day=addDays(shopDate(),1)
    const g={...group,spans:divide({a:600,b:1200},5)}
    const body={day,version:'new',stageVersion:'new',automatic:false,group:g,rows:rows(g,day)}
    const save=()=>app.post(base+'?multi=1',body)
    const read=async()=>(await app.get(base+'?day='+day)).body.multi
    const result=await save()
    assert.equal(result.status,200,result.text)
    const first=await read()
    assert.deepEqual(first.staged, {group:g,rows:body.rows})
    body.stageVersion=first.stageVersion
    body.group.on=false
    body.rows.standard.windows.find(w=>w.id==='fascia').start='10:25'
    assert.equal((await save()).status,200)
    const second=await read()
    assert.equal(second.staged.group.on,false)
    assert.deepEqual(second.staged.group.spans,g.spans)
    assert.equal(second.staged.rows.standard.windows.find(w=>w.id==='spa').start,'10:00')
    assert.equal(second.live,null)
    assert.equal(app.rows('SELECT * FROM promotion_commands').length,0)
    assert.equal(app.rows('SELECT * FROM promotion_rechecks').length,0)
})
