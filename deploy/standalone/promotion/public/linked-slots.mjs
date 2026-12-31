// Shared by the editor and the server. Ranges are half-open, in Beijing minutes.
export function limits(id,day){
    const start=[1,2,3,4].includes(new Date(day).getUTCDay())?540:600
    switch(id){
        case 'massage_morning':return [start,720]
        case 'massage_midday':return [720,960]
        case 'massage_evening':return [960,1200]
        default:return [start,1200]
    }
}

// Older one-range drafts only have a and b. Never merge touching ranges:
// their budgets and the scheduler's run boundaries are independent.
export function sharedRanges(group,day){
    const input=group.spans===undefined?[{a:group.a,b:group.b}]:group.spans
    const [lo,hi]=limits('standard',day)
    if(!Array.isArray(input)||!input.length||input.length>(hi-lo)/5)throw Error('请保留至少一个联动时段')
    let end=lo
    return input.map(({a,b})=>{
        if(![a,b].every(t=>Number.isInteger(t)&&t%5===0)||a<lo||b>hi||a>=b)
            throw Error('时段须在可投范围内，结束时间须晚于开始时间')
        if(a<end)throw Error('联动时段不能重叠')
        end=b
        return {a,b}
    })
}

export function divide({a,b},n){
    const ticks=(b-a)/5
    if(!Number.isInteger(n)||n<2||n>ticks)throw Error('每段至少 5 分钟')
    const edge=i=>a+5*Math.round(i*ticks/n)
    return Array.from({length:n},(_,i)=>({a:edge(i),b:edge(i+1)}))
}

// Fill the longest gap. On a full schedule insert a boundary without extending it.
export function insertRange(spans,day){
    const [lo,hi]=limits('standard',day)
    const longest=(x,y)=>x.b-x.a>=y.b-y.a?x:y
    const gap=[...spans,{a:hi}].map(({a},i)=>({a:i?spans[i-1].b:lo,b:a})).reduce(longest)
    if(gap.b>gap.a){
        const item={a:gap.a,b:Math.min(gap.b,gap.a+60)}
        return [...spans,item].sort((x,y)=>x.a-y.a)
    }
    const widest=spans.reduce(longest)
    return spans.flatMap(s=>s===widest?divide(s,2):[s])
}

// Round cumulative amounts in integer fen, first by plan, then by duration.
// More cuts within one plan do not give that plan a larger daily allocation.
export function allocate({ids,split,spans},day,fen){
    const active=[]
    for(const id of ids){
        const [lo,hi]=limits(id,day)
        const parts=spans.map(({a,b})=>({a:Math.max(a,lo),b:Math.min(b,hi)})).filter(s=>s.a<s.b)
        if(parts.length)active.push({id,parts,weight:split==='weight'&&id==='massage_midday'?2:1})
    }
    const total=active.reduce((sum,p)=>sum+p.weight,0)
    let used=0,units=0
    return active.flatMap(({id,weight,parts})=>{
        units+=weight
        const share=Math.round(fen*units/total)-used
        used+=share
        const duration=parts.reduce((sum,p)=>sum+p.b-p.a,0)
        let elapsed=0,assigned=0
        return parts.map(({a,b})=>{
            elapsed+=b-a
            const part=Math.round(share*elapsed/duration)-assigned
            assigned+=part
            return {id,a,b,fen:part}
        })
    })
}
