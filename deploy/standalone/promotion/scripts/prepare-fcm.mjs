// Run in the service's private configuration directory. File paths only.
// Exclusive creation prevents overwriting a working key during rotation.
import {readFileSync,openSync,closeSync,writeFileSync} from 'node:fs'
import {resolve} from 'node:path'
import {createPrivateKey} from 'node:crypto'

const [androidPath,serverPath,out]=process.argv.slice(2)
if(!androidPath||!serverPath||!out)throw Error('Expected android-json service-account-json private-output-file')
const parse=p=>JSON.parse(readFileSync(p,'utf8'))
const {project_info:project,client}=parse(androidPath)
const app=client.find(item=>item.client_info.android_client_info?.package_name==='studio.myos.promotion.preview')
const {type,project_id,private_key,client_email}=parse(serverPath)
const senderId=project.project_number, appId=app?.client_info.mobilesdk_app_id
const apiKey=app?.api_key?.[0]?.current_key
if(type!=='service_account'||project_id!==project.project_id||!client_email?.endsWith('@'+project_id+'.iam.gserviceaccount.com')||
   !appId?.startsWith('1:'+senderId+':android:')||!/^AIza[\w-]{35}$/.test(apiKey)||createPrivateKey(private_key).asymmetricKeyType!=='rsa'){
   throw Error('Check package name, sender identity and project match')
}
const file=openSync(resolve(out),'wx',0o600)
try{writeFileSync(file,JSON.stringify({project_id,client_email,private_key,android:{appId,apiKey,senderId}}))}
finally{closeSync(file)}
console.log('FCM private file prepared. No messages sent.')
