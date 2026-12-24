import './helpers/device-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {createApp,shopDate} from './helpers/harness.mjs';
import {applyPlan} from '../scripts/promotion-control.mjs';

const base='/api/daily-operations';
const post=base+'?control=1', poll=base+'/sync?task=control-poll', result=base+'/sync?task=control-result';
const secret=crypto.randomUUID(), sync=crypto.randomUUID();
const agent={as:'anonymous',bearer:secret};
async function setup({spent=500,budget=1000}={}) {
    const app=await createApp({env:{DAILY_OPERATIONS_SYNC_TOKEN:sync,PROMOTION_CONTROL_TOKEN:secret}});
    const day=shopDate(), capturedAt=Date.now();
    const last=new Date(capturedAt+28800000).toISOString().slice(11,19);
    const flows=['fast','standard'].map(id=>({id,last,state:'进行中',step:0,passed:[],evidence:[],
        issue:'',action:'',source:'',metrics:{status:id==='fast'?'推广中':'已暂停',budget:2000,spent}}));
    const snapshot={day,flows,capturedAt,hourly:{asOf:day,daily:[],samples:[],profiles:[]}};
    assert.equal((await app.post(base+'/sync',snapshot,{as:'anonymous',bearer:sync})).status,200);
    const rows={fast:{fen:1000,windows:[]},standard:{fen:budget,windows:[],bids:{meituan:250,dianping:250}}};
    const saved=await app.post(base,{day,version:'new',rows});
    assert.equal(saved.status,200);
    const start={day,version:saved.body.version,capturedAt,channel:'standard',target:'推广中'};
    return {app,start,pause:{...start,channel:'fast',target:'已暂停'}};
}
test('control schema matches bootstrap and forward migration',()=>{
    const read=f=>readFileSync(new URL('../'+f,import.meta.url),'utf8');
    for (const file of ['schema.sql','d1-migrations/0126_promotion_control.sql']){
        const db=new DatabaseSync(':memory:');
        const gate=read('d1-migrations/0127_promotion_control_readiness.sql');
        assert.throws(()=>db.exec(gate));
        db.exec(read(file)); db.exec(gate); db.close();
    }
});
test('read-only collector cannot control; only a connected agent can take one confirmed command',async()=>{
    const {app,start,pause}=await setup();
    assert.equal((await app.post(poll,{}, {as:'anonymous',bearer:sync})).status,403);
    assert.equal((await app.post(post,start)).status,409);
    assert.equal((await app.post(poll,{},agent)).body.job,null);
    assert.equal((await app.post(post,start,{as:'user'})).status,403);
    assert.equal((await app.post(post,{...start,target:'已暂停'})).status,409);
    assert.equal((await app.post(post,{...start,version:'stale'})).status,409);
    assert.equal((await app.post(post,{...start,capturedAt:start.capturedAt-1})).status,409);
    assert.equal((await app.post(post,start)).status,200);
    assert.equal((await app.post(post,start)).status,409);
    assert.equal((await app.post(post,pause)).status,409);
    const {job}= (await app.post(poll,{},agent)).body;
    assert.equal(job.channel,'standard');
    assert.equal(job.budget,1000);
    assert.equal(job.platformBudget,2000);
    assert.equal((await app.post(poll,{},agent)).body.job,null);
    const receipt={id:job.id,channel:job.channel,state:'verified',status:'推广中'};
    assert.equal((await app.post(result,receipt,{as:'anonymous',bearer:sync})).status,403);
    assert.equal((await app.post(result,{...receipt,status:'已暂停'},agent)).status,409);
    assert.equal((await app.post(result,{...receipt,channel:'fast'},agent)).status,409);
    assert.equal((await app.post(result,receipt,agent)).status,200);
    assert.equal((await app.post(result,receipt,agent)).status,409);
    assert.equal((await app.post(post,start)).status,409);
    const board=(await app.get(base)).body;
    assert.equal(board.control.job.state,'verified');
    assert.equal(board.verification.state,'queued');
    assert.equal(board.flows[1].metrics.status,'已暂停');
});
test('insufficient budget blocks starts, not pauses; abandoned writes are never reissued',async()=>{
    const {app,start,pause}=await setup({spent:1000});
    await app.post(poll,{},agent);
    assert.equal((await app.post(post,start)).status,409);
    assert.equal((await app.post(post,pause)).status,200);
    const {job}= (await app.post(poll,{},agent)).body;
    app.exec('UPDATE promotion_commands SET requested_ms=requested_ms-91000');
    assert.equal((await app.get(base)).body.control.job.state,'unknown');
    assert.equal((await app.post(poll,{},agent)).body.job,null);
    assert.equal((await app.post(result,{id:job.id,channel:'fast',state:'verified',status:'已暂停'},agent)).status,409);
});
test('unclaimed commands expire and configuration changes invalidate queued starts',async()=>{
    for (const expire of [true,false]) {
        const {app,start}=await setup();
        await app.post(poll,{},agent);
        assert.equal((await app.post(post,start)).status,200);
        app.exec(expire?'UPDATE promotion_commands SET requested_ms=requested_ms-91000':"UPDATE daily_operations_drafts SET revision='changed'");
        assert.equal((await app.post(poll,{},agent)).body.job,null);
        assert.equal((await app.get(base)).body.control.job.state,expire?'expired':'failed');
    }
});
test('agent confirms only by reopening the plan, never repeats a click after a lost reply',async()=>{
    const job={day:shopDate(),channel:'fast',target:'已暂停',expiresAt:Date.now()+60000};
    let clicks=0,opens=0,selector,clickCount;
    const events=[];
    const page={
        mouse:{move(){events.push('hover')}},
        goto(){opens++},
        waitForFunction(_,args){if (args?.target) throw Error('timeout')},
        click(css,opts){
            selector=css;
            clickCount=opts.clickCount;
            clicks++;
            events.push('click');
        },
        evaluate(fn,scope){
            if (typeof scope==='string') return {x:1,y:1};
            if (scope.apply) return {armed:true};
            if (scope.marker) return 'click_dispatched';
            return {status:'推广中'};
        }
    };
    const result=await applyPlan(page,job,step=>events.push(step));
    assert.equal(result.state,'unknown');
    assert.deepEqual(events,['loaded','hover','actions_visible','click_requested','click','click_returned',
        'click_dispatched','interaction_unconfirmed','target_not_observed']);
    assert.ok(selector.startsWith('css=tr[data-row-key="91000001"] + tr.promo-list-expand-row .launch-expanded-row button.edit-btn[data-core-control='));
    assert.equal(clickCount,1);
    assert.equal(clicks,1);
    assert.equal(opens,2);
    assert.equal((await applyPlan(page,{...job,expiresAt:0})).state,'failed');
    assert.equal(clicks,1);
});

