import './helpers/device-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {createApp,shopDate} from './helpers/harness.mjs';

test('schedule bootstrap and forward migration pass the same gate',()=>{
    const read=f=>readFileSync(new URL('../'+f,import.meta.url),'utf8');
    for(const file of ['schema.sql','d1-migrations/0128_promotion_schedule.sql']){
        const db=new DatabaseSync(':memory:');
        const gate=read('d1-migrations/0129_promotion_schedule_readiness.sql');
        assert.throws(()=>db.exec(gate));
        db.exec(read(file));db.exec(gate);db.close();
    }
});
async function setup(t,enabled=true){
    const day=shopDate();
    const time=hm=>Date.parse(day+'T'+hm+'+08:00');
    t.mock.timers.enable({apis:['Date'],now:time('10:00:00')});
    const clock=hm=>t.mock.timers.setTime(time(hm));
    const token=crypto.randomUUID(),secret=crypto.randomUUID();
    const app=await createApp({env:{DAILY_OPERATIONS_SYNC_TOKEN:secret,PROMOTION_CONTROL_TOKEN:token,
        PROMOTION_SCHEDULE_ENABLED:enabled?'1':'0'}});
    const base='/api/daily-operations',sync=base+'/sync';
    const control=(action,payload={},v2=true)=>app.post(sync+'?task=control-'+action,payload,
        {as:'anonymous',bearer:token,headers:v2?{'X-Promotion-Scheduler':'1'}:{}});
    const poll=async(v2=true)=>{
        const r=await control('poll',{},v2);assert.equal(r.status,200,JSON.stringify(r.body));return r.body.job;
    };
    const rows={fast:{fen:10000,windows:[{start:'10:15',end:'10:45',fen:500},{start:'13:05',end:'13:55',fen:1000}]},
        standard:{fen:1500,bids:{meituan:350,dianping:360},windows:[{start:'18:15',end:'18:45',fen:1000}]}};
    const save=(version='new',automatic=true)=>app.post(base,{day,rows,version,automatic});
    const observe=async(spent=0,status='已暂停',standard='已暂停',budget=12000,standardSpent=0,boardState='进行中')=>{
        const read={as:'anonymous',bearer:secret};
        const request=await app.post(sync+'?task=poll',{},read);
        const id=request.body.requestId;
        const capturedAt=Date.now(),last=new Date(capturedAt+28800000).toISOString().slice(11,19);
        const flows=['fast','standard'].map(id=>({id,last,state:boardState,step:0,passed:[],evidence:[],
            issue:'',action:'',source:'',metrics:{status:id==='fast'?status:standard,budget,spent:id==='fast'?spent:standardSpent}}));
        const snapshot={day:shopDate(),flows,capturedAt,hourly:{asOf:shopDate(),daily:[],samples:[],profiles:[]}};
        const r=await app.post(sync,snapshot,{...read,headers:id?{'X-Verification-Id':id}:{}});
        assert.equal(r.status,200,JSON.stringify(r.body));
    };
    const receipt=async(job,state='verified')=>{
        const res=await control('result',{id:job.id,channel:job.channel,status:job.target,state});
        assert.equal(res.status,200);
    };
    // Exercise an actual collector lease, including the verification id. A plain
    // history upload in the same second must not qualify as a verified read.
    const verifiedRead=async(...args)=>{
        app.exec(`UPDATE promotion_verification SET requested_ms=${Date.now()},state='queued',request_id='${crypto.randomUUID()}' WHERE state='verified'`);
        await observe(...args);
    };
    return {app,base,rows,clock,save,poll,observe,verifiedRead,control,receipt,time,day};
}
test('no browser after save: two fast slots and one standard, pause at budget or end, no repeat',async t=>{
    const {save,clock,poll,observe,control,receipt}=await setup(t);
    assert.equal((await save()).status,200);
    clock('10:14:50');await observe(200);assert.equal(await poll(),null);
    clock('10:15:00');
    assert.equal(await poll(false),null);
    const jobs=(await Promise.all([poll(),poll()])).filter(Boolean);
    assert.equal(jobs.length,1);
    const first=jobs[0];
    assert.equal(first.target,'推广中');assert.equal(first.budget,700);
    assert.equal((await control('check',{id:first.id})).status,200);
    await receipt(first);
    clock('10:15:05');await observe(699,'推广中');assert.equal(await poll(),null);
    clock('10:16:00');await observe(700,'推广中');
    const stop=await poll();assert.equal(stop.target,'已暂停');await receipt(stop);
    clock('10:16:05');await observe(700);assert.equal(await poll(),null);
    clock('13:05:00');await observe(700);
    const second=await poll();assert.equal(second.budget,1700);await receipt(second);
    clock('13:54:58');await observe(750,'推广中');assert.equal(await poll(),null);
    clock('13:55:00');const end=await poll();assert.equal(end.target,'已暂停');await receipt(end);
    clock('18:15:00');await observe(750);
    const third=await poll();assert.equal(third.channel,'standard');assert.equal(third.budget,1000);await receipt(third);
    clock('18:45:00');await observe(750,'已暂停','推广中');
    const last=await poll();assert.equal(last.target,'已暂停');assert.equal(last.channel,'standard');
});
test('paid starts require explicit valid amounts, release gate and a fresh platform balance',async t=>{
    const {save,rows,clock,observe,poll}=await setup(t);
    rows.fast.windows[0].fen=0;assert.equal((await save()).status,400);
    rows.fast.windows[0].fen=500;assert.equal((await save()).status,200);
    await observe();clock('10:19:00');assert.equal(await poll(),null);
    clock('10:19:03');await observe(10000);assert.equal(await poll(),null);
    clock('10:19:04');await observe(500,'已暂停','已暂停',500);assert.equal(await poll(),null);
    clock('10:44:58');await observe();assert.equal(await poll(),null);
});
test('feature disabled and legacy saves never schedule',async t=>{
    const {app,base,day,rows,save,poll,clock,observe}=await setup(t,false);
    assert.equal((await save()).status,409);
    assert.equal((await app.post(base,{day,version:'new',rows})).status,200);
    clock('10:15:00');await observe();assert.equal(await poll(),null);
});
test('manual pause holds for the remainder of the current slot',async t=>{
    const {app,base,day,save,poll,clock,observe,receipt}=await setup(t);
    const {version}=(await save()).body;
    clock('10:15:00');await observe();await receipt(await poll());
    clock('10:15:05');await observe(5,'推广中');
    assert.equal((await app.post(base+'?control=1',{day,version,capturedAt:Date.now(),channel:'fast',target:'已暂停'})).status,200);
    const stop=await poll();assert.equal(stop.target,'已暂停');await receipt(stop);
    clock('10:16:00');await observe(5);assert.equal(await poll(),null);
});
test('stale revision fails pre-click check and uncertain starts are never replayed',async t=>{
    const {save,clock,poll,observe,receipt,control}=await setup(t);
    const {version}=(await save()).body;
    clock('10:15:00');await observe();const job=await poll();
    assert.equal((await save(version)).status,200);
    assert.equal((await control('check',{id:job.id})).status,409);
    await receipt(job,'unknown');
    clock('10:16:00');await observe();assert.equal(await poll(),null);
});
test('midnight carries only a safety stop across days, including when readings stop',async t=>{
    const {rows,save,clock,poll,observe,receipt}=await setup(t);
    rows.fast.windows=[{start:'23:50',end:'24:00',fen:500}];
    await save();clock('23:59:30');await observe();await receipt(await poll());
    clock('24:00:00');const stop=await poll();assert.equal(stop.target,'已暂停');
});
test('adjacent slots require a verified stop and a new spend baseline',async t=>{
    const {rows,save,clock,poll,observe,receipt}=await setup(t);
    rows.fast.windows[1].start='10:45';
    await save();clock('10:15:00');await observe();await receipt(await poll());
    clock('10:45:00');await observe(360,'推广中');const stop=await poll();
    assert.equal(stop.target,'已暂停');await receipt(stop);
    assert.equal(await poll(),null);
    clock('10:45:05');await observe(360);const job=await poll();
    assert.equal(job.target,'推广中');assert.equal(job.budget,1360);
});
test('stale telemetry stops a managed plan, manual takeover preserves the current state',async t=>{
    const {save,clock,poll,observe,receipt}=await setup(t);
    const {version}=(await save()).body;
    clock('10:15:00');await observe();await receipt(await poll());
    clock('10:15:05');await observe(10,'推广中');
    clock('10:16:40');const stop=await poll();assert.equal(stop.target,'已暂停');await receipt(stop);
    clock('13:05:01');await observe(15);await receipt(await poll());
    clock('13:05:05');await observe(20,'推广中');
    assert.equal((await save(version,false)).status,200);
    assert.equal(await poll(),null);
    clock('14:00:00');await observe(1500,'推广中');
    assert.equal(await poll(),null);
});
test('manual mode never starts or pauses at a boundary or above budget',async t=>{
    const {clock,save,observe,poll}=await setup(t);
    await save('new',false);
    clock('10:15:00'); await observe(); assert.equal(await poll(),null);
    clock('10:16:00'); await observe(10001,'推广中'); assert.equal(await poll(),null);
    clock('10:45:00'); await observe(10001,'推广中'); assert.equal(await poll(),null);
});
for(const channel of ['fast','standard']) test(channel+' stops after slot overshoot and stays stopped',async t=>{
    const {app,base,clock,save,observe,poll,receipt,time}=await setup(t);
    const {version}=(await save()).body;
    const fast=channel==='fast', start=fast?'10:15:00':'18:15:00';
    clock(start);await observe(3200,'已暂停','已暂停',20000,100);
    const job=await poll();
    assert.equal(job.channel,channel);
    assert.equal(job.budget,fast?3700:1100);
    assert.equal((await save(version,false)).status,409);
    await receipt(job);
    clock(fast?'10:16:00':'18:16:00');
    await observe(3701,fast?'推广中':'已暂停',fast?'已暂停':'推广中',20000,1101);
    const info=(await app.get(base)).body.control;
    assert.equal(info.runs[channel].initialFen,fast?3200:100);
    assert.equal(info.runs[channel].startMs,time(start));
    const stop=await poll();assert.equal(stop.target,'已暂停');assert.equal(stop.channel,channel);
    await receipt(stop);
    clock(fast?'10:17:00':'18:17:00');await observe(3701,'已暂停','已暂停',20000,1101);
    assert.equal(await poll(),null);
});
test('a scheduled merchant click requires a final server recheck',async()=>{
    const {applyPlan}=await import('../scripts/promotion-control.mjs');
    const job={day:shopDate(),channel:'fast',target:'推广中',scheduled:true,expiresAt:Date.now()+60000};
    let clicks=0;
    const page={mouse:{move(){}},goto(){},waitForFunction(){},click(){clicks++},
        evaluate(fn,params){
            if(typeof params==='string')return {x:1,y:1};
            if(params.apply)return {armed:true};
            if(params.target)return 'done';
            return {status:job.target};
        }};
    assert.equal((await applyPlan(page,job,undefined,async()=>false)).state,'failed');
    assert.equal(clicks,0);
    await applyPlan(page,job,undefined,async()=>true);
    assert.equal(clicks,1);
});

