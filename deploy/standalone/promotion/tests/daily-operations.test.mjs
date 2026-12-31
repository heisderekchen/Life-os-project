import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {createApp, shopDate, addDays} from './helpers/harness.mjs';

const route = '/api/daily-operations';
const sync = route + '/sync';
const bearer = crypto.randomUUID();
const appWithSync = () => createApp({env:{ DAILY_OPERATIONS_SYNC_TOKEN:bearer }});
const rows = {fast:{fen:0,windows:[]},standard:{fen:null,windows:[],bids:{meituan:130,dianping:225}}};
function sample() {
    const day = shopDate();
    return {day,capturedAt:Date.now(),template:rows,
        hourly:{asOf:day,daily:[],samples:[],profiles:[]},
        flows:['fast','standard'].map(id=>({id,state:'待执行',step:0,passed:[],last:'暂无',
            evidence:[],issue:'等待核验',action:'等待读数',source:'平台',metrics:{clicks:0,spent:null}}))};
}

test('forward migration and bootstrap both meet operations readiness',()=>{
    const read = file=>readFileSync(new URL('../'+file,import.meta.url),'utf8');
    const gate = read('d1-migrations/0119_daily_operations_readiness.sql');
    for(const file of ['schema.sql','d1-migrations/0118_daily_operations.sql']){
        const db = new DatabaseSync(':memory:');
        assert.throws(()=>db.exec(gate));
        db.exec(read(file));
        db.exec(gate);
        db.close();
    }
});

test('only the collector may sync evidence, and its credential cannot read the board',async()=>{
    const app=await appWithSync(), body=sample();
    assert.equal((await app.post(sync,body)).status,403);
    assert.equal((await app.post(sync,body,{as:'anonymous',bearer:crypto.randomUUID()})).status,403);
    assert.equal((await app.get(route,{as:'anonymous',bearer})).status,401);
    assert.equal((await app.post(route,body,{as:'user'})).status,403);
    assert.equal((await app.post(route,body)).status,400);
    assert.equal((await app.post(sync,body,{as:'anonymous',bearer})).status,200);
    assert.equal((await app.post(sync,body,{bearer})).status,409);
    const board=(await app.get(route)).body;
    assert.equal(board.flows[0].metrics.clicks,0);
    assert.ok(!('spent' in board.flows[0].metrics));
    assert.deepEqual(board.plan.rows,rows);
    assert.equal(board.plan.mode,'auto');
});

test('historical data, invalid steps, partial signoff and fictitious hourly records fail closed',async()=>{
    const app=await appWithSync();
    for(const change of [
        s=>s.day=addDays(s.day,-1),s=>s.flows[0].passed=[7],
        s=>Object.assign(s.flows[0],{partial:true,state:'已验收',passed:[1],last:'00:00:00'}),
        s=>s.hourly.samples.push({day:s.day,visit:[0],buy:[0]}),
        s=>s.flows[0].metrics.parts=[{spent:1,clicks:0},{spent:0,clicks:0}],
        s=>s.capturedAt+=90000
    ]){
        const s=sample();change(s);
        assert.equal((await app.post(sync,s,{bearer})).status,400);
    }
    const s=sample();
    s.flows[0].phone='not for the browser';
    s.capturedAt-=310000;
    app.exec('INSERT INTO daily_operations_source VALUES (1,?,?)',s.capturedAt,JSON.stringify(s));
    assert.equal((await app.get(route)).body.flows[0].state,'数据陈旧');
    s.day=addDays(s.day,-1);
    app.exec('UPDATE daily_operations_source SET payload=?',JSON.stringify(s));
    const board=(await app.get(route)).body;
    assert.deepEqual(board.flows,[]);
    assert.equal(board.plan.rows.fast.fen,null);
    assert.equal(board.plan.mode,'preview');
});

