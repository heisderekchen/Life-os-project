import {test} from 'node:test'
import assert from 'node:assert/strict'
import {businessDay,promotionModule} from '../gateway.mjs'
import {widgetWatch} from '../src/widget-watch.mjs'

test('only a committed reading wakes all devices, and the next read is independently authorized',async t=>{
    const token=crypto.randomUUID()
    const g=promotionModule(':memory:','/workbench',{MYOS_PROMOTION_SYNC_TOKEN:token})
    t.after(()=>g.close())
    const owner={username:'test'}
    const url='https://fixture.invalid/workbench/api/promotion'
    const get=(query,who=owner,options={})=>g.handle(new Request(url+query,options),who,true,false)
    const submit=(body,path='')=>g.handle(new Request(url+'/sync'+path,{method:'POST',
        headers:{'content-type':'application/json',authorization:'Bearer '+token},body:JSON.stringify(body)}),null,true,false)
    assert.equal((await get('?watchAfter=0',null)).status,403)
    assert.equal((await get('?watchAfter=0',owner,{headers:{authorization:'Bearer '+token}})).status,403)
    assert.equal((await get('?watchAfter=-1')).status,400)
    const day=businessDay(), capturedAt=Date.now()
    const data={day,capturedAt,hourly:{asOf:day,daily:[],samples:[],profiles:[]},
        flows:['fast','standard'].map(id=>({id,state:'待执行',step:0,passed:[],last:'暂无',
            evidence:['excluded'],issue:'',action:'',source:'平台',metrics:{clicks:0,spent:45}}))}
    data.flows[0].metrics.favorites=0
    const listeners=[get('?watchAfter=0'),get('?watchAfter=0')]
    assert.equal((await submit(data)).status,200)
    for(const res of await Promise.all(listeners)){
        assert.equal(res.status,204);assert.equal(res.headers.get('x-myos-change'),'1');assert.equal(await res.text(),'')
    }
    assert.equal((await get('?watchAfter=0')).headers.get('x-myos-change'),'1')
    assert.equal((await get('?widget=1',null)).status,403)
    const compact=await (await get('?widget=1')).json()
    assert.equal(compact.widgetVersion,1)
    assert.equal(compact.flows[0].metrics.spent,45)
    assert.equal(compact.flows[0].metrics.favorites,0)
    assert.ok(!('favorites' in compact.flows[1].metrics))
    assert.equal(compact.capturedAt,capturedAt)
    assert.ok(!('hourly' in compact.plan)&&!('evidence' in compact.flows[0]))
    assert.ok((await (await get('')).json()).plan.hourly)
    const controller=new AbortController()
    const pending=get('?watchAfter='+capturedAt,owner,{signal:controller.signal})
    assert.equal((await submit(data)).status,409)
    assert.equal((await submit({})).status,400)
    await submit({},'?task=claim')
    controller.abort()
    assert.equal((await pending).headers.get('x-myos-change'),'0')
})
test('bounded listeners release on timeout, abort and shutdown',async()=>{
    const db={prepare:()=>({first:()=>null})}
    const w=widgetWatch(15,1)
    const p=w.wait(db,'0')
    assert.equal((await w.wait(db,'0')).status,429)
    assert.equal((await p).headers.get('x-myos-change'),'0')
    const c=new AbortController()
    const q=w.wait(db,'0',c.signal)
    c.abort()
    assert.equal((await q).status,204)
    const r=w.wait(db,'0')
    w.signal(false)
    assert.equal((await r).headers.get('x-myos-change'),'0')
})
