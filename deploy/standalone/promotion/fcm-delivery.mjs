import {randomBytes,createHash,timingSafeEqual} from 'node:crypto'

// A short-lived, authenticated reverse channel. Only the application's fixed
// FCM message is handed off. Single-use receipts never contain credentials.
export function delivery(pin,{waitMs=23000,timeoutMs=22000}={}){
    const waiting=new Set(), pending=new Map()
    let lastSeen=0, lastResult=null
    const empty=(status=204)=>new Response(null,{status,headers:{'cache-control':'no-store'}})
    function drain(){
        for(const [id,job] of pending){
            if(job.picked)continue
            if(!job.authorized()){job.finish('cancelled');continue}
            const take=waiting.values().next().value
            if(!take)break
            job.picked=true
            take(Response.json({id,...job.payload},{headers:{'cache-control':'no-store'}}))
        }
    }
    function submit(payload,authorized=()=>true){
        if(pending.size>=3)return Promise.resolve('busy')
        return new Promise(resolve=>{
            const id=randomBytes(24).toString('base64url')
            const timer=setTimeout(()=>finish('timeout'),timeoutMs)
            function finish(result){
                clearTimeout(timer);pending.delete(id);lastResult=result;resolve(result)
            }
            pending.set(id,{payload,finish,picked:false,authorized})
            drain()
        })
    }
    async function handle(req,secure,signal=req.signal){
        const token=/^Delivery ([a-f0-9]{64})$/.exec(req.headers.get('authorization')||'')?.[1]
        if(!secure||req.method!=='POST'||new URL(req.url).search||
            req.headers.has('cookie')||req.headers.has('origin')||
            req.headers.get('content-type')!=='application/json'||!token||
            !timingSafeEqual(createHash('sha256').update(token).digest(),Buffer.from(pin,'hex')))return empty(403)
        const body=await req.json().catch(()=>null)
        if(!body||typeof body!=='object'||Array.isArray(body))return empty(400)
        if(Object.keys(body).length){
            const job=pending.get(body.id)
            if(!job?.picked||typeof body.outcome!=='string'||
                !/^(ok|gone|invalid|(?:oauth|fcm)-(?:[0-9]{3}|invalid|network))$/.test(body.outcome))return empty(409)
            job.finish(body.outcome)
            return empty()
        }
        if(waiting.size>=3)return empty(429)
        lastSeen=Date.now()
        if(signal.aborted)return empty()
        return new Promise(resolve=>{
            const cancel=()=>finish(empty())
            const timer=setTimeout(cancel,waitMs)
            function finish(value){
                clearTimeout(timer);waiting.delete(finish);signal.removeEventListener('abort',cancel);resolve(value)
            }
            waiting.add(finish)
            signal.addEventListener('abort',cancel,{once:true})
            drain()
        })
    }
    return {submit,handle,active:()=>lastSeen>0 && Date.now()-lastSeen<85000,
        status:()=>({lastSeen,lastResult,waiting:waiting.size}),
        close(){for(const f of waiting)f(empty(503));for(const job of pending.values())job.finish('timeout')}}
}