test('only an explicitly associated merchant action may be armed, never a status tag',async()=>{
    const {runInNewContext}=await import('node:vm');
    const {merchantRow,inspectPlans}=await import('../scripts/promotion-control.mjs');
    let clicks=0,disabled=false,duplicate=false,wrongRow=false,missing=false;
    let status='已暂停',label='恢复',reportDate=shopDate();
    const handlers={};
    const window={addEventListener(type,fn){handlers[type]=fn}};
    const fire=()=>{
        let prevented=false;
        handlers.click({target:button,type:'click',isTrusted:true,preventDefault(){prevented=true},stopImmediatePropagation(){}});
        if (!prevented) clicks++;
    };
    const button={
        setAttribute(_,value){this.marker=value},getAttribute(){return this.marker},
        removeAttribute(){delete this.marker},contains(node){return node===this},
        get innerText(){return label},
        getClientRects:()=>[{}],closest:()=>disabled
    };
    const day=shopDate();
    const page={mouse:{move(){}},goto(){},waitForFunction(){},evaluate(fn,scope){
        if(typeof scope==='string') return {x:1,y:1};
        const cells=[{get innerText(){return status},querySelectorAll:()=>[]},
            {innerText:'高新园店'},{innerText:scope.name}];
        cells[4]={innerText:'日预算 200 元'};
        cells[9]={innerText:'27.03'};
        const expanded={matches:s=>!wrongRow && s==='tr.promo-list-expand-row',
            querySelectorAll:s=>s==='.launch-expanded-row button.edit-btn' ? (duplicate?[button,button]:[button]) : []};
        const document={body:{innerText:reportDate},querySelector:()=>({checked:true}),
            querySelectorAll:()=>[{cells,nextElementSibling:missing?null:expanded}]};
        const getComputedStyle=()=>({cursor:'pointer',visibility:'visible',pointerEvents:'auto',opacity:'1'});
        return runInNewContext('('+fn.toString()+')(scope)',{document,location:{href:scope.url},getComputedStyle,scope,window,setTimeout(){}});
    }};
    assert.deepEqual(await inspectPlans(page),['已暂停','已暂停']);
    assert.equal(clicks,0);
    const job={day,target:'推广中',platformBudget:20000,budget:3000,expiresAt:Date.now()+30000};
    const act=()=>page.evaluate(merchantRow,{id:'91000001',name:'极速推广20260512557',job,apply:true,marker:crypto.randomUUID(),url:'test'});
    reportDate=new Date(Date.parse(day)-86400000).toISOString().slice(0,10);
    await assert.rejects(inspectPlans(page),/unavailable/);
    assert.equal(act(),null);
    reportDate=day;
    disabled=true;
    await assert.rejects(inspectPlans(page),/unavailable/);
    assert.equal(act(),null);
    disabled=false; duplicate=true;
    assert.equal(act(),null);
    duplicate=false; wrongRow=true;
    assert.equal(act(),null);
    wrongRow=false; missing=true;
    assert.equal(act(),null);
    missing=false; label='编辑';
    assert.equal(act(),null);
    label='恢复';job.budget=2703;
    assert.equal(act(),null);
    assert.equal(clicks,0);
    job.budget=3000;
    assert.equal(act().armed,true);
    const blocked=Symbol.for('happyspa.dispatch.'+button.marker);
    assert.equal(window[blocked],'event_missing');
    job.budget=2703;
    fire();
    assert.equal(window[blocked],'event_blocked');
    assert.equal(clicks,0);
    job.budget=3000;
    assert.equal(act().armed,true);
    wrongRow=true;
    fire();
    assert.equal(clicks,0);
    wrongRow=false;
    assert.equal(act().armed,true);
    const sent=Symbol.for('happyspa.dispatch.'+button.marker);
    fire();
    fire();
    assert.equal(window[sent],'click_dispatched');
    status='推广中';
    assert.equal(act().status,'推广中');
    assert.equal(clicks,1);
    job.target='已暂停';label='暂停';
    assert.equal(act().armed,true);
    fire();
    assert.equal(clicks,2);
});