test('saving current and future drafts is atomic, date-specific, and isolated from evidence',async()=>{
    const app=await appWithSync(),today=shopDate(),tomorrow=addDays(today,1);
    const input={day:today,rows,version:'new'};
    assert.equal((await app.post(route,{...input,day:addDays(today,-1)})).status,400);
    assert.equal((await app.post(route,{...input,day:'2027-02-30'})).status,400);
    const first=await app.post(route,input);
    assert.equal(first.status,200);
    assert.equal((await app.post(route,input)).status,409);
    assert.equal((await app.get(route+'?day='+tomorrow)).body.rows.fast.fen,null);
    assert.equal((await app.post(route,{...input,day:tomorrow})).status,200);
    input.version=first.body.version;
    assert.equal((await app.post(route,input)).status,200);
    assert.equal((await app.post(route,input)).status,409);
    const s=sample();
    s.flows[0].phone='private';s.flows[0].metrics.orderId='private';s.template=null;
    assert.equal((await app.post(sync,s,{bearer})).status,200);
    const result=await app.get(route);
    assert.equal(result.body.plan.mode,'manual');
    assert.deepEqual(result.body.plan.rows,rows);
    assert.ok(!result.text.includes('private'));
    assert.deepEqual(result.body.flows[0].passed,[]);
});

const verify=route+'?verify=1';
const claim=sync+'?task=claim';
const collector=id=>({as:'anonymous',bearer,headers:{'X-Verification-Id':id}});
function observed() {
    const body=sample();
    const last=new Date(body.capturedAt+28800000).toISOString().slice(11,19);
    for (const f of body.flows) {
        f.last=last;
        f.metrics={status:'已暂停',spent:0,budget:20000};
    }
    return body;
}
test('verification requires an admin request and exactly one fresh, complete collector result',async()=>{
    const app=await appWithSync();
    assert.equal((await app.post(verify,{},{as:'user'})).status,403);
    assert.equal((await app.post(claim,{})).status,403);
    assert.equal((await app.post(claim,{},{bearer})).body.requestId,null);
    const task=(await app.post(verify,{})).body;
    assert.equal(task.state,'queued');
    assert.deepEqual((await app.post(verify,{})).body,task);
    const id=(await app.post(claim,{},{bearer})).body.requestId;
    assert.ok(id);
    assert.equal((await app.post(claim,{},{bearer})).body.requestId,null);
    assert.equal((await app.get(route)).body.verification.state,'running');
    assert.equal((await app.post(sync,observed(),collector(crypto.randomUUID()))).status,409);
    const partial=observed();
    partial.flows[0].last='暂无';
    assert.equal((await app.post(sync,partial,collector(id))).status,400);
    const old=observed();
    old.capturedAt-=2000;
    assert.equal((await app.post(sync,old,collector(id))).status,409);
    assert.deepEqual((await app.get(route)).body.flows,[]);
    assert.equal((await app.post(sync,observed(),collector(id))).status,200);
    const board=(await app.get(route)).body;
    assert.equal(board.verification.state,'verified');
    assert.equal(board.flows[0].metrics.spent,0);
    assert.ok(!JSON.stringify(board).includes(id));
    assert.equal((await app.post(verify,{})).body.state,'verified');
    assert.equal((await app.post(sync,observed(),collector(id))).status,409);
});
test('timeout and failure preserve evidence, allowing retries without accepting late results',async()=>{
    const app=await appWithSync();
    const body=observed();
    await app.post(sync,body,{bearer});
    await app.post(verify,{});
    const id=(await app.post(claim,{},{bearer})).body.requestId;
    app.exec('UPDATE promotion_verification SET requested_ms=requested_ms-151000');
    assert.equal((await app.get(route)).body.verification.state,'timeout');
    assert.equal((await app.post(sync,observed(),collector(id))).status,409);
    assert.equal((await app.post(verify,{})).body.state,'queued');
    const next=(await app.post(claim,{},{bearer})).body.requestId;
    assert.notEqual(id,next);
    assert.equal((await app.post(sync+'?task=failed',{},collector(id))).status,409);
    assert.equal((await app.post(sync+'?task=failed',{},collector(next))).status,200);
    const board=(await app.get(route)).body;
    assert.equal(board.verification.state,'failed');
    assert.equal(board.capturedAt,body.capturedAt);
});

