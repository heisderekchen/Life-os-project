import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {createApp, shopDate, addDays} from './helpers/harness.mjs';
import {saveRedemptions, startRedemptions} from '../src/redemptions.mjs';

const code=readFileSync(new URL('../public/daily-operations.js',import.meta.url),'utf8');
const pick=vm.runInNewContext(code.slice(code.indexOf('function trafficReference'),code.indexOf('const beijingDay'))+'\ntrafficReference');
const row=(day,n)=>({day,redeem:Array.from({length:24},(_,i)=>i===15?n:0)});

test('redemption-only weekdays keep zeros, omit gaps, and weight by the original dates',()=>{
    const data={asOf:'2026-12-25',samples:[],daily:[{day:'2026-12-19',visit:70,buy:10}],
        redemptions:[row('2026-12-19',6),row('2026-12-05',0),row('2026-11-28',2),row('2026-12-18',90)]};
    const same=method=>pick(data,'2026-12-26','same',4,method,true);
    const r=same('avg');
    assert.equal(r.redemptions.length,3);
    assert.equal(r.history.redeem[15],8/3);
    assert.equal(r.history.visit,null);
    assert.equal(r.detailSummary.visit,70);
    assert.equal(r.history.redeem[14],0);
    assert.equal(same('weighted').detailSummary.redeem,26/7);
    assert.equal(same('total').summary.redeem,8);
    assert.equal(pick(data,'2026-12-27','same',4,'avg').history.redeem,null);
    assert.equal(pick(data,'2026-12-26','group',14,'total').detailSummary.redeem,6);
});

test('official profiles align by last day, visit estimates never supply redemption observations',()=>{
    const values=Array(24).fill(3);
    const data={asOf:'2026-12-25',samples:[],daily:[{day:'2026-12-23',visit:100,buy:12}],
        profiles:[{size:7,last:'2026-12-22',visit:values,buy:values}],
        redemptions:[row('2026-12-24',8),row('2026-12-22',2)]};
    assert.equal(pick(data,data.asOf,'official',7,'avg').history.redeem[15],2);
    const recent=pick(data,data.asOf,'recent',5,'avg',true);
    assert.equal(recent.estimated,1);
    assert.equal(recent.history.redeem[15],5);
    assert.equal(recent.detailSummary.redeem,5);
});

test('atomic independent snapshot rejects bad data and survives collector sync and corrections',async()=>{
    const token=crypto.randomUUID(), app=createApp({env:{DAILY_OPERATIONS_SYNC_TOKEN:token}});
    const today=shopDate(), day=addDays(today,-1), observed=row(day,5);
    const route='/api/daily-operations';
    const save=(redemptions,asOf=today)=>saveRedemptions(app.env.DB,{asOf,redemptions},today);
    save([{...observed,privateField:'not stored'}]);
    for(const bad of [[],[observed,observed],[row(today,2)],[row('2026-02-30',3)],[row(day,-1)],[{day,redeem:[1]}]])
        assert.throws(()=>save(bad));
    assert.throws(()=>save([observed],day));
    assert.deepEqual((await app.get(route)).body.plan.hourly.redemptions,[observed]);
    const source={day:today,capturedAt:Date.now(),hourly:{asOf:today,samples:[],daily:[],profiles:[],redemptions:[row(day,777)]},
        flows:['fast','standard'].map(id=>({id,state:'待执行',step:0,passed:[],last:'暂无',evidence:[],issue:'等待核验',action:'等待读数',source:'平台',metrics:{clicks:0,spent:null}}))};
    assert.equal((await app.post(route+'/sync',source,{bearer:token})).status,200);
    assert.deepEqual((await app.get(route+'?day='+today)).body.hourly.redemptions,[observed]);
    save([row(day,0)]);
    assert.deepEqual((await app.get(route)).body.plan.hourly.redemptions,[row(day,0)]);
});

test('background refresh is credential-scoped, only fetches the fixed feed, stops cleanly',async t=>{
    const app=createApp(), today=shopDate(), key=crypto.randomUUID();
    const feed={asOf:today,redemptions:[row(addDays(today,-1),3)]};
    const env={DB:app.env.DB,reservedKeys:['x'.repeat(36)]};
    const calls=[];
    const read=async (url,options)=>{calls.push([url,options]);return Response.json(feed)};
    for(const token of ['', 'short',env.reservedKeys[0]])startRedemptions(env,token,shopDate,read)();
    assert.equal(calls.length,0);
    const stop=startRedemptions(env,key,shopDate,read);
    t.after(stop);
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(calls.length,1);
    const [[url,opts]]=calls;
    assert.equal(url,'https://happyspa.dev/api/reports/promotion-redemptions');
    assert.equal(opts.headers.authorization,'Bearer '+key);
    assert.equal(opts.redirect,'error');
    assert.deepEqual((await app.get('/api/daily-operations')).body.plan.hourly.redemptions,feed.redemptions);
});
