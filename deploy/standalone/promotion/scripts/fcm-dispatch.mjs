// Scheduled only. No public HTTP handler. No data, credentials or tokens in logs.
const base='https://happyspa.studio/workbench/api/promotion/widget/delivery'
const oauth='https://oauth2.googleapis.com/token'
const send='https://fcm.googleapis.com/v1/projects/myos-promotion/messages:send'
const packageName='studio.myos.promotion.preview'
const form='urn:ietf:params:oauth:grant-type:jwt-bearer'

export async function forward(job,http=fetch){
    if(!job || typeof job.assertion!=='string'||job.assertion.length>2400 ||
        (job.probe!==true && (typeof job.token!=='string'|| !/^[A-Za-z0-9_:.~-]{20,4096}$/.test(job.token))))return 'invalid'
    const post={method:'POST',redirect:'error'}
    let stage='oauth'
    try{
        const grant=await http(oauth,{...post,signal:AbortSignal.timeout(7000),
            body:new URLSearchParams({grant_type:form,assertion:job.assertion})})
        if(!grant.ok)return 'oauth-'+grant.status
        const {access_token}=await grant.json()
        if(!access_token)return 'oauth-invalid'
        stage='fcm'
        const target=job.probe===true?{topic:'myos_configuration_probe'}:{token:job.token}
        const reply=await http(send,{...post,signal:AbortSignal.timeout(7000),
            headers:{authorization:'Bearer '+access_token,'content-type':'application/json'},
            body:JSON.stringify({...(job.probe===true?{validate_only:true}:{}),message:{...target,
                data:{event:'promotion.updated'},android:{priority:'NORMAL',ttl:'120s',restricted_package_name:packageName}}})})
        const result=await reply.json().catch(()=>null)
        if(reply.ok && (job.probe || result?.name))return 'ok'
        if(reply.status===404&&result?.error?.details?.some(e=>e.errorCode==='UNREGISTERED'))return 'gone'
        return 'fcm-'+reply.status
    }catch{return stage+'-network'}
}

async function run(env,http=fetch){
    if(!env.PICKUP)return
    const stop=Date.now()+63000
    const call=(body,ms)=>http(base,{method:'POST',redirect:'error',signal:AbortSignal.timeout(ms),
        headers:{authorization:'Delivery '+env.PICKUP,'content-type':'application/json'},body:JSON.stringify(body)})
    for(let i=0;i<8 && Date.now()<stop;i++){
        const resp=await call({},30000)
        if(resp.status===204)continue
        if(!resp.ok)return
        const job=await resp.json()
        const outcome=await forward(job,http)
        const receipt=await call({id:job.id,outcome},6000)
        if(!receipt.ok)return
    }
}
export default {async scheduled(_,env){await run(env)}}
