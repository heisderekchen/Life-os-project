import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes,createHash} from 'node:crypto'
import {delivery} from '../fcm-delivery.mjs'
import {forward} from '../scripts/fcm-dispatch.mjs'

function fixture(t,waitMs=100){
    const token=randomBytes(32).toString('hex')
    const bridge=delivery(createHash('sha256').update(token).digest('hex'),{waitMs,timeoutMs:300})
    t.after(()=>bridge.close())
    const request=(body={},secret=token,origin={})=>new Request('https://example.invalid/delivery',
        {method:'POST',headers:{authorization:'Delivery '+secret,'content-type':'application/json',...origin},body:JSON.stringify(body)})
    return {bridge,request,call:body=>bridge.handle(request(body),true)}
}
test('only enrolled relay over secure non-browser channel; no overwrite or replay',async t=>{
    const {bridge,request,call}=fixture(t)
    assert.equal((await bridge.handle(request(),false)).status,403)
    assert.equal((await bridge.handle(request({},'e'.repeat(64)),true)).status,403)
    assert.equal((await bridge.handle(request({},undefined,{cookie:'x'}),true)).status,403)
    assert.equal(bridge.active(),false)
    const wait=call()
    const done=bridge.submit({probe:true,assertion:'mock'})
    const job=await (await wait).json()
    assert.equal(bridge.active(),true)
    assert.equal(job.probe,true)
    assert.equal((await call({id:job.id,outcome:'bad-result'})).status,409)
    const receipt={id:job.id,outcome:'ok'}
    assert.equal((await call(receipt)).status,204)
    assert.equal(await done,'ok')
    assert.equal((await call(receipt)).status,409)
    assert.equal((await call()).status,204)
    assert.equal(bridge.status().waiting,0)
    assert.equal(await bridge.submit({probe:true}),'timeout')
})
test('FCM uses a fixed destination, event, normal priority and package, no data fields or redirects',async()=>{
    for(const probe of [true,false]){
        const token='token_for_isolated_tests_123'
        const calls=[]
        const result=await forward({probe,token,assertion:'fixture',url:'https://example.invalid',data:{amount:100}},async(url,o)=>{
            calls.push({url,o})
            return Response.json(calls.length===1?{access_token:'fake'}:{name:'mock'})
        })
        assert.equal(result,'ok')
        assert.deepEqual(calls.map(c=>c.url),['https://oauth2.googleapis.com/token','https://fcm.googleapis.com/v1/projects/myos-promotion/messages:send'])
        assert.ok(calls.every(c=>c.o.redirect==='error'))
        const {message,validate_only}=JSON.parse(calls[1].o.body)
        assert.equal(!!validate_only,probe)
        assert.deepEqual(message.data,{event:'promotion.updated'})
        assert.equal(message.token,probe?undefined:token)
        assert.equal(message.android.priority,'NORMAL')
        assert.equal(message.android.restricted_package_name,'studio.myos.promotion.preview')
    }
})
test('errors are limited to stage/status and invalid tokens stop retries',async()=>{
    const job={probe:false,token:'test_token_mock_1234567890',assertion:'fixture'}
    assert.equal(await forward(job,async()=>{throw Error('private')}),'oauth-network')
    assert.equal(await forward(job,async()=>new Response(null,{status:403})),'oauth-403')
    assert.equal(await forward(job,async url=>url.includes('oauth2.')?Response.json({access_token:'test'}):
        Response.json({error:{details:[{errorCode:'UNREGISTERED'}]}},{status:404})),'gone')
})
test('never dispatch a queued registration after revocation',async t=>{
    const {bridge,call}=fixture(t)
    let enabled=true
    const result=bridge.submit({token:'obsolete'},()=>enabled)
    enabled=false
    const wait=call()
    assert.equal(await result,'cancelled')
    assert.equal((await wait).status,204)
})

import {managedIdentity} from '../fcm-identity.mjs'
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
test('configured sender hands off only a short FCM grant and one target, never the private key',async t=>{
    const temp=mkdtempSync(join(tmpdir(),'fcm-transport-'))
    t.after(()=>rmSync(temp,{recursive:true,force:true}))
    const {bridge,call}=fixture(t,5000)
    const body=JSON.stringify({android:{apiKey:'AIza'+'b'.repeat(35),senderId:'123',appId:'1:123:android:test'}})
    const id=managedIdentity(temp,createHash('sha256').update(body).digest('hex'),async()=>{throw Error('direct unavailable')},bridge)
    const next=call()
    await new Promise(resolve=>setImmediate(resolve))
    assert.equal(bridge.active(),true)
    const result=id.configure(new Request('https://example.invalid/configure',{method:'POST',headers:{'content-type':'application/json'},body}),true)
    const probe=await (await next).json()
    assert.deepEqual(Object.keys(probe).sort(),['assertion','id','probe'])
    const claims=JSON.parse(Buffer.from(probe.assertion.split('.')[1],'base64url'))
    assert.equal(claims.exp-claims.iat,120)
    assert.equal(claims.scope,'https://www.googleapis.com/auth/firebase.messaging')
    assert.equal(claims.aud,'https://oauth2.googleapis.com/token')
    await call({id:probe.id,outcome:'ok'})
    assert.equal((await (await result).json()).validation,'ok')
    const receipt=id.sender.send('fake_registration_1234567')
    const message=await (await call()).json()
    assert.deepEqual(Object.keys(message).sort(),['assertion','id','token'])
    assert.equal(message.token,'fake_registration_1234567')
    await call({id:message.id,outcome:'gone'})
    assert.equal(await receipt,'gone')
    assert.equal(id.sender.ready,false)
})