test('new readings never reissue an unresolved stop or hide a second plan failure',async t=>{
    const {app,base,save,clock,poll,observe,receipt}=await setup(t);
    await save();
    clock('11:30:00');await observe(100,'推广中','推广中');
    const first=await poll();assert.equal(first.target,'已暂停');
    await receipt(first,'unknown');
    clock('11:30:10');await observe(150,'推广中','推广中');
    const second=await poll();assert.equal(second.target,'已暂停');
    assert.notEqual(first.channel,second.channel);
    await receipt(second,'unknown');
    for(const time of ['11:30:20','11:31:30','13:06:00']){
        clock(time);await observe(200,'推广中','推广中');
        assert.equal(await poll(),null);
        const board=(await app.get(base)).body;
        assert.deepEqual(board.control.holds,{fast:'active',standard:'active'});
        assert.equal(board.verification.intervalSeconds,45);
    }
    clock('13:06:15');await observe(300,'推广中','已暂停');
    assert.equal(await poll(),null);
    assert.deepEqual((await app.get(base)).body.control.holds,{fast:'active'});
    clock('13:06:30');await observe(300);
    assert.deepEqual((await app.get(base)).body.control.holds,{});
});
test('lost stop receipt does not rearm on lease expiry, even with fresh active telemetry',async t=>{
    const {app,base,save,clock,poll,observe}=await setup(t);
    await save();clock('11:30:00');await observe(100,'推广中');
    assert.equal((await poll()).target,'已暂停');
    clock('11:31:31');await observe(150,'推广中');
    assert.equal(await poll(),null);
    assert.deepEqual((await app.get(base)).body.control.holds,{fast:'active'});
});
test('scheduled checks share a single queue, respect the effective cap and never steal a live lease',async t=>{
    const {app,base,save,clock,poll,observe,receipt}=await setup(t);
    await save();clock('10:15:00');await observe(900,'已暂停','已暂停',1000);
    const job=await poll();assert.equal(job.budget,1000);
    await receipt(job);
    for(const [offset,spent,interval] of [[5,949,30],[10,950,15],[15,980,10],[20,995,5]]){
        clock('10:15:'+String(offset).padStart(2,'0'));await observe(spent,'推广中','已暂停',1000);
        assert.equal(await poll(),null);
        const board=(await app.get(base)).body;
        assert.equal(board.verification.intervalSeconds,interval);
        assert.equal(board.verification.nextAt,board.capturedAt+interval*1000);
    }
    clock('10:15:24');await poll();
    assert.equal((await app.get(base)).body.verification.state,'verified');
    clock('10:15:25');await Promise.all([poll(),poll()]);
    const queued=(await app.get(base)).body.verification;
    assert.equal(queued.state,'queued');
    clock('10:15:40');await poll();
    assert.equal((await app.get(base)).body.verification.requestedAt,queued.requestedAt);
    clock('10:15:43');await observe(1000,'推广中','已暂停',1000);
    assert.equal((await poll()).target,'已暂停');
});
test('preflight is read-only and occurs only during managed lead time',async t=>{
    const {app,base,save,clock,poll,observe}=await setup(t);
    const {version}=(await save()).body;
    clock('11:00:00');await observe();assert.equal(await poll(),null);
    clock('13:04:29');assert.equal(await poll(),null);
    assert.equal((await app.get(base)).body.verification.state,'verified');
    clock('13:04:30');assert.equal(await poll(),null);
    assert.equal((await app.get(base)).body.verification.state,'queued');
    clock('13:04:35');await observe();
    await save(version,false);
    clock('14:00:00');assert.equal(await poll(),null);
    assert.equal((await app.get(base)).body.verification.intervalSeconds,240);
});

