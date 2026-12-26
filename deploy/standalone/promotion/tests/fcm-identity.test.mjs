import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash,X509Certificate} from 'node:crypto'
import {mkdtempSync,readdirSync,rmSync,statSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {managedIdentity} from '../fcm-identity.mjs'

test('sender bootstrap is pinned, exclusive, persistent and validates without delivery',async t=>{
    const temp=mkdtempSync(join(tmpdir(),'sender-'))
    t.after(()=>rmSync(temp,{recursive:true,force:true}))
    const body=JSON.stringify({nonce:'fixture',android:{apiKey:'AIza'+'a'.repeat(35),senderId:'123',appId:'1:123:android:test'}})
    const pin=createHash('sha256').update(body).digest('hex')
    const probes=[]
    const start=()=>managedIdentity(temp,pin,async (url,opt)=>{
        if(url==='https://oauth2.googleapis.com/token')return Response.json({access_token:'test',expires_in:3600})
        probes.push(JSON.parse(opt.body))
        return Response.json({name:'fixture'})
    })
    const req=(data=body,headers={})=>new Request('https://test.example/configure',{method:'POST',body:data,headers:{'content-type':'application/json',...headers}})
    const one=start()
    assert.equal(one.sender,null)
    for(const [r,secure] of [[req(),false],[req(body+' '),true],[req(body,{cookie:'x'}),true],[req(body,{origin:'https://test.example'}),true]]){
        assert.equal((await one.configure(r,secure)).status,403)
    }
    assert.deepEqual(readdirSync(temp),[])
    const result=await (await one.configure(req(),true)).json()
    assert.equal(result.validation,'ok')
    assert.deepEqual(Object.keys(result).sort(),['certificate','validation'])
    const cert=new X509Certificate(result.certificate)
    assert.ok(cert.verify(cert.publicKey))
    const dir=join(temp,'.widget-fcm')
    assert.equal(statSync(dir).mode&0o777,0o700)
    assert.equal(statSync(join(dir,'identity.json')).mode&0o777,0o600)
    assert.deepEqual(readdirSync(dir),['identity.json'])
    const two=start()
    assert.equal(two.sender.android.appId,'1:123:android:test')
    assert.deepEqual(await (await two.configure(req(),true)).json(),result)
    assert.equal(probes.length,2)
    for(const p of probes){
        assert.equal(p.validate_only,true)
        assert.equal(p.message.token,undefined)
        assert.equal(p.message.topic,'myos_configuration_probe')
    }
})
