import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

test('Get2Work date selection, same-weekday samples, weighting, zero vs missing and expiry',()=>{
    const code=readFileSync(new URL('../public/daily-operations.js',import.meta.url),'utf8');
    const pick=vm.runInNewContext(code.slice(code.indexOf('function trafficReference'),code.indexOf('const beijingDay'))+'\ntrafficReference');
    const row=(day,x)=>({day,visit:Array(24).fill(x),buy:Array(24).fill(x/2)});
    const day='2026-12-22';
    const data={asOf:day,samples:[row('2026-12-15',4),row('2026-12-08',8),row('2026-12-21',10),row('2026-12-19',6),row('2026-12-22',1000)],
     daily:[{day:'2026-12-21',visit:100,buy:10},{day:'2026-12-20',visit:48,buy:0},{day:'2026-12-17',visit:24,buy:24}],
     profiles:[{size:7,first:'2026-12-14',last:'2026-12-20',...row(null,21)}]};
    const original=JSON.stringify(data);
    let r=pick(data,day,'same',4,'avg');
    assert.equal(r.dates.join(','),'2026-12-15,2026-12-08,2026-12-01,2026-11-24');
    assert.equal(r.history.visit[0],6);
    assert.equal(r.history.buy[0],3);
    assert.equal(r.summary.visit,null);
    const noTuesday={...data,samples:[row('2026-12-14',50),{...row('2026-12-15',2),buy:[0]}],
     daily:[{day:'2026-12-15',visit:92,buy:11}]};
    r=pick(noTuesday,day,'same',4,'avg',true);
    assert.equal(r.history.visit,null);
    assert.equal(r.summary.buy,null);
    assert.equal(r.detailSummary.buy,11);
    assert.equal(r.estimated,0);
    assert.equal(r.canEstimate,false);
    const tue=data.samples.slice(0,2).map(x=>({...x,visit:[...x.visit],buy:[...x.buy]}));
    tue[0].visit[14]=0;tue[0].buy[14]=0;
    r=pick({...data,samples:tue},day,'same',4,'avg');
    assert.equal(r.history.visit[14],4);assert.equal(r.history.buy[14],2);
    assert.equal(r.history.visit[15],6);assert.equal(r.history.buy[15],3);
    r=pick(data,'2026-12-26','group',14,'avg');
    assert.equal(r.dates.length,4);assert.equal(r.history.visit[3],6);
    assert.equal(r.summary.buy,0);
    assert.equal(pick(data,day,'group',14,'avg').dates.length,10);
    r=pick(data,day,'recent',5,'avg');
    assert.equal(r.history.visit[1],8);assert.equal(r.measured,2);
    assert.equal(r.estimated,0);assert.equal(r.summary.visit,172/3);
    assert.equal(pick(data,day,'recent',10,'total').history.visit[1],20);
    assert.equal(pick(data,day,'recent',5,'weighted').history.visit[1],(10*5+6*3)/8);
    r=pick(data,day,'recent',5,'avg',true);
    assert.equal(r.estimated,2);assert.equal(r.history.visit[1],(10+6+2+1)/4);
    assert.equal(r.history.buy[1],(5+3+0+1)/4);
    assert.equal(pick(data,day,'official',7,'avg').history.visit[1],3);
    assert.equal(pick(data,day,'official',30,'avg').history.visit,null);
    assert.equal(pick({...data,asOf:'2026-12-24'},day,'official',7,'avg').history.visit,null);
    assert.equal(pick(data,'2026-12-23','same',4,'avg').history.visit,null);
    assert.equal(JSON.stringify(data),original);
});

