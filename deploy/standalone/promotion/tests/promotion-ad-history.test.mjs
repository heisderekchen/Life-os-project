import {mergeAds} from '../scripts/promotion-ad-history.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

const series=n=>({clicks:Array(24).fill(n),spent:Array(24).fill(n*100)});
const shift=(day,i)=>new Date(Date.parse(day)+i*86400000).toISOString().slice(0,10);
const first='2026-12-30';
const row={day:shift(first,-1),fast:series(1),standard:null};
test('cross-year, replay, rolling retention and isolated shop metrics',()=>{
  let h={ads:[],daily:[{x:1}],samples:[{mock:true}]};
  for(let n=0;n<400;n++) {
    const today=shift(first,n);
    const r={...row,day:shift(today,-1),standard:series(0)};
    const a=mergeAds(h,[r],today);
    assert.equal(a.added,2);assert.equal(a.conflicts.length,0);
    const b=mergeAds(a.history,[r],today);
    assert.equal(b.matched,2);assert.equal(b.added,0);assert.deepEqual(a.history,b.history);
    h=b.history;assert.equal(h.ads.length,Math.min(n+1,90));
    assert.equal(h.ads.at(-1).day,r.day);
    assert.deepEqual(h.samples,[{mock:true}]);assert.deepEqual(h.daily,[{x:1}]);
  }
});
test('merge missing plan, report conflicts without overwriting, keep real zero',()=>{
  const h=mergeAds({},[row],first).history;
  assert.equal(h.partialAds[0].standard,null);
  const x=mergeAds(h,[{...row,fast:series(2),standard:series(0)}],first);
  assert.deepEqual(x.conflicts,[{day:row.day,channel:'fast'}]);
  assert.deepEqual(x.history.ads,[{...row,standard:series(0)}]);
  assert.deepEqual(h.partialAds,[row]);
});
test('reject incomplete, duplicate, future, negative and orphan cost records before writing',()=>{
 const h={ads:[],partialAds:[]};
 for(const r of [[row,row],[{...row,day:first}],[{...row,day:'2026-02-30'}],[{...row,fast:series(-1)}],[{...row,fast:{...series(1),clicks:[1]}}],[{...row,fast:{...series(0),spent:series(1).spent}}],[{...row,fast:null}]]){
  assert.throws(()=>mergeAds(h,r,first));assert.deepEqual(h,{ads:[],partialAds:[]});
 }
});
test('keep sparse new campaigns and fill only missing orders when counts match',()=>{
 const fast={...series(1),dealOrders:Array(24).fill(0)};
 const spa={...series(2),dealOrders:Array(24).fill(1)};
 const newDay={day:shift(first,-2),fast:null,standard:null,spa};
 const a=mergeAds({partialAds:[row]},[newDay,{...row,fast}],first);
 assert.equal(a.added,2);
 assert.deepEqual(a.history.partialAds,[newDay,{...row,fast}]);
 const b=mergeAds(a.history,[row,{...newDay,spa:fast}],first);
 assert.deepEqual(b.conflicts,[{day:newDay.day,channel:'spa'}]);
 assert.deepEqual(b.history,a.history);
 assert.throws(()=>mergeAds({},[{...newDay,spa:{...spa,dealOrders:[0]}}],first));
});
