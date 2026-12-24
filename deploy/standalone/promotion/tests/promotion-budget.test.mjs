import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const code = readFileSync(
  new URL('../public/daily-operations.js', import.meta.url),
  'utf8',
);
const rawCalc = vm.runInNewContext(code.slice(code.indexOf('function promotionBudget('), code.indexOf('const confirmPlan=')) + '\npromotionBudget');
const calc = plans => ({...rawCalc(plans)});

test('sums metrics across plans and reports percent as utilization times 100', () => {
  assert.deepEqual(
    calc([{ budget: 6000, spent: 1500, views: 1250, clicks: 31 }]),
    {
      budget: 6000,
      spent: 1500,
      remaining: 4500,
      percent: 25,
      views: 1250,
      clicks: 31,
    },
  );

  assert.deepEqual(
    calc([
      { budget: 6000, spent: 1000, views: 1200, clicks: 30 },
      { budget: 4000, spent: 1500, views: 800, clicks: 20 },
    ]),
    {
      budget: 10000,
      spent: 2500,
      remaining: 7500,
      percent: 25,
      views: 2000,
      clicks: 50,
    },
  );
});

test('keeps zero values and treats zero budget as an unknown percent', () => {
  assert.deepEqual(
    calc([{ budget: 0, spent: 0, views: 0, clicks: 0 }]),
    {
      budget: 0,
      spent: 0,
      remaining: 0,
      percent: null,
      views: 0,
      clicks: 0,
    },
  );
});

test('treats zero spend as a valid zero percent', () => {
  assert.deepEqual(
    calc([{ budget: 10000, spent: 0, views: 400, clicks: 0 }]),
    {
      budget: 10000,
      spent: 0,
      remaining: 10000,
      percent: 0,
      views: 400,
      clicks: 0,
    },
  );
});

test('keeps remaining signed and percent above 100 when over budget', () => {
  assert.deepEqual(
    calc([{ budget: 10000, spent: 12500, views: 1500, clicks: 75 }]),
    {
      budget: 10000,
      spent: 12500,
      remaining: -2500,
      percent: 125,
      views: 1500,
      clicks: 75,
    },
  );
});

test('nulls a missing sum and only the fields that depend on it', () => {
  const plans = [
    { budget: 6000, spent: 1000, views: 1200, clicks: 30 },
    { budget: 4000, spent: 1500, views: 800, clicks: 20 },
  ];
  const totals = {
    budget: 10000,
    spent: 2500,
    remaining: 7500,
    percent: 25,
    views: 2000,
    clicks: 50,
  };
  const cases = [
    {
      field: 'budget',
      expected: { ...totals, budget: null, remaining: null, percent: null },
    },
    {
      field: 'spent',
      expected: { ...totals, spent: null, remaining: null, percent: null },
    },
    {
      field: 'views',
      expected: { ...totals, views: null },
    },
    {
      field: 'clicks',
      expected: { ...totals, clicks: null },
    },
  ];

  for (const { field, expected } of cases) {
    const incompletePlan = { ...plans[0] };
    delete incompletePlan[field];

    assert.deepEqual(
      calc([incompletePlan, plans[1]]),
      expected,
      `missing ${field}`,
    );
  }
});

const configured = vm.runInNewContext(code.slice(code.indexOf('function configuredMetrics('),
  code.indexOf('const confirmPlan=')) + '\nconfiguredMetrics');
test('only saved budgets from the board date count, independent of merchant limits and spend', () => {
  const day='2026-12-22';
  const plan={day,mode:'manual',rows:{fast:{fen:11000},standard:{fen:3000}}};
  const fast={budget:20000,spent:1418}, standard={budget:20000,spent:2703};
  const a=configured(fast,plan,'fast',day), b=configured(standard,plan,'standard',day);
  assert.deepEqual(calc([a,b]),{budget:14000,spent:4121,remaining:9879,percent:100*4121/14000,clicks:null,views:null});
  assert.equal(calc([a]).remaining,9582);
  assert.equal(calc([b]).remaining,297);
  assert.equal(calc([b]).percent,90.1);
  assert.equal(fast.budget,20000);
  assert.equal(configured(fast,plan,'fast','2026-12-23').budget,null);
  assert.equal(configured(fast,{...plan,mode:'auto'},'fast',day).budget,null);
  assert.equal(configured(null,plan,'fast',day).budget,11000);
  plan.rows.fast.fen=0;
  assert.equal(configured(fast,plan,'fast',day).budget,0);
  plan.rows.fast.fen=null;
  assert.equal(configured(fast,plan,'fast',day).budget,null);
});