test('historical clicks and CPC use overlapping minutes, scoped dates, weighted spend and zero-safe denominators',()=>{
    const code=readFileSync(new URL('../public/daily-operations.js',import.meta.url),'utf8');
    const pick=vm.runInNewContext(code.slice(code.indexOf('function adReference'),code.indexOf('const beijingDay'))+'\nadReference');
    const series=(clicks,spent)=>({clicks:[100,clicks,0,900],spent:[999,spent,0,9000]});
    const rows=[{day:'a',fast:series(1,200),standard:series(0,0)},{day:'b',fast:series(3,400),standard:series(1,12)}];
    const window={a:60,b:180};
    const total=pick(rows,['a','b'],'total','fast');
    assert.deepEqual({...total.stats(window)},{clicks:4,spent:600,cpc:150,estimated:false});
    assert.equal(pick(rows,['a','b'],'total').stats(window).clicks,5);
    assert.equal(pick(rows,['a','b'],'total').stats(window).cpc,122);
    assert.equal(total.stats({a:120,b:180}).cpc,null);
    assert.equal(total.stats({a:120,b:180}).clicks,0);
    assert.equal(total.stats({a:120,b:120}),null);
    assert.equal(total.stats({a:80,b:60}),null);
    assert.deepEqual({...total.stats({a:40,b:181})},{
        clicks:(200*20+4*60+1800)/60,spent:(1998*20+600*60+18000)/60,
        cpc:Math.round(93960/6040),estimated:true
    });
    assert.equal(pick(rows,['a','b','c'],'avg','fast').stats(window).clicks,2);
    assert.equal(pick(rows,['a','b'],'weighted','fast').stats(window).cpc,160);
    assert.equal(pick(rows,['b'],'total','standard').stats(window).cpc,12);
    assert.equal(pick(rows,['c'],'total','standard').stats(window),null);
});

test('fast uses actual spend while standard uses CPC, including zero and absent observations',()=>{
    const code=readFileSync(new URL('../public/daily-operations.js',import.meta.url),'utf8');
    const {adReference,planMetric}=vm.runInNewContext(code.slice(code.indexOf('function adReference'),code.indexOf('const beijingDay'))+'\n({adReference,planMetric})');
    const rows=[{day:'a',fast:{clicks:[23,0],spent:[9017,0]},standard:{clicks:[3,0],spent:[747,0]}},
        {day:'b',fast:{clicks:[1,0],spent:[201,0]},standard:{clicks:[1,0],spent:[301,0]}}];
    function value(plan,method,dates,w={a:0,b:60}) {
        return planMetric(plan,adReference(rows,dates,method,plan).stats(w));
    }
    assert.equal(value('fast','total',['a']),9017);
    assert.equal(value('fast','total',['a','b']),9218);
    assert.equal(value('fast','avg',['a','b']),4609);
    assert.equal(value('fast','weighted',['a','b']),(9017*2+201)/3);
    assert.equal(value('standard','total',['a','b']),262);
    assert.equal(value('standard','weighted',['a','b']),Math.round((747*2+301)/7));
    assert.equal(value('fast','total',['a'],{a:60,b:120}),0);
    assert.equal(value('standard','total',['a'],{a:60,b:120}),null);
    for(const key of ['fast','standard']){
        assert.equal(value(key,'total',['c']),undefined);
        assert.equal(value(key,'total',['a'],{a:5,b:59}),key==='fast'?9017*54/60:249);
    }
});

test('minute estimates share hourly totals and use the ratio of weighted spend to clicks',()=>{
    const code=readFileSync(new URL('../public/daily-operations.js',import.meta.url),'utf8');
    const pick=vm.runInNewContext(code.slice(code.indexOf('function adReference'),code.indexOf('const beijingDay'))+'\nadReference');
    const series={clicks:Array(24).fill(0),spent:Array(24).fill(0)};
    series.clicks.splice(16,3,6,2,5);
    series.spent.splice(16,3,1200,800,1301);
    series.clicks[23]=1;
    series.spent[23]=101;
    const rows=[{day:'a',fast:series,standard:series}];
    const {stats}=pick(rows,['a','missing'],'avg','fast');
    const slot={a:16*60+4,b:17*60+45};
    assert.deepEqual({...stats(slot)},{clicks:7.1,spent:1720,cpc:242,estimated:true});
    assert.equal(pick(rows,['a'],'weighted','standard').stats(slot).cpc,242);
    assert.deepEqual({...stats({a:1095,b:1125})},{clicks:2.5,spent:650.5,cpc:260,estimated:true});
    assert.equal(stats({a:1080,b:1095}).spent+stats({a:1095,b:1140}).spent,1301);
    assert.deepEqual({...stats({a:1410,b:1440})},{clicks:0.5,spent:50.5,cpc:101,estimated:true});
    assert.deepEqual({...stats({a:0,b:1440})},{clicks:14,spent:3402,cpc:243,estimated:false});
});