test('a lost pause receipt cannot prevent the other plan stopping on the next poll',async t=>{
    const {save,clock,observe,poll}=await setup(t);
    await save();clock('11:00:00');await observe(100,'推广中','推广中');
    const first=await poll();
    clock('11:00:05');
    const other=await poll();
    assert.equal(first.target,'已暂停');assert.equal(other.target,'已暂停');
    assert.notEqual(first.channel,other.channel);
    assert.equal(await poll(),null);
});

test('an unchanged verified reading can replace a snapshot during final authorization',async t=>{
    const {save,clock,verifiedRead,poll,control}=await setup(t);
    await save();clock('10:15:00');await verifiedRead(200);
    const job=await poll();
    clock('10:15:03');await verifiedRead(200);
    assert.equal((await control('check',{id:job.id})).status,200);
    clock('10:15:04');await verifiedRead(201);
    assert.equal((await control('check',{id:job.id})).status,409);
    clock('10:15:05');await verifiedRead(200,'已暂停','已暂停',10000);
    assert.equal((await control('check',{id:job.id})).status,409);
});

for(const target of ['推广中','已暂停'])test(target+' pre-click failures allow only bounded fresh decisions',async t=>{
    const {save,clock,observe,poll,control}=await setup(t);
    const start=target==='推广中';
    const status=start?'已暂停':'推广中';
    await save();
    const tm=s=>clock((start?'10:15:':'11:00:')+String(s).padStart(2,'0'));
    for(const s of [0,16,32]){
        tm(s);await observe(100,status);
        const job=await poll();assert.equal(job?.target,target);
        if(start)assert.equal(job.budget,600);
        const fail=await control('result',{id:job.id,channel:job.channel,state:'failed',reason:'precheck'});
        assert.equal(fail.status,200);
        tm(s+1);await observe(100,status);assert.equal(await poll(),null);
    }
    tm(55);await observe(100,status);assert.equal(await poll(),null);
});