test('the miniDesktop runner rejects commands left over from before startup',async t=>{
    const {pollControl}=await import('../scripts/promotion-control.mjs');
    const startedAt=Date.now();
    let opens=0;
    const job={id:'old',day:shopDate(),channel:'standard',target:'推广中',expiresAt:startedAt+89999};
    const replies=[];
    t.mock.method(globalThis,'fetch',async(url,options)=>{
        if(url.endsWith('control-poll')) return Response.json({job});
        replies.push(JSON.parse(options.body));
        return Response.json({state:'failed'});
    });
    await pollControl({goto(){opens++}},{origin:'http://127.0.0.1:9999',token:secret,startedAt});
    assert.equal(opens,0);
    assert.deepEqual(replies,[{id:'old',channel:'standard',state:'failed'}]);
});

test('timeout still reads back once, but a merchant prompt is never confirmed',async()=>{
    const job={day:shopDate(),channel:'fast',target:'推广中',expiresAt:Date.now()+60000};
    for (const prompt of [false,true]) {
        let clicks=0,opens=0;
        const trace=[];
        const page={mouse:{move(){}},goto(){opens++},waitForFunction(fn,args){if(args?.target) throw Error('timeout')},
            click(){clicks++},evaluate(fn,scope){
                if(typeof scope==='string') return {x:1,y:1};
                if(scope.apply) return {armed:true};
                if(scope.target) return prompt?'prompt':null;
                return {status:job.target};
            }};
        const result=await applyPlan(page,job,step=>trace.push(step));
        assert.equal(result.state,prompt?'unknown':'verified');
        assert.equal(clicks,1);
        assert.equal(opens,prompt?1:2);
        assert.equal(trace.includes('prompt'),prompt);
    }
});