test('verification queue schema and forward migration match the readiness check',()=>{
    const read=file=>readFileSync(new URL('../'+file,import.meta.url),'utf8');
    const gate=read('d1-migrations/0125_promotion_verification_readiness.sql');
    for (const file of ['schema.sql','d1-migrations/0124_promotion_verification.sql']) {
        const db=new DatabaseSync(':memory:');
        assert.throws(()=>db.exec(gate));
        db.exec(read(file));
        db.exec(gate);
        db.close();
    }
});

const poll=sync+'?task=poll';
const background=app=>app.post(poll,{},{as:'anonymous',bearer});
test('collector schedules checks without any board request, coalesces manually requested work and survives restart',async()=>{
    const app=await appWithSync();
    assert.equal((await app.post(poll,{})).status,403);
    const first=(await background(app)).body;
    assert.equal(first.trigger,'scheduled');
    assert.ok(first.requestId);
    assert.equal((await background(app)).body.requestId,null);
    const joined=(await app.post(verify,{})).body;
    assert.equal(joined.state,'running');
    assert.equal(joined.trigger,'scheduled');
    assert.equal(joined.background,true);
    assert.equal(joined.nextAt,joined.requestedAt+240000);
    assert.equal((await app.post(sync,observed(),collector(first.requestId))).status,200);
    assert.equal((await background(app)).body.requestId,null);
    // A restarted collector relies on the same stored deadline.
    app.exec('UPDATE promotion_verification SET requested_ms=requested_ms-240001');
    const second=(await background(app)).body;
    assert.equal(second.trigger,'scheduled');
    assert.notEqual(second.requestId,first.requestId);
    assert.equal((await background(app)).body.requestId,null);
    assert.equal((await app.post(sync,observed(),collector(first.requestId))).status,409);
    assert.equal((await app.post(sync+'?task=failed',{},collector(second.requestId))).status,200);
    assert.equal((await background(app)).body.requestId,null);
    app.exec('UPDATE promotion_verification SET requested_ms=requested_ms-46000');
    assert.equal((await app.post(verify,{})).body.state,'queued');
    const manual=(await background(app)).body;
    assert.equal(manual.trigger,'manual');
    assert.ok(manual.requestId);
    assert.equal((await background(app)).body.requestId,null);
    assert.equal((await app.post(sync+'?task=failed',{},collector(manual.requestId))).status,200);
    const board=(await app.get(route)).body;
    assert.equal(board.verification.state,'failed');
    assert.equal(board.flows[0].metrics.spent,0);
});

test('stale background heartbeats, late results and Beijing date changes are explicit',async()=>{
    const app=await appWithSync();
    assert.equal((await app.get(route)).body.verification,null);
    const first=(await background(app)).body;
    assert.equal((await app.post(sync,observed(),collector(first.requestId))).status,200);
    app.exec('UPDATE promotion_verification SET requested_ms=requested_ms-120000,last_poll_ms=last_poll_ms-95000');
    const offline=(await app.get(route)).body.verification;
    assert.equal(offline.background,false);
    assert.equal(offline.nextAt,null);
    assert.equal((await background(app)).body.requestId,null);
    assert.equal((await app.get(route)).body.verification.background,true);
    app.exec('UPDATE promotion_verification SET business_date=?',addDays(shopDate(),-1));
    assert.equal((await app.get(route)).body.verification,null);
    const fresh=(await background(app)).body;
    assert.equal(fresh.trigger,'scheduled');
    assert.notEqual(fresh.requestId,first.requestId);
    assert.equal((await app.post(sync+'?task=failed',{},collector(first.requestId))).status,409);
});

