import {readFileSync} from 'node:fs'
import {createPrivateKey, sign} from 'node:crypto'

const oauth = 'https://oauth2.googleapis.com/token'
const scope = 'https://www.googleapis.com/auth/firebase.messaging'
const b64 = obj=>Buffer.from(JSON.stringify(obj)).toString('base64url')

// The app receives only the four public Android identifiers. Never spread the
// server JSON into an API response, logs, CI artifacts, or the Android build.
export function fcmSender(file, transport=fetch, now=Date.now, delivery=null) {
    if(!file)return null
    try{
        const {project_id:project,private_key,client_email:email,android} =
            JSON.parse(readFileSync(file,'utf8'))
        const {appId,apiKey,senderId}=android
        if(!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project) ||
            !/^\d+$/.test(senderId)||typeof appId!=='string' ||
            !appId.startsWith('1:'+senderId+':android:') || !/^AIza[\w-]{35}$/.test(apiKey)||
            !email.endsWith('@'+project+'.iam.gserviceaccount.com'))throw Error()
        const key=createPrivateKey(private_key)
        if(key.asymmetricKeyType!=='rsa')throw Error()
        let cached, expires=0, ready=false
        function signedAssertion(t,lifetime){
            const body=b64({alg:'RS256',typ:'JWT'})+'.'+b64({iss:email,scope,aud:oauth,iat:t,exp:t+lifetime})
            return body+'.'+sign('sha256',Buffer.from(body),key).toString('base64url')
        }
        async function access(){
            const t=Math.floor(now()/1000)
            if(cached && expires>t+120)return cached
            const assertion=signedAssertion(t,3600)
            const r=await transport(oauth,{method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),
                body:new URLSearchParams({grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer',assertion})})
            if(!r.ok)throw Object.assign(Error(),{oauthStatus:r.status})
            const token=await r.json()
            if(!token.access_token)throw Error()
            cached=token.access_token
            expires=t+Math.min(3600,Number(token.expires_in)||0)
            return cached
        }
        async function submit(token,probe){
            try{
                const url='https://fcm.googleapis.com/v1/projects/'+project+'/messages:send'
                const response=await transport(url,{method:'POST',redirect:'error',
                    headers:{authorization:'Bearer '+await access(),'content-type':'application/json'},
                    signal:AbortSignal.timeout(8000),
                    body:JSON.stringify({...(probe?{validate_only:true}:{}),
                        message:{...(probe?{topic:'myos_configuration_probe'}:{token}),data:{event:'promotion.updated'},
                        android:{priority:'NORMAL',ttl:'120s',restricted_package_name:'studio.myos.promotion.preview'}}})})
                const result=await response.json().catch(()=>null)
                if(probe)return response.ok?'ok':'fcm-'+response.status
                if(response.ok&&result?.name)return 'ok'
                if(response.status===401){cached=null;return 'retry'}
                if(response.status===404 && result?.error?.details?.some(e=>e.errorCode==='UNREGISTERED'))return 'gone'
                if(response.status===429)return 'quota'
                return response.status>=500?'retry':'rejected'
            }catch(error){
                if(probe)return error?.oauthStatus?'oauth-'+error.oauthStatus:cached?'fcm-network':'oauth-network'
                return 'retry'
            }
        }
        async function attempt(token,probe,authorized){
            let outcome
            if(delivery?.active()){
                const assertion=signedAssertion(Math.floor(now()/1000),120)
                const reply=await delivery.submit({assertion,...(probe?{probe:true}:{token})},authorized)
                if(reply==='cancelled')return 'retry'
                outcome=probe||reply==='ok'||reply==='gone'?reply:reply==='fcm-429'?'quota':'retry'
            }else outcome=await submit(token,probe)
            ready=outcome==='ok'
            return outcome
        }
        return {android:{project,appId,apiKey,senderId},get ready(){return ready},
            send:(token,authorized)=>attempt(token,false,authorized),validate:()=>attempt(null,true)}
    }catch{
        console.error('Promotion FCM unavailable: invalid or missing credentials file')
        return null
    }
}
