// EGO read-only extraction. Caller owns page, scheduling, locking, backup and atomic replace.
const check=(ok,code)=>{if(!ok)throw Error('ADS_'+code)};
const shift=(d,n)=>new Date(Date.parse(d)+n*86400000).toISOString().slice(0,10);
const current=()=>new Date(Date.now()+28800000).toISOString().slice(0,10);
const valid=d=>typeof d==='string' && /^\d{4}-\d\d-\d\d$/.test(d) && Number.isFinite(Date.parse(d)) && shift(d,0)===d;
const aliases=['massage_morning','massage_midday','massage_evening','fascia','spa'];
const channels=['fast','standard',...aliases];
const count=n=>Number.isSafeInteger(n)&&n>=0&&n<=99999999;
const zero=()=>({clicks:Array(24).fill(0),spent:Array(24).fill(0)});
const sum=a=>a.reduce((x,y)=>x+y,0);
const equal=(a,b)=>a.length===b.length&&a.every((n,i)=>n===b[i]);
function plan(p){
 if(p===null)return null;
 check(p&&[p.clicks,p.spent].every(a=>Array.isArray(a)&&a.length===24&&Array.from(a).every(count))&&p.spent.every((v,i)=>!v||p.clicks[i]),'SERIES');
 const out={clicks:p.clicks,spent:p.spent};
 if(p.dealOrders!==undefined){
  check(Array.isArray(p.dealOrders)&&p.dealOrders.length===24&&Array.from(p.dealOrders).every(count),'ORDERS');
  out.dealOrders=p.dealOrders;
 }
 return out;
}
export function mergeAds(history,rows,today){
 check(valid(today)&&history&&typeof history==='object'&&!Array.isArray(history)&&Array.isArray(rows)&&rows.length>0,'INPUT');
 const byDay=new Map(),seen=new Set(),conflicts=[];
 let added=0,matched=0;
 function normalize(r){
  check(valid(r?.day)&&r.day<today&&(channels.some(key=>r[key])),'DATE');
  const projected={day:r.day,fast:plan(r.fast),standard:plan(r.standard)};
  for(const key of aliases)if(r[key]!=null)projected[key]=plan(r[key]);
  return projected;
 }
 for(const key of ['ads','partialAds']){
  const list=history[key]??[];check(Array.isArray(list),'HISTORY');
  for(const raw of list){
   const r=normalize(raw);
   check(!byDay.has(r.day)&&Boolean(r.fast&&r.standard)===(key==='ads'),'DUPLICATE');
   byDay.set(r.day,r);
  }
 }
 for(const raw of rows){
  const r=normalize(raw);
  check(!seen.has(r.day)&&r.day>=shift(today,-90),'RANGE');seen.add(r.day);
  const old=byDay.get(r.day)??{day:r.day,fast:null,standard:null};
  for(const k of channels){
   if(!r[k])continue;
   if(!old[k]){old[k]=r[k];added++}
   else if(equal(old[k].clicks,r[k].clicks)&&equal(old[k].spent,r[k].spent)&&
     (!old[k].dealOrders||!r[k].dealOrders||equal(old[k].dealOrders,r[k].dealOrders))){
    if(!old[k].dealOrders&&r[k].dealOrders){old[k]=r[k];added++}
    else matched++;
   }
   else conflicts.push({day:r.day,channel:k});
  }
  byDay.set(r.day,old);
 }
 const ads=[],partialAds=[];
 // Keep the latest 90 observed days. Never discard older history just because there was a gap.
 for(const day of [...byDay.keys()].sort().slice(-90)){
  const r=byDay.get(day);(r.fast&&r.standard?ads:partialAds).push(r);
 }
 return {history:{...history,ads,partialAds},added,matched,conflicts};
}
const firstLine=()=>document.querySelectorAll('tr')[2]?.innerText;
async function move(p,index){
 const old=await p.evaluate(firstLine);
 await p.click(index===1?'.merchant-pagination li:text-is("1")':'.merchant-pagination__next');
 await p.waitForFunction(([i,prev])=>{
   const row=document.querySelectorAll('tr')[2];
   return Number(document.querySelector('.merchant-pagination__item--active')?.innerText)===i&&row&&row.innerText!==prev;
 },[index,old],{timeout:12000});
}
async function report(p,opts,hourly){
 const seen=new Set(), map=new Map(), totals=[0,0,0],totalsRead=[0,0,0];
 const numeric=(s,money=false)=>{
  const v=s?.replaceAll(',','');
  check(typeof v==='string'&&(money?/^\d+(\.\d{1,2})?$/:/^\d+$/).test(v),'NUMBER');
  const n=money?Math.round(Number(v)*100):Number(v);check(count(n),'NUMBER');return n;
 };
 let pages=0;
 for(let i=1;i<=200;i++){
  const a=await p.evaluate(({shop,fast,standard,campaigns,hourly})=>{
   const q=s=>document.querySelector(s);
   const trs=[...document.querySelectorAll('tr')].map(t=>[...t.cells].map(c=>c.innerText.trim()));
   const b=hourly?1:0,next=q('.merchant-pagination__next');
   const dates=['开始日期','结束日期'].map(label=>q('input[placeholder="'+label+'"]')?.value);
   const oi=trs[0].indexOf('团购订单量(个)');
   if(oi!==trs[0].lastIndexOf('团购订单量(个)'))throw Error('ADS_ORDER_COLUMN');
   const metrics=r=>[r[4+b],r[5+b],r[7+b],...(oi<0?[]:[r[oi]])];
   return {dates,combined:q('.merchant-select__value')?.innerText==='美团+点评',
    index:Number(q('.merchant-pagination__item--active')?.innerText||1),
    more:!!next&&!next.className.includes('disabled'),
    head:trs[0]?.join('').replace(/\s/g,''),total:trs[1]?.[0]==='数据汇总'?metrics(trs[1]):null,
    rows:trs.slice(2).map(r=>[r[0],hourly?r[1]:null,r[3+b]===shop,
      r[1+b]===fast?'fast':r[1+b]===standard?'standard':Object.keys(campaigns).find(k=>campaigns[k]===r[1+b])??null,...metrics(r)])};
  },{...opts,hourly});
  check(a.combined&&a.index===i&&equal(a.dates,[opts.first,opts.last]),'SCOPE');
  check(a.head?.startsWith((hourly?'日期时段':'日期')+'推广名称推广门店门店ID曝光(次)点击(次)点击均价(元)花费(元)')&&a.total&&a.rows.length,'HEADER');
  const expected=a.total.map((v,i)=>numeric(v,i===2));
  if(i===1){totals.splice(0,3,...expected);if(expected.length===4)totalsRead.push(0)}
  check(equal(expected,totals),'TOTAL_CHANGED');
  for(const [d,slot,rightShop,k,x,y,z,orders] of a.rows){
   check(rightShop&&opts.dates[d],'SHOP_DATE');
   const vals=[numeric(x),numeric(y),numeric(z,true)];
   if(expected.length===4)vals.push(numeric(orders));
   vals.forEach((v,j)=>totalsRead[j]+=v);
   if(!k)continue;
   const hour=hourly?Number(slot.slice(0,2)):0;
   const hm=h=>String(h).padStart(2,'0')+':00';
   check(count(hour)&&hour<24&&(!hourly||slot===hm(hour)+'~'+hm(hour+1))&&(vals[1]||!vals[2]),'SLOT');
   const id=d+'/'+k, key=id+'/'+hour;
   check(!seen.has(key),'REPEAT');seen.add(key);
   const item=map.get(id)??zero();item.clicks[hour]=vals[1];item.spent[hour]=vals[2];if(vals.length===4){item.dealOrders??=Array(24).fill(0);item.dealOrders[hour]=vals[3]}
   map.set(id,item);
  }
  if(!a.more){pages=i;break}
  if(i<200)await move(p,i+1);
 }
 check(pages&&equal(totalsRead,totals),'SUM');
 return {map,pages,totals};
}
export async function collectAds(p,{shop,today,fast='极速推广20260512557',standard='按摩',campaigns={}}){
 shop=String(shop);
 check(/^\d{6,20}$/.test(shop)&&valid(today)&&today===current()&&fast&&standard&&fast!==standard,'CONFIG');
 const names=[fast,standard,...Object.values(campaigns)];
 check(Object.keys(campaigns).every(k=>aliases.includes(k))&&names.every(n=>typeof n==='string'&&n.trim())&&new Set(names).size===names.length,'NAMES');
 const days=Array.from({length:7},(_,i)=>shift(today,i-7));
 const opts={shop,fast,standard,campaigns,first:days[0],last:days[6],dates:Object.fromEntries(days.map(d=>[d.slice(5),d]))};
 async function openSplit(){
 await p.goto('https://e.dianping.com/shopdiy-node/promopoiid/'+shop+'/report');
 await p.waitForFunction(()=>document.body.innerText.includes('推广分析')&&document.querySelector('tr'),undefined,{timeout:15000});
 check(new URL(await p.url()).origin==='https://e.dianping.com','ORIGIN');
 await p.click('text="推广分析"');
 const waitHead=async s=>p.waitForFunction(prefix=>document.querySelector('tr')?.innerText.replace(/\s/g,'').startsWith(prefix)&&document.querySelectorAll('tr').length>2,s,{timeout:15000});
 await waitHead('推广名称');
 await p.click('text="按时间拆分"');
 await waitHead('日期推广名称');
 return waitHead;
 }
 await openSplit();
 const daily=await report(p,opts,false);
 const waitHead=await openSplit();
 await p.evaluate(()=>window.scrollTo(0,0));
 await p.waitForFunction(()=>document.querySelector('.date-type-select .merchant-select__value')?.getBoundingClientRect().width>0,undefined,{timeout:5000});
 await p.waitForFunction(()=>{const e=document.querySelector('.date-type-select .merchant-select__value');const b=e.getBoundingClientRect();return window.scrollY===0&&b.y>0&&e.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2))&&!document.getAnimations().some(a=>a.playState==='running'&&a.effect?.getTiming().iterations!==Infinity)},undefined,{timeout:6000});
 await p.click('.date-type-select .merchant-select__value');
 await p.waitForFunction(()=>{
   const menu=document.querySelector('.date-type-select');
   const item=[...menu.querySelectorAll('.merchant-select-dropdown-menu__item__content')].find(e=>e.innerText==='分小时');
   if(!item||menu.getAnimations?.({subtree:true}).some(a=>a.playState==='running'&&a.effect.getTiming().iterations!==Infinity))return false;
   const b=item.getBoundingClientRect();
   return b.width>0&&item.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2));
 },undefined,{timeout:5000});
 await p.click('.date-type-select .merchant-select-dropdown-menu__item__content:text-is("分小时")');
 await waitHead('日期时段推广名称');
 const hours=await report(p,opts,true);
 check(equal(daily.totals,hours.totals)&&today===current(),'STALE');
 const result=[];
 for(const day of days){
  const r={day,fast:null,standard:null};
  for(const k of channels){
   const id=day.slice(5)+'/'+k, a=daily.map.get(id), b=hours.map.get(id);
   if(!a&&!b)continue;
   check(a&&b&&sum(a.clicks)===sum(b.clicks)&&sum(a.spent)===sum(b.spent)&&
    (!a.dealOrders||sum(a.dealOrders)===sum(b.dealOrders)),'DAY_SUM');
   r[k]=plan(b);
  }
  if(channels.some(key=>r[key]))result.push(r);
 }
 check(result.length,'EMPTY');
 return result;
}