test('long reads count as a heartbeat on both success and failure',async()=>{
    for (const failed of [false,true]) {
        const app=await appWithSync();
        const job=(await background(app)).body;
        app.exec('UPDATE promotion_verification SET requested_ms=requested_ms-110000,last_poll_ms=last_poll_ms-110000');
        assert.equal((await app.get(route)).body.verification.background,true);
        const result=await app.post(failed?sync+'?task=failed':sync,failed?{}:observed(),collector(job.requestId));
        assert.equal(result.status,200);
        const task=(await app.get(route)).body.verification;
        assert.equal(task.state,failed?'failed':'verified');
        assert.equal(task.background,true);
    }
});

test('round-trips slot amounts and only accepts complete, historical, plan-specific advertising series',async()=>{
    const app=await appWithSync(),s=sample();
    const plan=structuredClone(rows);
    plan.fast={fen:1000,windows:[{start:'11:00',end:'13:00',fen:999}]};
    const input={day:s.day,version:'new',rows:plan};
    const saved=await app.post(route,input);
    assert.equal(saved.status,200);
    input.version=saved.body.version;
    plan.fast.windows[0].fen=1001;
    assert.equal((await app.post(route,input)).status,400);
    const channel={clicks:Array(24).fill(2),spent:Array(24).fill(521)};
    const row={day:addDays(s.day,-1),fast:channel,standard:structuredClone(channel)};
    s.hourly.ads=[row];
    for(const change of [
        ads=>ads.push(row), ads=>ads[0].day=s.day, ads=>ads[0].fast.clicks.pop(),
        ads=>ads[0].standard.spent[20]=-5, ads=>ads[0].fast.clicks[10]=0,
        ads=>delete ads[0].standard, ads=>ads[0].fast.spent[0]=null,
    ]){
        const copy=structuredClone(s);
        change(copy.hourly.ads);
        assert.equal((await app.post(sync,copy,{bearer})).status,400);
    }
    row.fast.privateId='must not propagate';
    assert.equal((await app.post(sync,s,{bearer})).status,200);
    const board=(await app.get(route)).body.plan;
    assert.equal(board.rows.fast.windows[0].fen,999);
    assert.equal(board.hourly.ads[0].fast.privateId,undefined);
    assert.equal(board.hourly.ads[0].standard.spent[21],521);
});

test('both plans preserve intent counts, including actual zeros, without inventing missing counts',async()=>{
    const app=await appWithSync(), body=sample();
    const fast={address:5,calls:2,deals:22,favorites:7}, standard={address:0,calls:0,deals:2,favorites:0};
    body.flows[0].metrics=fast;
    body.flows[1].metrics=standard;
    assert.equal((await app.post(sync,body,{as:'anonymous',bearer})).status,200);
    const {flows}= (await app.get(route)).body;
    assert.deepEqual(flows[0].metrics,fast);
    assert.deepEqual(flows[1].metrics,standard);
    assert.deepEqual(flows.map(f=>f.id),['fast','standard']);
    body.flows[0].metrics.favorites=-1;
    assert.equal((await app.post(sync,body,{as:'anonymous',bearer})).status,400);
    delete body.flows[0].metrics.favorites;
    body.flows[0].metrics.address=-1;
    assert.equal((await app.post(sync,body,{as:'anonymous',bearer})).status,400);
});

test('single-plan days stay separate, validated, redacted and disjoint from full reports',async()=>{
    const app=await appWithSync(),s=sample();
    const fast={clicks:Array(24).fill(1),spent:Array(24).fill(210),privateId:'omit'};
    const row={day:addDays(s.day,-2),fast,standard:null};
    s.hourly.partialAds=[row];
    for(const change of [
        h=>h.ads=[{...row,standard:fast}],h=>h.partialAds.push(row),
        h=>h.partialAds[0].standard=fast,h=>delete h.partialAds[0].standard,
        h=>h.partialAds[0].fast=null,h=>h.partialAds[0].fast.spent.pop(),
        h=>h.partialAds[0].day=s.day,
    ]){
        const copy=structuredClone(s);
        change(copy.hourly);
        assert.equal((await app.post(sync,copy,{bearer})).status,400);
    }
    assert.equal((await app.post(sync,s,{bearer})).status,200);
    const {hourly}=(await app.get(route)).body.plan;
    assert.equal(hourly.ads,undefined);
    assert.equal(hourly.partialAds[0].standard,null);
    assert.equal(hourly.partialAds[0].fast.spent[23],210);
    assert.equal(hourly.partialAds[0].fast.privateId,undefined);
});