test('each plan has its own denominator and absent reports never count as zero',()=>{
    const code=readFileSync(new URL('../public/daily-operations.js',import.meta.url),'utf8');
    const {adReference,adRows}=vm.runInNewContext(code.slice(code.indexOf('function adReference'),code.indexOf('const beijingDay'))+'\n({adReference,adRows})');
    const series=n=>({clicks:Array(24).fill(n),spent:Array(24).fill(n*250)});
    const rows=adRows({ads:[{day:'a',fast:series(2),standard:series(4)}],
      partialAds:[{day:'b',fast:series(0),standard:null},{day:'c',fast:series(7),standard:null}]});
    const hour={a:0,b:60};
    const fast=adReference(rows,['a','b','c'],'avg','fast');
    assert.equal(fast.count,3);
    assert.equal(fast.stats(hour).spent,750);
    const standard=adReference(rows,['a','b','c'],'avg','standard');
    assert.equal(standard.count,1);
    assert.equal(standard.stats(hour).clicks,4);
    assert.equal(adReference(rows,['b','c'],'avg','standard').stats(hour),null);
    assert.equal(adReference(rows,['b'],'total').stats(hour),null);
});

test('four Wednesday daily totals stay available without inventing hourly visitors',()=>{
    const code=readFileSync(new URL('../public/daily-operations.js',import.meta.url),'utf8');
    const pick=vm.runInNewContext(code.slice(code.indexOf('function trafficReference'),code.indexOf('const beijingDay'))+'\ntrafficReference');
    const asOf='2026-12-23';
    const daily=['11-25','12-02','12-09','12-16'].map((d,i)=>({day:'2026-'+d,visit:[67,61,68,79][i],buy:[5,6,10,7][i]}));
    for(const method of ['avg','total']){
        const result=pick({asOf,daily,samples:[]},asOf,'same',4,method,true);
        assert.equal(result.dailyCount,4);
        assert.equal(result.detailSummary.visit,method==='total'?275:68.75);
        assert.equal(result.detailSummary.buy,method==='total'?28:7);
        assert.equal(result.history.visit,null);
        assert.equal(result.estimated,0);
    }
});

test('orders per 100 yuan use matched plan, dates, minute weights and actual spend',()=>{
    const code=readFileSync(new URL('../public/daily-operations.js',import.meta.url),'utf8');
    const pick=vm.runInNewContext(code.slice(code.indexOf('function adReference'),code.indexOf('const beijingDay'))+'\nadReference');
    const data=(n,fen)=>({clicks:[1,1,0],spent:[fen,1000,0],dealOrders:[n,0,1]});
    const rows=[{day:'a',fast:data(2,3000),standard:data(1,1000)},{day:'b',fast:data(0,1000),standard:null}];
    const rate=(method,plan='fast',a=0,b=60)=>pick(rows,['a','b'],method,plan).stats({a,b}).ordersPer100;
    assert.equal(rate('avg'),5);
    assert.equal(rate('total'),5);
    assert.equal(rate('weighted'),40000/7000);
    assert.equal(rate('avg','standard'),10);
    assert.equal(rate('total','fast',30,120),2.5);
    assert.equal(rate('avg','fast',60,120),0);
    assert.equal(rate('avg','fast',120,180),undefined);
    delete rows[1].fast.dealOrders;
    assert.equal(rate('avg'),undefined);
});
