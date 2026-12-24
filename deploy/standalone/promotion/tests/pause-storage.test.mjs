import './helpers/device-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createPauseGuard,executePause} from '../scripts/promotion-control.mjs';

async function fixture(t,stage,failures=2,code='EPERM'){
    const dir=await fs.mkdtemp(join(tmpdir(),'pause-io-'));
    t.after(()=>fs.rm(dir,{recursive:true,force:true}));
    const file=pathToFileURL(join(dir,'guard.json'));
    const initial={version:1,locks:{'gaoxinyuan:91000001':false,'gaoxinyuan:91000002':true}};
    const stale=new URL(file.href+'.tmp');
    await fs.writeFile(file,JSON.stringify(initial));
    await fs.writeFile(stale,'prior incident');
    const events=[],waits=[];
    let replaced=false;
    const fault=op=>{
        if(op===stage && failures-->0)throw Object.assign(Error('private detail'),{code});
    };
    const io={...fs,
        async readFile(...args){fault(replaced?'verify':'read');return fs.readFile(...args)},
        async open(...args){
            fault('open');
            const handle=await fs.open(...args);
            return {
                async writeFile(...data){fault('write');await handle.writeFile(...data)},
                async sync(){fault('sync');await handle.sync()},
                async close(){await handle.close();fault('close')}
            };
        },
        async rename(...args){fault('rename');await fs.rename(...args);replaced=true}
    };
    const guard=await createPauseGuard(file,{fs:io,delay:async ms=>waits.push(ms)});
    return {guard,events,waits,file,trace:s=>events.push(s),async verify(locked){
        const current=await createPauseGuard(file);
        assert.equal(await current.locked('fast'),locked);
        assert.equal(await current.locked('standard'),true);
        assert.equal(await fs.readFile(stale,'utf8'),'prior incident');
        assert.deepEqual((await fs.readdir(dir)).sort(),['guard.json','guard.json.tmp']);
        assert.ok(!events.join().includes('private detail'));
    }};
}
for(const stage of ['read','open','write','sync','close','rename','verify']){
    test('transient '+stage+' failures recover on the third attempt before clicking',async t=>{
        const f=await fixture(t,stage);
        await f.guard.set('fast',true,f.trace);
        await f.verify(true);
        assert.deepEqual(f.waits,[150,600]);
        assert.equal(f.events.filter(x=>x==='guard_fs_'+stage).length,2);
    });
}
for(const [code,count] of [['EBUSY',3],['EACCES',3],['ENOSPC',1]]){
    test('persistent '+code+' blocks all clicks and preserves the original guard',async t=>{
        const f=await fixture(t,'rename',10,code);
        let clicks=0;
        const page={goto(){},waitForFunction(){},mouse:{move(){}},click(){clicks++},
            evaluate(fn,a){if(typeof a==='string')return {x:1,y:1};return a.probe?{candidate:true}:{armed:true}}};
        const job={channel:'fast',day:new Date(Date.now()+28800000).toISOString().slice(0,10),
            pauseAttempt:1,expiresAt:Date.now()+90000,scheduled:true,target:'已暂停'};
        const result=await executePause(page,job,f.trace,f.guard,async()=>({}),async()=>assert.fail());
        assert.equal(result.state,'failed');
        assert.equal(clicks,0);
        assert.ok(f.events.includes('guard_storage_error'));
        assert.equal(f.waits.length,count-1);
        await f.verify(false);
    });
}
test('serialized changes to different plans preserve both values',async t=>{
    const f=await fixture(t,'rename',1);
    const second=await createPauseGuard(f.file);
    await Promise.all([f.guard.set('fast',true,f.trace),second.set('standard',false)]);
    assert.equal(await second.locked('fast'),true);
    assert.equal(await f.guard.locked('standard'),false);
});
for(const [stage,count] of [['rename',2],['verify',2],['verify',3]]){
    test(stage+' fails '+count+' times, dispatch requires a verified durable guard',async t=>{
        const f=await fixture(t,stage,count);
        let clicks=0,reads=0;
        const page={goto(){},waitForFunction(){},mouse:{move(){}},
            async click(){await f.verify(true);clicks++},
            evaluate(fn,a){
                if(typeof a==='string')return {x:1,y:1};
                if(a.probe)return {candidate:true};
                if(a.apply)return {armed:true};
                return a.target?'target':'click_dispatched';
            }};
        const reader={goto(){reads++},waitForFunction(){},evaluate(){return {status:'已暂停'}}};
        const job={channel:'fast',day:new Date(Date.now()+28800000).toISOString().slice(0,10),
            pauseAttempt:1,expiresAt:Date.now()+90000,scheduled:true,target:'已暂停'};
        const result=await executePause(page,job,f.trace,f.guard,async()=>reader,async()=>assert.fail());
        assert.equal(result.state,count===3?'failed':'verified');
        assert.equal(clicks,count===3?0:1);
        assert.equal(reads,clicks);
        await f.verify(true);
    });
}