test('a smaller verification retains measured shop hours and daily UV, and corrects by date',async()=>{
    const app=await appWithSync(), body=sample(), day=addDays(body.day,-7);
    const send=async()=>assert.equal((await app.post(sync,body,{as:'anonymous',bearer})).status,200);
    const observed={day,visit:Array(24).fill(3),buy:Array(24).fill(0)};
    body.hourly.samples=[observed];
    body.hourly.daily=[{day,visit:67,buy:0}];
    await send();
    body.capturedAt+=1;
    body.hourly.samples=[];
    body.hourly.daily=[{day:addDays(body.day,-1),visit:73,buy:5}];
    await send();
    const first=(await app.get(route)).body.plan.hourly;
    assert.deepEqual(first.samples,[observed]);
    assert.equal(first.daily.length,2);
    body.capturedAt+=1;
    body.hourly.samples=[{...observed,buy:Array(24).fill(1)}];
    await send();
    assert.deepEqual((await app.get(route)).body.plan.hourly.samples,body.hourly.samples);
});

test('traffic merges stay bounded at 90 days, preserve new readings and skip expired history',async()=>{
    const app=await appWithSync(), body=sample();
    const submit=()=>app.post(sync,body,{as:'anonymous',bearer});
    const dates=Array.from({length:90},(_,i)=>addDays(body.day,-1-i));
    const daily=dates.map((day,i)=>({day,visit:i,buy:0}));
    const samples=dates.map((day,i)=>({day,visit:Array(24).fill(i),buy:Array(24).fill(0)}));
    body.hourly.daily=[...daily.slice(1),{day:addDays(body.day,-91),visit:9,buy:0}];
    body.hourly.samples=samples.slice(1);
    assert.equal((await submit()).status,200);
    body.capturedAt++;
    body.hourly.daily=daily.slice(0,45);
    body.hourly.samples=samples.slice(0,45);
    body.hourly.samples[3].visit[0]=125;
    app.env.DB.reset();
    assert.equal((await submit()).status,200);
    assert.doesNotMatch(app.env.DB.statements.join(' '),/json_each/i);
    const merged=(await app.get(route)).body.plan.hourly;
    assert.deepEqual(merged.daily,daily);
    assert.deepEqual(merged.samples,samples);
});

test('an intervening import cannot be lost between reading history and saving a verification',async()=>{
    const app=await appWithSync(), body=observed();
    await app.post(verify,{});
    const id=(await app.post(claim,{},{bearer})).body.requestId;
    const db=app.env.DB, batch=db.batch.bind(db);
    const concurrent={...body,hourly:{...body.hourly,daily:[{day:addDays(body.day,-1),visit:17,buy:2}]}};
    body.capturedAt+=100;
    db.batch=async statements=>{
        db.batch=batch;
        app.exec('INSERT INTO daily_operations_source VALUES(1,?,?)',concurrent.capturedAt,JSON.stringify(concurrent));
        return batch(statements);
    };
    assert.equal((await app.post(sync,body,collector(id))).status,409);
    assert.equal(app.row('SELECT state FROM promotion_verification').state,'running');
    assert.equal((await app.post(sync,body,collector(id))).status,200);
    assert.deepEqual((await app.get(route)).body.plan.hourly.daily,concurrent.hourly.daily);
});

const archivePath = sync + '?task=ad-history';
const historyPath = route + '?adHistory=all';
const adDay = (day,n=1) => {
    const series = {clicks:Array(24).fill(n),spent:Array(24).fill(n*125)};
    return {day,fast:series,standard:series};
};

