import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { promotionModule } from '../gateway.mjs'

const key=()=>randomBytes(32).toString('hex')
const digest=k=>createHash('sha256').update(k).digest('hex')
const binding=k=>({action:'bind',fingerprint:'sha256:'+digest(k)})
function fixture(t,settings={}){
    const dir=mkdtempSync(join(tmpdir(),'binding-'))
    const file=join(dir,'promotion.db')
    let gateway=promotionModule(file,'/workbench',settings)
    t.after(()=>{gateway.close();rmSync(dir,{recursive:true,force:true})})
    function request(path,body,token){
        const req=new Request('https://fixture.invalid/workbench/api/promotion/'+path,{
            method:body?'POST':'GET',body:JSON.stringify(body),
            headers:{'content-type':'application/json',...token?{authorization:'Bearer '+token}:{}}
        })
        return gateway.handle(req,token?null:{username:'fixture'},true,true,true)
    }
    return {file,manage:body=>request('collector',body),sync:(token,task='claim')=>request('sync?task='+task,{},token),
        restart:()=>{gateway.close();gateway=promotionModule(file,'/workbench',settings)}}
}

test('binding persists a single verifier, rejects replay and never grants control',async t=>{
    const secret=key(),control=key()
    const {file,manage,sync,restart}=fixture(t,{MYOS_PROMOTION_CONTROL_TOKEN:control})
    assert.equal((await sync(secret)).status,403)
    assert.equal((await manage(binding(control))).status,400)
    assert.equal((await manage({action:'bind',fingerprint:secret})).status,400)
    const result=await (await manage(binding(secret))).json()
    assert.equal(result.mode,'bound')
    assert.equal(result.suffix,digest(secret).slice(-10))
    assert.ok(!readFileSync(file).includes(Buffer.from(secret)))
    assert.equal((await manage(binding(key()))).status,409)
    restart()
    assert.equal((await sync(secret)).status,200)
    assert.equal((await sync(digest(secret))).status,403)
    for (const task of ['control-poll','control-result','control-check','control-pulse'])
        assert.equal((await sync(secret,task)).status,403)
    const revoke={action:'revoke',revision:result.revision}
    assert.equal((await manage(revoke)).status,200)
    assert.equal((await sync(secret)).status,403)
    const other=key()
    assert.equal((await manage(binding(other))).status,200)
    assert.equal((await manage(revoke)).status,409)
    assert.equal((await sync(other)).status,200)
})

test('an existing environment key stays authoritative',async t=>{
    const secret=key(),other=key()
    const {manage,sync}=fixture(t,{MYOS_PROMOTION_SYNC_TOKEN:secret})
    assert.deepEqual(await (await manage()).json(),{mode:'managed'})
    assert.equal((await manage(binding(other))).status,409)
    assert.equal((await sync(other)).status,403)
    assert.equal((await sync(secret)).status,200)
})
