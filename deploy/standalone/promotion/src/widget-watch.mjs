import {mergedWindows} from './standard-summary.mjs'
// A wake-up is a hint only. Every data read passes through the normal owner check again.
export function widgetWatch(timeoutMs=25000, limit=32) {
    const pending=new Set()
    function signal(changed=true) {
        for(const finish of pending) finish(changed)
    }
    function wait(db,after,signal) {
        if(pending.size>=limit)return new Response(null,{status:429,headers:{'retry-after':'30'}})
        const result=changed=>new Response(null,{status:204,headers:{
            'cache-control':'private, no-store','x-myos-change':changed?'1':'0'
        }})
        // The adapter reads SQLite synchronously. No await between checking and subscribing.
        const latest=db.prepare('SELECT captured_at FROM daily_operations_source WHERE id=1').first('captured_at')
        if(latest>after)return result(true)
        if(signal?.aborted)return result(false)
        return new Promise(resolve=>{
            const cancel=()=>finish(false)
            const timer=setTimeout(cancel,timeoutMs)
            function finish(changed) {
                clearTimeout(timer)
                signal?.removeEventListener('abort',cancel)
                pending.delete(finish)
                resolve(result(changed))
            }
            pending.add(finish)
            signal?.addEventListener('abort',cancel,{once:true})
        })
    }
    return {wait,signal}
}

export async function widgetSnapshot(response) {
    if(!response.ok)return response
    const {day,capturedAt,plan,flows,control,verification}=await response.json()
    const {version,mode,automatic,rows}=plan
    const summary=plan.multi?.summary
    const projection={day:plan.day,version,mode,automatic,rows}
    if(summary){
        projection.standardPlans=summary.items
        projection.rows={fast:rows.fast,standard:{fen:summary.totals.budget,windows:mergedWindows(summary.items)}}
    }
    return Response.json({
        day,capturedAt,widgetVersion:1,
        plan:projection,
        flows:flows.map(({id,last,state,metrics={}})=>{
            if(summary&&id==='standard'){
                const {budget,...values}=summary.totals
                return {id,last:summary.last,state:summary.uncertain?'数据陈旧':'进行中',
                    metrics:{...values,status:summary.status}}
            }
            const {spent,status,views,clicks,address,calls,deals,favorites}=metrics
            return {id,last,state,metrics:{spent,status,views,clicks,address,calls,deals,favorites}}
        }),
        control:{holds:control?.holds,runs:control?.runs,jobs:control?.jobs},
        verification
    },{headers:{'cache-control':'private, no-store'}})
}
