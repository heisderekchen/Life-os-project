import {createHash,generateKeyPairSync,timingSafeEqual,X509Certificate} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {existsSync,linkSync,mkdirSync,readFileSync,unlinkSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {checkFCMNetwork} from './fcm-network.mjs'
import {fcmSender} from './fcm.mjs'
import {json} from './src/app/response.mjs'

// SHA-256 commitment to one exact public Android config with a random 256-bit
// nonce. No arbitrary project, private key, URL or account can be submitted.
const pinned = '3425fb7213d6d9038f78d28ae144b06e6a3286b460ccae04c3f914a661209fb8'
export function managedIdentity(dataDir, commitment=pinned, transport=fetch, delivery=null) {
    const dir=join(dataDir,'.widget-fcm')
    const file=join(dir,'identity.json')
    let sender=existsSync(file)?fcmSender(file,transport,Date.now,delivery):null
    function initialize(android) {
        mkdirSync(dir,{recursive:true,mode:0o700})
        const {privateKey}=generateKeyPairSync('rsa',{modulusLength:2048})
        const pem=privateKey.export({type:'pkcs8',format:'pem'})
        const keyPath=join(dir,'key.'+process.pid)
        writeFileSync(keyPath,pem,{flag:'wx',mode:0o600})
        let cert
        try {
            cert=execFileSync('openssl',['req','-x509','-new','-key',keyPath,
                '-sha256','-days','730','-subj','/CN=FCM','-addext','basicConstraints=critical,CA:FALSE'],
                {encoding:'utf8',timeout:5000,stdio:['ignore','pipe','ignore']})
        } finally {unlinkSync(keyPath)}
        if(!new X509Certificate(cert).checkPrivateKey(privateKey))throw Error()
        const tmp=file+'.'+process.pid
        writeFileSync(tmp,JSON.stringify({project_id:'myos-promotion',
            client_email:'myos-fcm@myos-promotion.iam.gserviceaccount.com',
            private_key:pem,cert,android}),{flag:'wx',mode:0o600})
        try {linkSync(tmp,file)} finally {unlinkSync(tmp)}
    }
    async function configure(req,secure,status=()=>({})) {
        const deny=()=>json({error:'Forbidden'},403)
        if(!secure || req.method!=='POST' || new URL(req.url).search ||
           req.headers.has('origin') || req.headers.has('cookie') ||
           req.headers.get('content-type')!=='application/json')return deny()
        const buf=Buffer.from(await req.arrayBuffer())
        if(buf.length>1024 || !timingSafeEqual(createHash('sha256').update(buf).digest(),Buffer.from(commitment,'hex')))return deny()
        try {
            if(req.headers.get('x-myos-diagnostics')==='network'){
                const [network,validation]=await Promise.all([checkFCMNetwork(),sender?.validate()])
                return json({network,validation:validation??'unconfigured',device:status(),delivery:delivery?.status()})
            }
            if(!existsSync(file))initialize(JSON.parse(buf).android)
            sender??=fcmSender(file,transport,Date.now,delivery)
            if(!sender)throw Error()
            const {cert}=JSON.parse(readFileSync(file,'utf8'))
            return json({certificate:new X509Certificate(cert).toString(),validation:await sender.validate()})
        } catch {return json({error:'Identity unavailable'},503)}
    }
    return {configure,get sender(){return sender}}
}