test('late receipt never overwrites current state; a verified observation persists after going stale',async t=>{
    const {save,clock,verifiedRead,poll,control,app,base}=await setup(t);
    await save();clock('11:00:00');await verifiedRead(100,'推广中');
    const job=await poll();
    clock('11:01:31');await verifiedRead(150,'推广中');assert.equal(await poll(),null);
    assert.equal((await control('result',{id:job.id,channel:job.channel,state:'verified',status:job.target})).status,409);
    assert.equal((await app.get(base)).body.control.job.state,'unknown');
    clock('11:02:00');await verifiedRead(150);
    clock('11:03:31');
    const current=(await app.get(base)).body.control;
    assert.deepEqual(current.holds,{});assert.ok(current.job.resolvedAt);
});

test('a heartbeat cannot claim jobs; an active device guard prevents reserving a new start',async t=>{
    const {save,clock,observe,control,base,app}=await setup(t);
    await save();clock('10:15:00');await observe(200);
    const device={page:'ready',fast:true,standard:false,pending:1};
    await control('pulse',device);
    assert.equal((await app.get(base)).body.control.online,false);
    assert.equal((await control('poll',{device})).body.job,null);
    const info=(await app.get(base)).body.control;
    assert.equal(info.device.pending,1);assert.equal(info.holds.fast,'locked');
    assert.deepEqual(info.runs,{});
    device.fast=false;
    assert.equal((await control('poll',{device})).body.job,null);
    device.pending=0;
    const job=(await control('poll',{device})).body.job;
    assert.equal(job.target,'推广中');
});

test('segment risk projection uses only consecutive verified readings and never changes the cap',async t=>{
    const {save,clock,verifiedRead,receipt,poll,base,app}=await setup(t);
    await save();clock('10:15:00');await verifiedRead(200);await receipt(await poll());
    clock('10:15:10');await verifiedRead(400,'推广中');
    clock('10:15:30');await verifiedRead(600,'推广中');
    const info=(await app.get(base)).body.control.runs.fast;
    assert.equal(info.projectedFen,200);assert.equal(info.sampleSeconds,20);
    assert.equal(await poll(),null);
    clock('10:15:35');await verifiedRead(700,'推广中');assert.equal((await poll()).target,'已暂停');
});

test('a changed spend or platform limit invalidates a pre-click start retry',async t=>{
    const {save,clock,observe,control,poll}=await setup(t);
    await save();clock('10:15:00');await observe(100);
    const job=await poll();
    await control('result',{id:job.id,channel:job.channel,state:'failed',reason:'precheck'});
    clock('10:15:16');await observe(110);assert.equal(await poll(),null);
    clock('10:15:32');await observe(100,'已暂停','已暂停',10000);assert.equal(await poll(),null);
});

test('unacknowledged receipts never prevent the other plan from stopping',async t=>{
    const {save,clock,observe,control}=await setup(t);
    await save();clock('10:15:00');await observe(100,'已暂停','推广中');
    const device={page:'ready',fast:true,standard:false,pending:1};
    const {job}=(await control('poll',{device})).body;
    assert.equal(job.channel,'standard');assert.equal(job.target,'已暂停');
});

test('safety stop precheck can recover after midnight with no new draft',async t=>{
    const {rows,save,clock,poll,observe,receipt,control,time}=await setup(t);
    rows.fast.windows=[{start:'23:50',end:'24:00',fen:500}];
    await save();clock('23:59:30');await observe();await receipt(await poll());
    clock('24:00:00');const stop=await poll();
    await control('result',{id:stop.id,channel:stop.channel,state:'failed',reason:'precheck'});
    t.mock.timers.setTime(time('24:00:00')+16000);
    await observe(0,'推广中');
    const again=await poll();
    assert.equal(again?.target,'已暂停');assert.notEqual(again.id,stop.id);
});