const monitor = vm.runInNewContext(
  code.slice(code.indexOf('function adReference('),code.indexOf('const beijingDay')) +
  code.slice(code.indexOf('const yuan ='),code.indexOf('let board, draft')) +
  code.slice(code.indexOf('function clickCost('),code.indexOf('const confirmPlan=')) +
  '\n({clickCost,fastChange,futureBudget,sameTimeAverage,standardMonitor})'
);

test('monitor separates new observations from repeated polling, resets and stale readings',()=>{
  const snapshot=(last,clicks,spent,day='2026-12-22')=>({day,flows:[
    {id:'fast',last,metrics:{clicks,spent,status:'推广中'}}
  ]});
  const a=snapshot('16:57:12',32,12006), b=snapshot('16:58:21',33,12782);
  assert.equal(monitor.fastChange(null,a),null);
  b.fastChange=monitor.fastChange(a,b);
  assert.deepEqual({...b.fastChange},{from:'16:57:12',to:'16:58:21',clicks:1,spent:776});
  assert.equal(monitor.fastChange(b,snapshot('16:58:21',33,12782)),b.fastChange);
  assert.equal(monitor.fastChange(b,snapshot('16:58:21',33,12783)),null);
  assert.equal(monitor.fastChange(b,snapshot('16:59:21',32,12800)),null);
  assert.equal(monitor.fastChange(b,snapshot('16:59:21',34,12500)),null);
  assert.equal(monitor.fastChange(b,snapshot('17:04:00',34,13000)),null);
  assert.equal(monitor.fastChange(b,snapshot('16:59:21',34,13000,'2026-12-23')),null);
  assert.equal(monitor.clickCost(monitor.fastChange(b,snapshot('17:00:00',33,12900))),null);
  b.flows[0].state='数据陈旧';
  assert.equal(monitor.fastChange(a,b),null);
});

test('future budget counts only later assigned slots at verification time and never uses the other plan',()=>{
  const slots=[{start:'16:04',fen:5000},{start:'18:15',fen:1500},{start:'19:15',fen:1000},
    {start:'20:15',fen:1000},{start:'21:15'}];
  assert.deepEqual({...monitor.futureBudget(slots,'17:26:45',24)},{count:3,reserved:3500,gap:3476});
  assert.equal(monitor.futureBudget(slots,'18:15:00',2500).gap,0);
  assert.equal(monitor.futureBudget(slots,'18:15:00',-100).gap,2000);
  assert.equal(monitor.futureBudget(slots,'20:15:00',24),null);
  assert.equal(monitor.futureBudget(slots,'暂无',24),null);
  assert.equal(monitor.futureBudget(slots,'17:26:45',null),null);
});

test('prior seven calendar days end at the observed minute and label missing days and estimates',()=>{
  const plan={id:'fast',last:'01:30:00'};
  const data=['2026-12-14','2026-12-15','2026-12-21','2026-12-22'].map(day=>({
    day,fast:{clicks:[2,6,100],spent:[550,1000,40000]},standard:{clicks:[0,4,100],spent:[0,1000,40000]}
  }));
  const line=monitor.sameTimeAverage(data,'2026-12-22',plan);
  assert.match(line,/2\/7 天/);
  assert.match(line,/点击 ≈5</);
  assert.match(line,/消耗 ≈¥10.50/);
  assert.match(monitor.sameTimeAverage(data,'2026-12-22',{...plan,id:'standard'}),/均价 ≈¥2.50/);
  assert.doesNotMatch(monitor.sameTimeAverage(data,'2026-12-22',{...plan,last:'01:00:00'}),/≈/);
  assert.equal(monitor.sameTimeAverage([],'2026-12-22',plan),'');
});