test('durable pause guard survives restarts, separates plans, and fails closed on invalid state',async t=>{
    const {createPauseGuard,pollControl}=await import('../scripts/promotion-control.mjs');
    const {mkdtemp,writeFile,rm}=await import('node:fs/promises');
    const {tmpdir}=await import('node:os');
    const {pathToFileURL}=await import('node:url');
    const dir=await mkdtemp(tmpdir()+'/promotion-guard-');
    t.after(()=>rm(dir,{recursive:true,force:true}));
    const file=pathToFileURL(dir+'/guard.json');
    await writeFile(file,JSON.stringify({version:1,locks:{'gaoxinyuan:91000001':false,'gaoxinyuan:91000002':false}}));
    const job={id:'one',day:shopDate(),channel:'fast',target:'已暂停',scheduled:true,expiresAt:Date.now()+90000};
    const trace=[];
    let clicks=0,status='推广中';
    const page={mouse:{move(){}},goto(){},waitForFunction(){},
        async click(){
            const another=await createPauseGuard(file);
            assert.equal(await another.locked(job.channel),true);
            clicks++;
        },
        evaluate(fn,scope){
            if(typeof scope==='string')return {x:1,y:1};
            if(scope.apply)return {armed:true};
            if(scope.target)return null;
            if(scope.marker)return 'click_dispatched';
            return {status};
        }};
    t.mock.method(globalThis,'fetch',async(url,options)=>{
        if(url.endsWith('control-poll'))return Response.json({job});
        assert.ok(url.endsWith('control-result'));
        return Response.json(JSON.parse(options.body));
    });
    const run=async(reader={...page})=>pollControl(page,{origin:'http://127.0.0.1:9999',token:secret,
        getReadPage:async()=>reader,pauseGuard:await createPauseGuard(file),onDiagnostic:e=>trace.push(e.step)});
    assert.equal((await run()).state,'unknown');
    job.id='another';
    assert.equal((await run()).state,'unknown');
    assert.equal(clicks,1);
    assert.ok(trace.includes('guard_still_active'));
    job.channel='standard';
    await run();assert.equal(clicks,2);
    job.channel='fast';job.target='推广中';
    assert.equal((await run()).state,'unknown');
    assert.equal(clicks,2);
    job.target='已暂停';status='已暂停';
    assert.equal((await run(page)).state,'unknown');
    assert.equal((await run({...page,evaluate:()=>({status:'推广中'})})).state,'unknown');
    assert.equal((await run()).state,'verified');
    const check=await createPauseGuard(file);
    assert.equal(await check.locked('fast'),false);
    assert.equal(await check.locked('standard'),true);
    await writeFile(file,'{}');
    assert.equal((await run()).state,'unknown');
    assert.equal(clicks,2);
    assert.ok(trace.includes('guard_storage_error'));
});

test('idle inspection revalidates both DOM controls and limits navigation to 20s per healthy page',async t=>{
    const {inspectPlans}=await import('../scripts/promotion-control.mjs');
    let now=0,loads=0,reads=0,healthy=true;
    t.mock.method(performance,'now',()=>now);
    const page={goto(){loads++},mouse:{move(){}},waitForFunction(){},evaluate(fn,scope){
        if(typeof scope==='string')return {x:1,y:1};
        assert.equal(scope.inspect,true);
        reads++;
        return healthy?{status:'推广中'}:null;
    }};
    for(now=0;now<=20000;now+=5000)await inspectPlans(page);
    assert.equal(loads,2);
    assert.equal(reads,10);
    healthy=false;
    await assert.rejects(inspectPlans(page));
    healthy=true;
    await inspectPlans(page);
    assert.equal(loads,3);
    await inspectPlans({...page});
    assert.equal(loads,4);
});

test('reliable duplicate acknowledgement is idempotent and a conflict stays rejected',async()=>{
    const {app,pause}=await setup();
    await app.post(poll,{},agent);await app.post(post,pause);
    const {job}= (await app.post(poll,{},agent)).body;
    const receipt={id:job.id,channel:job.channel,state:'verified',status:job.target};
    const v2={...agent,headers:{'X-Promotion-Receipt':'2'}};
    assert.equal((await app.post(result,receipt,v2)).body.duplicate,false);
    const repeat=await app.post(result,receipt,v2);
    assert.equal(repeat.status,200);assert.equal(repeat.body.duplicate,true);
    assert.equal((await app.post(result,{...receipt,state:'unknown'},v2)).status,409);
    assert.equal((await app.get(base)).body.control.job.state,'verified');
});