test('pause retry is sequential, limited to three total and never valid after final receipt',async t=>{
    const {save,clock,observe,poll,control,receipt}=await setup(t);
    await save();clock('11:00:00');await observe(100,'推广中');
    const job=await poll();
    assert.equal(job.pauseAttempt,1);
    const check=attempt=>control('check',{id:job.id,channel:job.channel,target:'已暂停',attempt});
    assert.equal((await check(3)).status,409);
    const second=await check(2);
    assert.equal(second.status,200);assert.equal(second.body.deadline,job.expiresAt);
    assert.equal((await check(2)).status,409);
    assert.equal((await check(3)).status,200);
    assert.equal((await check(4)).status,409);
    await receipt(job);
    assert.equal((await check(3)).status,409);
});
test('stale pause stays rejected across a new slot, revision change or wrong plan',async t=>{
    const {save,clock,observe,poll,control}=await setup(t);
    const {version}=(await save()).body;
    clock('10:14:20');await observe(100,'推广中');
    const job=await poll();
    const check=channel=>control('check',{id:job.id,channel,target:'已暂停',attempt:2});
    assert.equal((await check('standard')).status,409);
    clock('10:14:50');assert.equal((await check('fast')).status,409);
    clock('10:15:01');assert.equal((await check('fast')).status,409);
    clock('10:14:30');await save(version);
    assert.equal((await check('fast')).status,409);
});

test('a confirmed pre-click lock write failure can recover on a fresh active read, at most three times',async t=>{
    const {save,clock,control,observe}=await setup(t);
    const device={page:'ready',fast:false,standard:false,pending:0};
    const poll=async overrides=>(await control('poll',{device:{...device,...overrides}})).body.job;
    await save();
    for (const [index,second] of [0,18,36].entries()){
        clock('11:00:'+String(second).padStart(2,'0'));
        await observe(100,'推广中');
        if(index){
            assert.equal(await poll({fast:true}),null);
            assert.equal(await poll({pending:1}),null);
        }
        const stop=await poll();
        assert.equal(stop?.target,'已暂停');
        assert.equal(stop.pauseAttempt,index+1);
        const fail=await control('result',{id:stop.id,channel:'fast',state:'failed',reason:'storage'});
        assert.equal(fail.status,200);
        clock('11:00:'+String(second+2).padStart(2,'0'));
        await observe(100,'推广中');
        assert.equal(await poll(),null);
    }
    clock('11:00:54');await observe(100,'推广中');assert.equal(await poll(),null);
});
for(const condition of ['unknown','next slot','near slot','stale','changed revision','paused','no device']){
    test('lock storage failure cannot authorize a retry on '+condition,async t=>{
        const {save,clock,control,observe}=await setup(t);
        const {version}=(await save()).body;
        const device={page:'ready',fast:false,standard:false,pending:0};
        clock(condition==='stale'?'10:11:00':'10:14:00');await observe(100,'推广中');
        const stop=(await control('poll',{device})).body.job;
        assert.equal(stop.target,'已暂停');
        assert.equal((await control('result',{id:stop.id,channel:'fast',state:condition==='unknown'?'unknown':'failed',reason:'storage'})).status,200);
        if(condition==='changed revision')await save(version);
        clock(condition==='next slot'?'10:15:01':condition==='near slot'?'10:14:53':'10:14:20');
        await observe(100,condition==='paused'?'已暂停':'推广中');
        assert.equal((await control('poll',condition==='no device'?{}:{device})).body.job,null);
    });
}

test('a storage retry expires before it could pause the next slot',async t=>{
    const {save,clock,control,observe}=await setup(t);
    const device={page:'ready',fast:false,standard:false,pending:0};
    await save();
    clock('10:14:00');await observe(100,'推广中');
    const stop=(await control('poll',{device})).body.job;
    await control('result',{id:stop.id,channel:'fast',state:'failed',reason:'storage'});
    clock('10:14:20');await observe(100,'推广中');
    const retry=(await control('poll',{device})).body.job;
    assert.equal(retry.pauseAttempt,2);
    assert.equal(retry.expiresAt,Date.now()+40000);
});

test('a managed edit requires a new read, stops the removed slot first and starts the newly eligible channel once',async t=>{
    const {save,clock,rows,observe,poll,receipt,app,base}=await setup(t);
    const {version}=(await save()).body;
    clock('10:15:00');await observe(200);await receipt(await poll());
    clock('10:16:00');await observe(240,'推广中');
    clock('10:16:03');
    rows.fast.windows.shift();
    rows.standard.windows=[{start:'10:10',end:'10:30',fen:800}];
    assert.equal((await save(version)).status,200);
    const pending=(await app.get(base)).body;
    assert.equal(pending.verification.state,'queued');
    assert.deepEqual(pending.control.rechecking.sort(),['fast','standard']);
    assert.equal(await poll(),null);
    assert.equal((await save(version)).status,409);
    clock('10:16:06');await observe(250,'推广中','已暂停',20000,100);
    const stop=await poll();assert.equal(stop.channel,'fast');assert.equal(stop.target,'已暂停');
    await receipt(stop);
    assert.equal((await app.get(base)).body.control.job.pause.reason,'outside');
    assert.equal(await poll(),null);
    clock('10:16:10');await observe(250,'已暂停','已暂停',20000,100);
    const jobs=(await Promise.all([poll(),poll()])).filter(Boolean);
    assert.equal(jobs.length,1);assert.equal(jobs[0].channel,'standard');
    assert.equal(jobs[0].target,'推广中');assert.equal(jobs[0].budget,900);
    assert.deepEqual((await app.get(base)).body.control.rechecking,[]);
});