test('collector backfill is isolated, immutable by plan and accessible only to the owner',async()=>{
    const app=appWithSync(), day=addDays(shopDate(),-222);
    const input={partialAds:[{...adDay(day),standard:null}]};
    const send=body=>app.post(archivePath,body,{bearer});
    assert.equal((await app.post(archivePath,input)).status,403);
    assert.equal((await app.get(historyPath,{as:'anonymous',bearer})).status,401);
    assert.equal((await app.post(archivePath,input,{bearer,headers:{'X-Verification-Id':'invalid'}})).status,400);
    assert.deepEqual((await send(input)).body,{added:1,matched:0,conflicts:[]});
    assert.equal((await app.get(historyPath)).body.partialAds[0].standard,null);
    assert.deepEqual((await send(input)).body,{added:0,matched:1,conflicts:[]});
    assert.deepEqual((await send({ads:[adDay(day,2)]})).body,
        {added:1,matched:0,conflicts:[{day,channel:'fast'}]});
    const stored=(await app.get(historyPath)).body;
    assert.equal(stored.partialAds,undefined);
    assert.deepEqual(stored.ads,[{day,fast:adDay(day).fast,standard:adDay(day,2).standard}]);
    for (const table of ['daily_operations_source','daily_operations_drafts','promotion_verification','promotion_commands']) {
        assert.equal(app.row('SELECT count(*) AS n FROM '+table).n,0);
    }
});

test('90 days per upload, unlimited archive, compact board, no fake zero or stale import',async()=>{
    const app=appWithSync(), body=sample(), send=data=>app.post(archivePath,data,{bearer});
    const days=Array.from({length:270},(_,i)=>adDay(addDays(body.day,-270+i)));
    for(const data of [{},{ads:days.slice(0,91)},{ads:[days[0],days[0]]},
        {ads:[adDay(body.day)]},{ads:[days[0]],flows:[]},{ads:[days[0],{...days[1],fast:null}]}]){
        assert.equal((await send(data)).status,400);
    }
    assert.equal(app.row('SELECT count(*) AS n FROM promotion_ad_history').n,0);
    for(let i=0;i<269;i+=90){
        const batch=days.slice(i,Math.min(i+90,269));
        assert.equal((await send({ads:batch})).body.added,batch.length*2);
    }
    body.hourly.ads=[days.at(-1)];
    assert.equal((await app.post(sync,body,{bearer})).status,200);
    body.hourly.ads=[adDay(addDays(body.day,-500))];
    assert.equal((await app.post(sync,body,{bearer})).status,409);
    body.capturedAt++;
    delete body.hourly.ads;
    assert.equal((await app.post(sync,body,{bearer})).status,200);
    assert.deepEqual((await app.get(historyPath)).body.ads,days);
    assert.deepEqual((await app.get(route)).body.plan.hourly.ads,days.slice(-90));
    const copy=app.row('SELECT payload FROM daily_operations_source');
    assert.equal((await send({ads:[days[0]]})).body.matched,2);
    assert.deepEqual(app.row('SELECT payload FROM daily_operations_source'),copy);
});

test('a verified order series may complete a matching archived plan once, with no loss on legacy replay',async()=>{
    const app=appWithSync(), day=addDays(shopDate(),-2);
    const send=fast=>app.post(archivePath,{partialAds:[{day,fast,standard:null}]},{bearer});
    const base=adDay(day).fast;
    const rich={...base,dealOrders:Array(24).fill(2)};
    assert.equal((await send(base)).body.added,1);
    assert.equal((await send({...rich,dealOrders:[1]})).status,400);
    assert.equal((await send({...rich,dealOrders:Array(24).fill(-1)})).status,400);
    assert.equal((await send({...rich,spent:Array(24).fill(10)})).body.conflicts.length,1);
    assert.equal((await send(rich)).body.added,1);
    assert.equal((await send(base)).body.matched,1);
    assert.equal((await send({...rich,dealOrders:Array(24).fill(0)})).body.conflicts.length,1);
    const read=await app.get(route+'?day='+shopDate());
    assert.deepEqual(read.body.hourly.partialAds[0].fast,rich);
});
