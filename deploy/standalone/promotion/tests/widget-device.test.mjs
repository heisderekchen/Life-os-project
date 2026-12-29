import {test} from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {generateKeyPairSync} from 'node:crypto'
import {mkdtempSync, writeFileSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {widgetDevice} from '../widget-device.mjs'
import {fcmSender} from '../fcm.mjs'

const owner={type:'account',legacyOwner:true,accountId:'a',sessionVersion:1}
const registration='fixture_token_123456789'
const tick=()=>new Promise(r=>setImmediate(r))
function fixture(t,sender=null) {
    const db=new DatabaseSync(':memory:')
    db.exec(`CREATE TABLE platform_accounts(account_id,username,legacy_owner,enabled,session_version);
        INSERT INTO platform_accounts VALUES ('a','owner',1,1,1)`)
    let clock=Date.now()
    const device=widgetDevice(db,'/workbench', user=>{
        assert.equal(user,'owner')
        return Response.json({capturedAt:clock,flows:[]})
    },sender,()=>clock)
    t.after(()=>{device.close();db.close()})
    const post=(path,token,body={},who=null,origin=false,https=true,headers={})=>
        device.handle(new Request('https://fixture.invalid/workbench/api/promotion/widget/'+path,
            {method:'POST',body:JSON.stringify(body),headers:{'content-type':'application/json',
                ...(token?{authorization:'Widget '+token}:{}),...headers}}),who,https,origin)
    const link=async()=>(await (await post('link',null,{},owner,true)).json()).token
    return {db,device,post,link,advance:hours=>clock+=hours*3600000}
}
test('only same-origin owner can pair, gestures cannot turn a phone into a workbench principal',async t=>{
    const {db,post,link}=fixture(t)
    for(const who of [null,{...owner,type:'legacy'},{...owner,legacyOwner:false}])
        assert.equal((await post('link',null,{},who,true)).status,403)
    assert.equal((await post('link',null,{},owner,false)).status,403)
    assert.equal((await post('link',null,{},owner,true,false)).status,403)
    const key=await link()
    assert.notEqual(db.prepare('SELECT digest FROM promotion_widget_device').get().digest,key)
    for(const p of ['link','snapshot?verify=1','snapshot?control=1','sync','controller','snapshot?day=2026-10-11'])
        assert.equal((await post(p,key)).status,403)
    for(const h of [{cookie:'test=abc'},{origin:'https://example.invalid'}])
        assert.equal((await post('snapshot',key,{},null,false,true,h)).status,403)
    assert.equal((await post('snapshot',key,{control:true})).status,400)
    assert.equal((await post('snapshot',key,{registration:{}})).status,400)
    assert.equal((await post('snapshot',key+'bad')).status,403)
    assert.equal((await (await post('snapshot',key)).json()).push,'unconfigured')
})
test('survives website expiry and renews during normal use, stops after prolonged inactivity',async t=>{
    const {post,link,advance}=fixture(t)
    const key=await link()
    for(const h of [9,24,35*24,32*24,40*24]){
        advance(h)
        assert.equal((await post('snapshot',key)).status,200)
    }
    advance(46*24)
    assert.equal((await post('snapshot',key)).status,403)
})
test('device replacement, disconnect, account disabled and credential version invalidation',async t=>{
    const {db,post,link}=fixture(t)
    const old=await link(), key=await link()
    assert.equal((await post('snapshot',old)).status,403)
    assert.equal((await post('revoke',old)).status,403)
    assert.equal((await post('revoke',key)).status,200)
    assert.equal((await post('snapshot',key)).status,403)
    const next=await link()
    assert.equal((await post('revoke',null,{},owner,true)).status,200)
    assert.equal((await post('snapshot',next)).status,403)
    const renewed=await link()
    db.exec('UPDATE platform_accounts SET enabled=0')
    assert.equal((await post('snapshot',renewed)).status,403)
    db.exec('UPDATE platform_accounts SET enabled=1, session_version=2')
    assert.equal((await post('snapshot',renewed)).status,403)
})
test('FCM registration refresh, invalid token and no more traffic after widget removal',async t=>{
    const seen=[]
    const {device,post,link}=fixture(t,{send:async r=>{seen.push(r);return r===registration?'gone':'ok'}})
    const key=await link()
    const sync=async registration=>(await (await post('snapshot',key,{registration})).json()).push
    assert.equal(await sync(registration),'registered')
    device.signal();await tick()
    assert.equal(await sync(registration),'expired')
    device.signal();await tick()
    assert.equal(await sync(registration+'2'),'registered')
    device.signal();await tick()
    assert.equal(await sync(null),'unregistered')
    device.signal();await tick()
    assert.deepEqual(seen,[registration,registration+'2'])
})
test('FCM uses fixed OAuth and HTTP v1 endpoints, no business fields in wake-up, expires cached auth',async t=>{
    const temp=mkdtempSync(join(tmpdir(),'widget-fcm-'))
    t.after(()=>rmSync(temp,{recursive:true,force:true}))
    const file=join(temp,'test.json')
    const {privateKey}=generateKeyPairSync('rsa',{modulusLength:2048})
    writeFileSync(file,JSON.stringify({client_email:'test@demo-phone.iam.gserviceaccount.com',project_id:'demo-phone',
        private_key:privateKey.export({type:'pkcs8',format:'pem'}),android:{senderId:'123',appId:'1:123:android:test',apiKey:'AIza'+'a'.repeat(35)}}))
    let clock=Date.now(), auth=0, sends=0
    const sender=fcmSender(file,async (url,options)=>{
        if(url==='https://oauth2.googleapis.com/token'){
            auth++
            return Response.json({access_token:'fixture',expires_in:3600})
        }
        assert.equal(url,'https://fcm.googleapis.com/v1/projects/demo-phone/messages:send')
        assert.equal(options.headers.authorization,'Bearer fixture')
        const {message}=JSON.parse(options.body)
        assert.deepEqual(message.data,{event:'promotion.updated'})
        assert.equal(message.notification,undefined)
        assert.equal(message.android.priority,'NORMAL')
        assert.equal(message.token,registration)
        sends++
        if(sends===3)return Response.json({error:{details:[{errorCode:'UNREGISTERED'}]}},{status:404})
        if(sends===4)return new Response(null,{status:429})
        return Response.json({name:'ok'})
    },()=>clock)
    assert.deepEqual(Object.keys(sender.android).sort(),['apiKey','appId','project','senderId'])
    assert.equal(await sender.send(registration),'ok')
    assert.equal(await sender.send(registration),'ok')
    assert.equal(auth,1)
    clock+=3600000
    assert.equal(await sender.send(registration),'gone')
    assert.equal(auth,2)
    assert.equal(await sender.send(registration),'quota')
})

test('no network when disabled, concurrent changes yield one follow-up and old replies never overwrite a new phone',async t=>{
    let complete
    const seen=[]
    const {post,link,device,db}=fixture(t,{send:r=>new Promise(resolve=>{seen.push(r);complete=resolve})})
    device.signal()
    const old=await link()
    await post('snapshot',old,{registration})
    device.signal();device.signal();device.signal()
    assert.equal(seen.length,1)
    const next=await link()
    const nextToken=registration+'2'
    await post('snapshot',next,{registration:nextToken})
    complete('gone')
    await tick()
    assert.deepEqual(seen,[registration,nextToken])
    complete('ok')
    await tick()
    assert.equal((await (await post('snapshot',next,{registration:nextToken})).json()).push,'registered')
    db.exec('UPDATE platform_accounts SET enabled=0')
    device.signal();await tick()
    assert.equal(seen.length,2)
})
test('sender exceptions degrade status and never suppress a new registration',async t=>{
    let sends=0
    const {post,link,device}=fixture(t,{send:async()=>{if(++sends===1)throw new Error('offline');return 'ok'}})
    const key=await link()
    await post('snapshot',key,{registration})
    device.signal();await tick()
    assert.equal((await (await post('snapshot',key,{registration})).json()).push,'delayed')
    await post('snapshot',key,{registration:registration+'new'})
    device.signal();await tick()
    assert.equal(sends,2)
})

test('unverified sender stays delayed; registration, acceptance and readback are separate',async t=>{
    const sender={ready:false,send:async()=>{sender.ready=true;return 'ok'}}
    const {device,post,link,advance}=fixture(t,sender)
    const key=await link()
    assert.equal((await (await post('snapshot',key,{registration})).json()).push,'delayed')
    const first=device.status()
    assert.equal(first.registered,true)
    assert.equal(first.lastAccepted,null)
    advance(1)
    device.signal()
    await tick()
    assert.ok(device.status().lastAccepted>first.lastRead)
    advance(1)
    assert.equal((await (await post('snapshot',key,{registration})).json()).push,'registered')
    assert.ok(device.status().lastRead>device.status().lastAccepted)
    assert.ok(!JSON.stringify(device.status()).includes(registration))
    await link()
    assert.equal(device.status().lastRead,null)
    assert.equal(device.status().registered,false)
})

test('device wait works without FCM, catches a gap and never forwards a snapshot',async t=>{
    const {post,device,link}=fixture(t)
    const key=await link()
    const {revision}=await (await post('snapshot',key)).json()
    assert.match(revision,/^[0-9a-f]{32}$/)
    const read=device.status().lastRead
    const first=post('watch',key,{revision})
    await tick()
    assert.equal(device.status().watchers,1)
    device.signal()
    for(const response of [await first,await post('watch',key,{revision})]){
        assert.equal(response.status,204)
        assert.equal(response.headers.get('x-myos-change'),'1')
        assert.equal(await response.text(),'')
    }
    assert.equal(device.status().lastRead,read)
    assert.equal(device.status().watchers,0)
})
test('watch rejects non-device grants, extra fields and sessions, stops on replacement',async t=>{
    const {post,link,device}=fixture(t)
    const key=await link()
    const {revision}=await (await post('snapshot',key,{registration})).json()
    assert.equal((await post('watch',null,{revision},owner,true)).status,403)
    assert.equal((await post('watch',key,{revision},null,false,false)).status,403)
    assert.equal((await post('watch',key,{revision},null,false,true,{cookie:'x=y'})).status,403)
    assert.equal((await post('watch',key,{revision,registration})).status,400)
    assert.equal((await post('watch',key,{revision:null})).status,400)
    const waits=[post('watch',key,{revision}),post('watch',key,{revision})]
    await tick()
    assert.equal(device.status().registered,true)
    assert.equal((await post('watch',key,{revision})).status,429)
    await link()
    for(const reply of await Promise.all(waits))assert.equal(reply.status,403)
    assert.equal(device.status().watchers,0)
})
test('cancelled waits detach and stale sessions cannot observe another collection',async t=>{
    const {post,link,device,advance}=fixture(t)
    const key=await link()
    const {revision}=await (await post('snapshot',key)).json()
    const ac=new AbortController()
    const read=device.handle(new Request('https://fixture.invalid/workbench/api/promotion/widget/watch',{
        method:'POST',body:JSON.stringify({revision}),signal:ac.signal,
        headers:{'content-type':'application/json',authorization:'Widget '+key}}),null,true,false)
    await tick();ac.abort()
    assert.equal((await read).headers.get('x-myos-change'),'0')
    assert.equal(device.status().watchers,0)
    const wait=post('watch',key,{revision})
    await tick();advance(46*24);device.signal()
    assert.equal((await wait).status,403)
})