test('raising a capped slot restarts only for the unspent amount and keeps the measured stop reason',async t=>{
    const {save,clock,rows,observe,poll,receipt,app,base,control,verifiedRead}=await setup(t);
    const {version}=(await save()).body;
    clock('10:15:00');await observe(200);await receipt(await poll());
    clock('10:16:00');await observe(710,'推广中');await receipt(await poll());
    clock('10:16:02');await observe(710);
    rows.fast.windows[0].fen=800;
    clock('10:17:00');await save(version);
    assert.deepEqual((await app.get(base)).body.control.job.pause,{reason:'slot',used:510,limit:500,slotEnd:'10:45'});
    assert.equal(await poll(),null);
    clock('10:17:03');await observe(710);
    const start=await poll();assert.equal(start.target,'推广中');assert.equal(start.budget,1000);
    assert.equal((await control('check',{id:start.id})).status,200);
    clock('10:17:06');await verifiedRead(710);
    assert.equal((await control('check',{id:start.id})).status,200);
    await receipt(start);
    clock('10:18:00');await observe(1000,'推广中');
    assert.equal((await poll()).target,'已暂停');
});

test('editing a running slot preserves its baseline and new end, lowering the cap stops it',async t=>{
    const {save,clock,rows,observe,poll,receipt,app,base}=await setup(t);
    const first=await save();
    clock('10:15:00');await observe(250);await receipt(await poll());
    clock('10:15:05');await observe(300,'推广中');
    rows.fast.windows[0]={start:'10:10',end:'11:00',fen:600};
    const edit=await save(first.body.version);
    clock('10:15:10');await observe(310,'推广中');
    assert.equal(await poll(),null);
    clock('10:46:00');await observe(650,'推广中');
    assert.equal(await poll(),null);
    assert.equal((await app.get(base)).body.control.runs.fast.initialFen,250);
    rows.fast.windows[0].fen=300;
    await save(edit.body.version);
    clock('10:46:03');await observe(650,'推广中');
    assert.equal((await poll()).target,'已暂停');
    assert.equal((await app.get(base)).body.control.job.pause.used,400);
});

test('an earlier collector lease cannot authorize a new revision, even when it completes after save',async t=>{
    const {save,clock,observe,poll,app,base}=await setup(t);
    const {version}=(await save()).body;
    clock('10:15:00');
    const read={as:'anonymous',bearer:app.env.DAILY_OPERATIONS_SYNC_TOKEN};
    const sync=base+'/sync';
    const old=(await app.post(sync+'?task=poll',{},read)).body.requestId;
    clock('10:15:01');await save(version);
    assert.equal((await app.get(base)).body.verification.state,'running');
    clock('10:15:02');
    const flows=['fast','standard'].map(id=>({id,last:'10:15:02',state:'进行中',step:0,passed:[],evidence:[],
        issue:'',action:'',source:'',metrics:{status:'已暂停',budget:10000,spent:100}}));
    const payload={day:shopDate(),flows,capturedAt:Date.now(),hourly:{asOf:shopDate(),daily:[],samples:[],profiles:[]}};
    assert.equal((await app.post(sync,payload,{...read,headers:{'X-Verification-Id':old}})).status,200);
    assert.equal(await poll(),null);
    clock('10:15:05');await observe(150);
    assert.equal((await poll()).budget,650);
});

test('a manual pause remains visible and blocks a same-slot restart after an edit',async t=>{
    const {save,clock,rows,observe,poll,receipt,app,base,day}=await setup(t);
    const {version}=(await save()).body;
    clock('10:15:00');await observe(100);await receipt(await poll());
    clock('10:15:05');await observe(130,'推广中');
    await app.post(base+'?control=1',{day,version,capturedAt:Date.now(),channel:'fast',target:'已暂停'});
    await receipt(await poll());
    clock('10:15:10');await observe(130);
    rows.fast.windows[0].fen=600;
    await save(version);
    clock('10:15:20');await observe(130);
    assert.equal(await poll(),null);
    assert.equal((await app.get(base)).body.control.job.pause.reason,'manual');
});

test('editing tomorrow never rechecks or changes today',async t=>{
    const {app,base,rows,day,poll}=await setup(t);
    const tomorrow=new Date(Date.parse(day)+86400000).toISOString().slice(0,10);
    assert.equal((await app.post(base,{day:tomorrow,rows,automatic:true,version:'new'})).status,200);
    assert.equal((await app.get(base)).body.verification,null);
    assert.equal(await poll(),null);
});

test('a confirmed ended campaign finishes the edit check without an on/off command',async t=>{
    const {save,clock,observe,poll,app,base}=await setup(t);
    await save();
    clock('10:15:00');await observe(0,'已结束');
    assert.equal(await poll(),null);
    assert.deepEqual((await app.get(base)).body.control.rechecking,[]);
});

test('a matching live plan is monitored without a toggle, a never-managed channel stays independent',async t=>{
    const {save,clock,rows,observe,poll,app,base}=await setup(t);
    rows.standard.windows=[];
    await save();
    clock('10:15:00');await observe(150,'推广中','推广中');
    assert.equal(await poll(),null);
    assert.equal(await poll(),null);
    assert.equal((await app.get(base)).body.control.runs.fast.initialFen,0);
    clock('10:15:15');await observe(500,'推广中','推广中');
    const stop=await poll();assert.equal(stop.channel,'fast');assert.equal(stop.target,'已暂停');
    assert.equal(await poll(),null);
});

test('removing all slots from a previously managed channel still pauses it on the fresh reading',async t=>{
    const {save,clock,rows,observe,poll,receipt}=await setup(t);
    const first=await save();
    clock('10:15:00');await observe(100);await receipt(await poll());
    clock('10:15:03');await observe(120,'推广中');
    rows.fast.windows=[];
    await save(first.body.version);
    assert.equal(await poll(),null);
    clock('10:15:07');await observe(125,'推广中');
    const stop=await poll();assert.equal(stop.channel,'fast');assert.equal(stop.target,'已暂停');
});