test('receipt spool survives restart, replays the receipt only and releases only with two fresh paused reads',async t=>{
    const {createReceiptQueue,pollControl,inspectPlans}=await import('../scripts/promotion-control.mjs');
    const {mkdtemp,rm}=await import('node:fs/promises');
    const {tmpdir}=await import('node:os');
    const {pathToFileURL}=await import('node:url');
    const dir=await mkdtemp(tmpdir()+'/promotion-ack-');
    t.after(()=>rm(dir,{recursive:true,force:true}));
    const file=pathToFileURL(dir+'/pending.json');
    const options={origin:'http://127.0.0.1:9999',token:secret,receiptQueue:await createReceiptQueue(file)};
    let status='推广中',clicks=0,sends=0,polls=0,reads=0;
    const locks={fast:false,standard:false};
    options.pauseGuard={locked:k=>locks[k],set:(k,v)=>{locks[k]=v}};
    const page={mouse:{move(){}},goto(){},waitForFunction(){},click(){clicks++},
        evaluate(fn,s){
            if(typeof s==='string')return {x:1,y:1};
            if(s.inspect)return {status};
            if(s.probe)return {candidate:true};
            if(s.apply)return {armed:true};
            if(s.marker)return 'click_dispatched';
            return null;
        }};
    options.getReadPage=async()=>({goto(){reads++},waitForFunction(){},evaluate:()=>({status})});
    const job={id:'A',day:shopDate(),channel:'fast',target:'已暂停',scheduled:true,expiresAt:Date.now()+90000};
    t.mock.method(globalThis,'fetch',async(url,opts)=>{
        const data=JSON.parse(opts.body);
        if(url.endsWith('control-poll')){
            polls++;
            if(polls===2)assert.equal(data.device.fast,false);
            return Response.json({job:polls===1?job:null});
        }
        assert.ok(url.endsWith('control-result'));assert.equal(data.reason,'readback');
        assert.equal(data.id,job.id);assert.equal(data.state,'unknown');
        if(!sends++)throw Error('offline');
        return Response.json({state:'unknown',duplicate:true});
    });
    await inspectPlans(page);
    await assert.rejects(pollControl(page,options),/offline/);
    assert.equal(locks.fast,true);
    options.receiptQueue=await createReceiptQueue(file);
    assert.equal((await options.receiptQueue.read()).length,1);
    status='已暂停';await inspectPlans(page);await pollControl(page,options);
    assert.deepEqual(await options.receiptQueue.read(),[]);
    assert.equal(locks.fast,false);assert.equal(clicks,1);assert.equal(reads,2);assert.equal(sends,2);
});

test('a failed latch read keeps that guard while still polling for the other channel',async t=>{
    const {pollControl,inspectPlans}=await import('../scripts/promotion-control.mjs');
    const page={mouse:{move(){}},goto(){},waitForFunction(){},
        evaluate:(_,s)=>typeof s==='string'?{x:1,y:1}:{status:'已暂停'}};
    const options={origin:'http://127.0.0.1:9999',token:secret,receiptQueue:{read:async()=>[]},
        pauseGuard:{locked:k=>k==='fast',set:()=>assert.fail('unexpected unlock')},
        getReadPage:async()=>{throw Error('reader down')}};
    let polls=0;
    t.mock.method(globalThis,'fetch',async(url,opts)=>{
        assert.ok(url.endsWith('control-poll'));
        assert.deepEqual(JSON.parse(opts.body).device,{fast:true,standard:false,page:'ready',pending:0});
        polls++;
        return Response.json({job:null});
    });
    await inspectPlans(page);
    await pollControl(page,options);
    assert.equal(polls,1);
});

test('a conflicting ack is retained without starving the next receipt',async t=>{
    const {pollControl,inspectPlans}=await import('../scripts/promotion-control.mjs');
    const page={mouse:{move(){}},goto(){},waitForFunction(){},
        evaluate:(_,s)=>typeof s==='string'?{x:1,y:1}:{status:'已暂停'}};
    let backlog=['first','second'].map(id=>({id,state:'unknown',channel:'fast'}));
    const options={origin:'http://127.0.0.1:9999',token:secret,
        receiptQueue:{read:async()=>backlog,ack:id=>{backlog=backlog.filter(r=>r.id!==id)}},
        pauseGuard:{locked:()=>false}};
    t.mock.method(globalThis,'fetch',async(url,opts)=>{
        if(url.endsWith('control-poll'))return Response.json({job:null});
        return Response.json({state:JSON.parse(opts.body).id==='first'?'verified':'unknown'});
    });
    await inspectPlans(page);
    await pollControl(page,options);await pollControl(page,options);
    assert.deepEqual(backlog.map(x=>x.id),['first']);
});