test('platform costs and bids remain separate and unreported splits stay absent',()=>{
  const bids={meituan:250,dianping:230};
  const parts=[{clicks:12,spent:2131},{clicks:0,spent:0}];
  assert.match(monitor.standardMonitor({parts},bids),/美团.*¥1.78.*¥2.50.*点评.*¥0.00.*—.*¥2.30/);
  assert.doesNotMatch(monitor.standardMonitor({},bids),/promo-platforms/);
  assert.equal(monitor.standardMonitor({},null),'');
});

test('a newer plan reading resolves an unknown outcome without confusing stale snapshots or other plans',()=>{
    const notice=code.slice(code.indexOf('function controlNotice()'),code.indexOf('function askControl('));
    const day='2026-12-22',completedAt=Date.parse(day+'T22:33:29+08:00');
    const plan={id:'fast',last:'22:34:13',metrics:{status:'已暂停'}};
    const job={channel:'fast',target:'推广中',state:'unknown',completedAt};
    const board={day,control:{job},capturedAt:completedAt+44000,flows:[plan]};
    const read=vm.runInNewContext(notice+'\ncontrolNotice',{board,specs:{fast:{title:'极速推'}},
        Date:{parse:Date.parse,now:()=>completedAt+45000}});
    assert.match(read(),/22:34 核验已暂停，启动未生效/);
    plan.last='22:33:20';
    assert.match(read(),/待确认/);
    plan.last='22:34:13';
    plan.id='standard';
    assert.match(read(),/待确认/);
    plan.id='fast';
    plan.metrics.status='推广中';
    assert.equal(read(),'');
});

const {promotionDay,planMatches}=vm.runInNewContext(
  code.slice(code.indexOf('function promotionDay'),code.indexOf('function mountProgress'))+
  code.slice(code.indexOf('function planMatches'),code.indexOf('let expectedPlan'))+
  '\n({promotionDay,planMatches})',{yuan:n=>'¥'+(n/100).toFixed(2)});
function schedule(clock) {
  const day='2026-12-23',capturedAt=Date.parse(day+'T'+clock+'+08:00');
  const fast={fen:1500,windows:[{start:'10:15',end:'10:45',fen:500},{start:'13:05',end:'13:55',fen:1000}]};
  const standard={fen:1500,bids:{meituan:350,dianping:360},windows:[{start:'18:15',end:'18:45',fen:1000}]};
  return {day,capturedAt,plan:{mode:'manual',automatic:true,version:'v1',day,rows:{fast,standard}},
    verification:{background:true,state:'verified'},control:{online:true},
    flows:['fast','standard'].map(id=>({id,last:clock,metrics:{status:'已暂停',budget:20000,spent:0}}))};
}