const ready={page:'ready',fast:false,standard:false,pending:0};
async function stoppedRun(t,channel='fast',reason='stale',confirmed=true,daily=900){
    const ctx=await setup(t);
    const {save,app,base,rows,clock,poll,observe,receipt,control,day}=ctx;
    const other=channel==='fast'?'standard':'fast';
    rows[other].windows=[];
    rows[channel].fen=daily;
    rows[channel].windows=[{start:'10:15',end:'10:45',fen:500}];
    const {version}=(await save()).body;
    const values=(spent,state='已暂停',cap=1200)=>channel==='fast' ?
        [spent,state,'已暂停',cap]:[0,'已暂停',state,cap,spent];
    clock('10:15:00');await observe(...values(200));
    const start=await poll();
    assert.equal(start.budget,Math.min(700,daily));
    await receipt(start);
    clock('10:15:05');
    await observe(...values(reason==='slot'?700:320,'推广中'));
    if(reason==='manual'){
        const manual=await app.post(base+'?control=1',{day,version,capturedAt:Date.now(),channel,target:'已暂停'});
        assert.equal(manual.status,200);
    }
    if(reason==='stale')clock('10:16:35');
    const stop=await poll();
    assert.equal(stop.target,'已暂停');
    assert.equal(stop.channel,channel);
    clock(reason==='stale'?'10:16:36':'10:15:08');
    const result=await control('result',{id:stop.id,channel,status:stop.target,state:'verified',pauseConfirmed:confirmed});
    assert.equal(result.status,200);
    assert.equal((await app.get(base)).body.control.job.pause.reason,reason);
    const check=async(device=ready)=>(await control('poll',device?{device}:{})).body.job;
    const read=async (hm,spent=330,cap=1200)=>{
        clock(hm);
        await observe(...values(spent,'已暂停',cap));
    };
    const pair=async (spent=330,cap=1200)=>{
        await read('10:16:42',spent,cap);
        assert.equal(await check(),null);
        clock('10:17:12');assert.equal(await check(),null);
        assert.equal((await app.get(base)).body.verification.state,'queued');
        await read('10:17:19',spent,cap);
    };
    return {...ctx,channel,check,read,pair,stop,version,values};
}

for(const channel of ['fast','standard'])test(channel+' recovers once after two distinct post-stop reads, without replenishing the slot',async t=>{
    const {app,base,check,clock,read,control,receipt,observe,values,stop}=await stoppedRun(t,channel);
    await read('10:16:42');
    for(const stamp of ['10:16:43','10:16:55','10:17:12']){
        clock(stamp);assert.equal(await check(),null);
    }
    await read('10:17:19',345);
    const jobs=(await Promise.all([check(),check()])).filter(Boolean);
    assert.equal(jobs.length,1);
    const job=jobs[0];
    assert.equal(job.target,'推广中');
    assert.equal(job.channel,channel);
    assert.equal(job.budget,700);
    assert.equal((await control('check',{id:job.id})).status,200);
    const audit=app.row('SELECT * FROM promotion_recovery_starts WHERE pause_id=?',stop.id);
    assert.notEqual(audit.first_read,audit.second_read);
    assert.equal(audit.request_id,job.id);
    await receipt(job);
    clock('10:17:29');await observe(...values(699,'推广中'));
    assert.equal(await check(),null);
    assert.equal((await app.get(base)).body.control.runs[channel].initialFen,200);
    clock('10:17:35');await observe(...values(700,'推广中'));
    assert.equal((await check()).target,'已暂停');
});

for(const reason of ['manual','slot'])test(reason+' stop never auto-recovers on two reads',async t=>{
    const {check,pair,app}=await stoppedRun(t,'fast',reason);
    await pair(reason==='slot'?700:330);
    assert.equal(await check(),null);
    assert.equal(app.row('SELECT COUNT(*) AS n FROM promotion_recovery_starts').n,0);
});

for(const condition of ['slot cap','platform cap','decreased spend','no device','locked','backlog','busy','old pair']){
    test('stale recovery denied: '+condition,async t=>{
        const {check,pair,clock}=await stoppedRun(t);
        await pair(condition==='slot cap'?700:condition==='decreased spend'?310:330,condition==='platform cap'?330:1200);
        if(condition==='old pair')clock('10:18:12');
        const device=condition==='no device'?null:{...ready,fast:condition==='locked',
            pending:condition==='backlog'?1:0,page:condition==='busy'?'busy':'ready'};
        assert.equal(await check(device),null);
    });
}

test('a failed lease breaks the pair even if the control device never saw the failure',async t=>{
    const {app,base,check,clock,read}=await stoppedRun(t);
    await read('10:16:42');
    clock('10:17:12');assert.equal(await check(),null);
    const auth={as:'anonymous',bearer:app.env.DAILY_OPERATIONS_SYNC_TOKEN};
    const id=(await app.post(base+'/sync?task=poll',{},auth)).body.requestId;
    assert.ok(id);
    assert.equal((await app.post(base+'/sync?task=failed',{},{...auth,headers:{'X-Verification-Id':id}})).status,200);
    clock('10:17:57');assert.equal(await check(),null);
    await read('10:18:00');assert.equal(await check(),null);
    clock('10:18:30');assert.equal(await check(),null);
    await read('10:18:36');assert.equal((await check()).target,'推广中');
});

