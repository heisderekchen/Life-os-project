import {standardIds} from './campaigns.mjs'

const names={standard:'原按摩',massage_morning:'按摩·早',massage_midday:'按摩·中',
    massage_evening:'按摩·晚',fascia:'筋膜刀',spa:'精油SPA'}
const fields=['spent','views','clicks','address','calls','deals','favorites']
const number=n=>Number.isSafeInteger(n)&&n>=0?n:null

// Shared read-only projection. Keep the execution flows, device locks and draft separate.
export function standardSummary(plan,control,now=Date.now()){
    const {live,metrics,allowed}=plan.multi
    if(!live)return null
    const {group,rows:{standard}}=live
    const clock=new Date(now+28800000).toISOString().slice(11,16)
    const ids=standardIds.filter(id=>group.ids.includes(id))
    const other=standardIds.filter(id=>!ids.includes(id))
    const spent=standardIds.map(id=>number(metrics[id]?.spent))
    const capped=spent.every(v=>v!=null)&&spent.reduce((n,v)=>n+v,0)>=standard.fen
    const rows=[...ids,...other].map(id=>{
        const v=metrics[id],selected=ids.includes(id)
        const windows=standard.windows.filter(w=>w.id===id).map(({start,end,fen})=>({start,end,fen}))
        const budget=windows.reduce((n,w)=>n+w.fen,0)
        const held=group.paused||group.held.includes(id)
        const current=windows.find(w=>w.start<=clock&&clock<w.end)
        const next=windows.find(w=>w.start>clock)?.start
        const age=now-Date.parse(plan.day+'T'+v?.last+'+08:00')
        const fresh=age>=-30000&&age<300000&&['已暂停','已结束','推广中'].includes(v?.status)
        const hold=control?.holds?.[id]
        const job=control?.jobs?.find(j=>j.channel===id)
        const pending=job&&['queued','running'].includes(job.state)
        const pause=job?.target==='已暂停'&&job.state==='verified'&&current&&
            job.requestedAt>=Date.parse(plan.day+'T'+current.start+':00+08:00')?job.pause?.reason:null
        const phase=!fresh?'待核验':v.status==='推广中'?'推广中':v.status==='已结束'?'已结束':
            hold?'待核验':!selected?'未纳入':held?'暂停排期':!windows.length?'无时段':
            !allowed?'未授权':pending||control?.rechecking?.includes(id)?'核验中':
            capped?'总预算用完':number(v.spent)!=null&&v.spent>=budget?'预算已用完':
            number(v.spent)!=null&&number(v.budget)!=null&&v.spent>=v.budget?'平台限额':
            pause==='slot'?'时段额度用完':pause==='manual'?'人工暂停':
            current?'时段内暂停':next?'待投放':'时段已过'
        return {id,name:names[id],selected,phase,last:v?.last??null,windows,
            budget,next,
            warning:!!hold||phase==='待核验'||phase==='时段内暂停'||phase==='未授权'||
                (phase==='推广中'&&(!selected||held||!current)),
            metrics:Object.fromEntries(fields.map(k=>[k,number(v?.[k])]))}
    })
    // Existing plan spend still counts against the shared daily cap after switching plans.
    const items=rows.filter(r=>r.selected||r.phase==='推广中'||control?.holds?.[r.id]||fields.some(k=>r.metrics[k]>0))
    const totals={budget:standard.fen}
    for(const k of fields)totals[k]=items.length&&items.every(r=>r.metrics[k]!=null)?items.reduce((n,r)=>n+r.metrics[k],0):null
    const selected=items.filter(r=>r.selected)
    const active=items.filter(r=>r.phase==='推广中').length
    const waiting=selected.filter(r=>r.phase==='待投放').length
    const uncertain=!selected.length||items.some(r=>r.phase==='待核验')
    const status=active?'推广中':uncertain?'待核验':selected.every(r=>r.phase==='已结束')?'已结束':'已暂停'
    return {items,active,waiting,uncertain,totals,status,last:items.length&&items.every(r=>r.last)?items.map(r=>r.last).sort()[0]:null}
}

// Older Android clients require one non-overlapping schedule, even for parallel plans.
export function mergedWindows(items){
    const result=[]
    const slots=items.filter(r=>r.selected&&r.phase!=='暂停排期').flatMap(r=>r.windows)
    for(const w of slots.sort((a,b)=>a.start.localeCompare(b.start))){
        const prev=result.at(-1)
        if(prev&&w.start<prev.end){
            if(w.end>prev.end)prev.end=w.end
            prev.fen+=w.fen
        }else result.push({...w})
    }
    return result
}
