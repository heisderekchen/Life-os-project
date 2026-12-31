import test from 'node:test';
import assert from 'node:assert/strict';
import {promotionHours} from '../scripts/promotion-hours.mjs';

test('reconcile every page before zero filling absent hours and excluding unrelated campaigns',()=>{
  const report={dates:['2026-12-31','2027-01-01'],total:[12,3456]};
  const pages=[
    {...report,page:1,more:true,rows:[['01-01','10:00~11:00','fast',5,1500],['01-01','11:00~12:00','other',6,1700]]},
    {...report,page:2,more:false,rows:[['12-31','23:00~24:00','standard',1,256]]}
  ];
  const days=promotionHours(pages);
  assert.equal(days[0].day,'2026-12-31');
  assert.equal(days[0].standard.spent[23],256);
  assert.equal(days[1].fast.clicks[10],5);
  assert.equal(days[1].fast.clicks[11],0);
  assert.equal(days[1].standard,null);
  assert.equal(days[0].fast,null);
  for(const change of [
    rows=>rows.pop(),rows=>rows[1].rows[0][4]++,rows=>rows[1].page=1,
    rows=>rows[0].rows.push(['01-01','10:00~11:00','fast',0,0]),
    rows=>rows[1].rows[0][1]='24:00~25:00',rows=>rows[0].rows[0][0]='12-30'
  ]){
    const copy=structuredClone(pages);
    change(copy);
    assert.throws(()=>promotionHours(copy));
  }
});

test('deal orders include delayed purchases, reconcile unrelated rows and never infer an absent column',()=>{
  const page={dates:['2026-12-28','2026-12-28'],page:1,more:false,total:[3,750,4],
    rows:[['12-28','22:00~23:00','fast',0,0,1],['12-28','12:00~13:00','standard',2,500,1],
          ['12-28','13:00~14:00','other',1,250,2]]};
  const [row]=promotionHours([page]);
  assert.equal(row.fast.dealOrders[22],1);
  assert.equal(row.standard.dealOrders[13],0);
  assert.throws(()=>promotionHours([{...page,total:[3,750,3]}]));
  page.rows[0].pop();
  assert.throws(()=>promotionHours([page]));
  assert.equal(promotionHours([{...page,total:[3,750]}])[0].fast.dealOrders,undefined);
});