test('an unleased history import cannot complete a pair',async t=>{
    const {check,read}=await stoppedRun(t);
    await read('10:16:42');
    await read('10:16:52');
    assert.equal(await check(),null);
});

for(const condition of ['lock','receipt backlog','new lease','changed revision']){
    test('recovery rechecks '+condition+' immediately before the paid click',async t=>{
        const {app,check,control,pair,clock,version,save}=await stoppedRun(t);
        await pair();
        const job=await check();
        assert.equal(job.target,'推广中');
        clock('10:17:21');
        if(condition==='new lease')app.exec("UPDATE promotion_verification SET state='queued',request_id='other'");
        else if(condition==='changed revision')await save(version);
        else await control('pulse',{...ready,fast:condition==='lock',pending:condition==='receipt backlog'?1:0});
        assert.equal((await control('check',{id:job.id})).status,409);
    });
}

test('already paused at the merchant or an old controller: duplicate receipts cannot add click evidence',async t=>{
    const {check,control,stop,pair}=await stoppedRun(t,'fast','stale',false);
    const duplicate=await control('result',{id:stop.id,channel:'fast',status:stop.target,state:'verified',pauseConfirmed:true});
    assert.equal(duplicate.status,409);
    await pair();
    assert.equal(await check(),null);
});

test('daily cap overrides an affordable slot after a stale stop',async t=>{
    const {check,pair}=await stoppedRun(t,'standard','stale',true,550);
    await pair(550);
    assert.equal(await check(),null);
});

for(const stamp of ['10:44:39','10:44:40','10:45:00']){
    test('fresh recovery pair respects remaining window at '+stamp,async t=>{
        const {check,clock,read}=await stoppedRun(t);
        clock('10:43:50');assert.equal(await check(),null);
        await read('10:43:52');assert.equal(await check(),null);
        clock('10:44:22');assert.equal(await check(),null);
        await read('10:44:26');
        clock(stamp);
        const job=await check();
        if(stamp==='10:44:39')assert.equal(job.target,'推广中');
        else assert.equal(job,null);
    });
}

test('first reading expiring before dispatch cancels the recovery',async t=>{
    const {check,clock,control,pair}=await stoppedRun(t);
    await pair();
    clock('10:18:07');
    const job=await check();
    assert.equal(job.target,'推广中');
    clock('10:18:12');
    assert.equal((await control('check',{id:job.id})).status,409);
});

test('a verified merchant listing and controller proof work without a legacy board receipt',async t=>{
    const {check,clock,observe}=await stoppedRun(t,'standard');
    for(const time of ['10:16:42','10:17:19']){
        clock(time);
        await observe(0,'已暂停','已暂停',1200,330,'尝试但未验收');
        if(time==='10:16:42'){
            clock('10:17:12');assert.equal(await check(),null);
        }
    }
    assert.equal((await check()).channel,'standard');
});

test('a later manual pause cannot reuse a protection stop even if control missed the active reading',async t=>{
    const {check,clock,observe,values,read}=await stoppedRun(t);
    clock('10:16:42');await observe(...values(330,'推广中'));
    await read('10:16:55');
    clock('10:17:25');assert.equal(await check(),null);
    await read('10:17:29');
    clock('10:17:59');assert.equal(await check(),null);
    await read('10:18:03');
    assert.equal(await check(),null);
});

for(const state of ['阻塞','clock skew','post-start timeout']){
    test('only elapsed time qualifies for stale recovery: '+state,async t=>{
        const {app,save,clock,rows,observe,receipt,poll,control}=await setup(t);
        rows.standard.windows=[];
        await save();
        clock('10:15:00');await observe(200);await receipt(await poll());
        if(state==='post-start timeout'){
            clock('10:15:04');
            const sync='/api/daily-operations/sync?task=';
            const auth={as:'anonymous',bearer:app.env.DAILY_OPERATIONS_SYNC_TOKEN};
            const id=(await app.post(sync+'poll',{},auth)).body.requestId;
            assert.ok(id);
            assert.equal((await app.post(sync+'failed',{},{...auth,headers:{'X-Verification-Id':id}})).status,200);
            clock('10:16:30');
        }else{
            clock('10:15:05');
            await observe(300,'推广中','已暂停',1200,0,state==='阻塞'?'阻塞':'进行中');
            if(state==='clock skew')clock('10:15:03');
        }
        const stop=await poll();
        assert.equal(stop.target,'已暂停');
        const result=await control('result',{id:stop.id,channel:'fast',status:stop.target,state:'verified',pauseConfirmed:true});
        assert.equal(result.status,200);
        const armed=app.row('SELECT confirmed FROM promotion_recovery_starts WHERE pause_id=?',stop.id);
        if(state!=='post-start timeout'){
            assert.equal(armed,undefined);
            return;
        }
        assert.equal(armed.confirmed,1);
        const check=async()=>(await control('poll',{device:ready})).body.job;
        clock('10:16:36');await observe(330);assert.equal(await check(),null);
        clock('10:17:06');assert.equal(await check(),null);
        clock('10:17:12');await observe(330);
        assert.equal((await check()).target,'推广中');
    });
}