test('Beijing windows show elapsed scheduled minutes, distinct from measured delivery',()=>{
  for(const [clock,elapsed,phase] of [['09:30:00',0,'future'],['10:15:00',0,'current'],
    ['10:44:59',29,'current'],['10:45:00',30,'past'],['12:01:00',30,'past'],['23:59:59',80,'past']]){
    const board=schedule(clock);
    const view=promotionDay(board,board.capturedAt);
    const [fast,standard]=view.lanes;
    assert.equal(view.clock,clock.slice(0,5));
    assert.equal(fast.elapsed,elapsed);
    assert.equal(fast.slots[0].phase,phase);
    assert.equal(fast.issues.includes('时段内仍暂停'),phase==='current');
    assert.equal(standard.balance,500);
    assert.equal(fast.balance,0);
    assert.equal(fast.total,80);
  }
});
test('progress health flags unsaved, mismatched, stale, late and offline states independently',()=>{
  const b=schedule('10:45:00');
  const inspect=(r,offset=0)=>promotionDay(b,b.capturedAt+offset,r);
  b.flows[0].metrics.status='推广中';
  assert.ok(inspect().lanes[0].issues.includes('时段外仍推广中'));
  b.flows[0].last='10:44:55';
  assert.ok(inspect().lanes[0].issues.includes('等待时段切换后核验'));
  b.control={online:false,job:{channel:'fast',state:'failed',target:'推广中'}};
  b.verification.background=false;
  const issues=inspect('mismatch',300000).checks.filter(c=>c.level==='warn').map(c=>c.text).join(',');
  assert.match(issues,/与保存内容不一致.*未收到心跳.*未连接.*状态待核验.*失败/);
  assert.equal(inspect('',86400000).lanes[0].slots.length,0);
  b.plan.mode='auto';
  assert.equal(inspect().saved,false);
});
test('readback compares day, revision, both budgets, every window and bid',()=>{
  const {plan}=schedule('09:30:00');
  assert.equal(planMatches(plan,structuredClone(plan)),true);
  for(const change of [p=>p.day='2026-12-24',p=>p.version='v2',p=>p.rows.fast.fen++,
    p=>p.rows.standard.fen++,p=>p.rows.fast.windows[0].fen++,p=>p.rows.fast.windows[0].start='10:16',
    p=>p.rows.standard.bids.dianping++]){
    const copy=structuredClone(plan);change(copy);
    assert.equal(planMatches(plan,copy),false);
  }
});

test('verification in progress blocks a new start but an active plan can still be paused',()=>{
  const now=Date.now();
  const board={day:new Date(now+28800000).toISOString().slice(0,10),control:{online:true},capturedAt:now};
  const planSwitch=vm.runInNewContext(code.slice(code.indexOf('function planSwitch('),code.indexOf('function controlNotice('))+'\nplanSwitch',
    {board,esc:x=>x,planReadback:'',pendingControl:null,controlling:()=>false,inProgress:()=>true});
  const plan={id:'fast',title:'极速推',last:new Date(now+28800000).toISOString().slice(11,19),
    metrics:{status:'已暂停',spent:0},platformBudget:20000};
  assert.match(planSwitch(plan,1000).button,/正在核验最新记录" disabled/);
  plan.metrics.status='推广中';
  assert.doesNotMatch(planSwitch(plan,1000).button,/disabled/);
});

test('slot cap is measured from the start balance and only applies in managed mode',()=>{
  const b=schedule('10:20:00');
  b.control.runs={fast:{startMs:b.capturedAt-300000,initialFen:350}};
  b.flows[0].metrics.spent=851;
  const fast=()=>promotionDay(b,b.capturedAt).lanes[0];
  assert.equal(fast().used,501);
  assert.equal(fast().capped,true);
  assert.equal(fast().issues.length,0);
  b.flows[0].metrics.status='推广中';
  assert.match(fast().alert,/待确认暂停/);
  b.plan.automatic=false;
  assert.equal(fast().used,null);
  b.flows[0].metrics.status='已暂停';
  assert.equal(fast().issues.length,0);
});

test('both unconfirmed pauses remain visible despite a healthy heartbeat or a more recent job',()=>{
  const board=schedule('10:20:00');
  board.control.scheduler=true;
  board.control.holds={fast:'active',standard:'active'};
  board.control.job={target:'已暂停',channel:'standard',state:'unknown',completedAt:board.capturedAt-600000};
  for(const f of board.flows)f.metrics.status='推广中';
  const checks=promotionDay(board,board.capturedAt).checks;
  assert.equal(checks.filter(c=>c.level==='warn'&&c.text.includes('暂停未生效')).length,2);
  assert.equal(checks.some(c=>c.text.includes('暂无操作记录')),false);
  const notice=code.slice(code.indexOf('function controlNotice()'),code.indexOf('function askControl('));
  const read=vm.runInNewContext(notice+'\ncontrolNotice',{board,specs:{fast:{title:'极速推'},standard:{title:'标准版'}}});
  assert.match(read(),/极速推、标准版.*暂停未生效.*经营宝/);
  board.control.holds={fast:'unconfirmed'};
  assert.match(read(),/极速推.*暂停结果待确认/);
  assert.doesNotMatch(read(),/标准版/);
});
