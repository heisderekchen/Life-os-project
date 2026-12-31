import {limits,sharedRanges,allocate} from '../public/linked-slots.mjs'
import {validateDraft} from './daily-operations-draft.mjs'

// Stable aliases are the only identifiers on the wire. Order is also the display order.
export const extra=['massage_morning','massage_midday','massage_evening','fascia','spa']
export const standardIds=[...extra,'standard']
export const channels=['fast','standard',...extra]
const need=ok=>{if(!ok)throw Error('Invalid campaign configuration')}
const clock=n=>[Math.floor(n/60),n%60].map(v=>String(v).padStart(2,'0')).join(':')
export const multiEnabled=env=>env.PROMOTION_MULTI_ENABLED==='1'
// Derive every executable limit on the server, including fractional yuan remainders.
export function compileGroup(day,rows,g){
    const {ids,on,split,paused,held}=g
    const {fen,windows,bids}=rows.standard
    need([on,paused].every(v=>typeof v==='boolean')&&['weight','equal'].includes(split))
    for(const list of [ids,held]){
        need(Array.isArray(list)&&list.length===new Set(list).size&&list.every(id=>standardIds.includes(id)))
    }
    need(held.every(id=>ids.includes(id))&&!(ids.includes('standard')&&ids.some(id=>extra.slice(0,3).includes(id))))
    const spans=sharedRanges(g,day)
    const base=validateDraft({fast:rows.fast,standard:{fen,bids,windows:[]}})
    need(Array.isArray(windows)&&windows.length<=800&&windows.every(w=>ids.includes(w.id)))
    const projected=on?allocate({ids,split,spans},day,fen):[]
    const eligible=on?[...new Set(projected.map(w=>w.id))]:ids
    need(eligible.length>0)
    let used=0
    const slots=[]
    for(const id of eligible){
        const [lo,hi]=limits(id,day)
        const input=windows.filter(w=>w.id===id).map(({id,...w})=>w)
        const checked=validateDraft({fast:{fen,windows:input},standard:base.standard}).fast.windows
        need(checked.length>0&&checked.every(w=>w.fen>0&&w.start>=clock(lo)&&w.end<=clock(hi)&&
            [w.start,w.end].every(t=>Number(t.slice(-2))%5===0)))
        const sum=checked.reduce((n,w)=>n+w.fen,0)
        if(on){
            const expected=projected.filter(w=>w.id===id)
            need(checked.length===expected.length&&checked.every((w,i)=>w.start===clock(expected[i].a)&&
                w.end===clock(expected[i].b)&&w.fen===expected[i].fen))
        }
        used+=sum
        need(used<=fen)
        slots.push(...checked.map(w=>({id,...w})))
        if(!paused&&!held.includes(id)){
            if(id==='standard')base.standard={fen:sum,bids:base.standard.bids,windows:checked}
            else base[id]={fen:sum,windows:checked}
        }
    }
    need(slots.length===windows.length)
    base.group={ids,on,spans,split,paused,held,fen,windows:slots}
    return base
}

export function publicRows(plan){
    const {fast,standard}=plan
    return {fast,standard}
}
export function groupView(plan){
    if(!plan?.group)return null
    const {fen,windows,...group}=plan.group
    return {group,rows:{fast:plan.fast,standard:{fen,windows,bids:plan.standard.bids}}}
}

// Never allow the original massage plan and one of its time slices to overlap.
export function compatible(id,flows,day,now){
    const siblings=extra.slice(0,3)
    const others=id==='standard'?siblings:siblings.includes(id)?['standard',...siblings.filter(k=>k!==id)]:[]
    return others.every(key=>{
        const f=flows.find(v=>v.id===key)
        const age=now-Date.parse(day+'T'+f?.last+'+08:00')
        return age>=-1000&&age<90000&&['已暂停','已结束'].includes(f?.metrics.status)
    })
}

// The daily cap covers spend already incurred before a switch, including removed plans.
// Do not treat missing or stale readings as zero available spend.
export function groupRemaining(group,flows,day,now){
    if(!group)return Infinity
    let left=group.fen
    for(const id of standardIds){
        const f=flows.find(v=>v.id===id)
        const age=now-Date.parse(day+'T'+f?.last+'+08:00')
        const cost=f?.metrics?.spent
        if(!(age>=-1000&&age<90000&&Number.isSafeInteger(cost)&&cost>=0)||
            ['来源未接入','数据陈旧','阻塞'].includes(f.state))return 0
        left-=cost
    }
    return Math.max(0,left)
}
