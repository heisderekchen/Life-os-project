import { bindings, store, standardId } from './promotion-device.mjs';
const root = 'https://e.dianping.com';
const reportUrl=root+'/shopdiy-node/promopoiid/'+store+'/report';
const listUrl=root+'/app/peon-hornet-promo/promopoiid/'+store+'/html/promo-list.html';
const today = () => new Date(Date.now()+28800000).toISOString().slice(0,10);
const day = today();
function ensure(test) { if (!test) throw Error('scope'); }

async function platform(report, name) {
  const selected=await report.evaluate(()=>document.querySelector('.merchant-select__value')?.innerText);
  if(selected!==name) {
    ensure(['美团+点评','美团','点评'].includes(selected));
    await report.click('.merchant-select__value:text-is("'+selected+'")');
    await report.click('text="'+name+'"');
  }
  await report.waitForFunction(platform=>[...document.querySelectorAll('tr')].some(r=>r.cells[3]?.innerText===platform),name,{timeout:8000});
  return report.evaluate(({platform,date,store})=>{
    if(document.querySelector('input[placeholder="开始日期"]')?.value!==date ||
       document.querySelector('input[placeholder="结束日期"]')?.value!==date ||
       !document.querySelector('input[value=TODAY]')?.checked ||
       !document.querySelector('tr')?.innerText.replace(/\s/g,'').startsWith('推广名称推广门店门店ID平台曝光(次)点击(次)点击均价(元)花费(元)'))return null;
    const rows=[...document.querySelectorAll('tr')].map(r=>[...r.cells].map(c=>c.innerText.trim()));
    return rows.filter(c=>c[2]===store && c[3]===platform).map(c=>[c[0],c[5],c[7]]);
  },{platform:name,date:day,store});
}

const integer = s => /^\d+$/.test(s) ? Number(s) : null;
const cents = s => /^\d+\.\d{2}$/.test(s) ? Number(s.replace('.','')) : null;
// Runs in the merchant page context. Keep this function self-contained.
export function visiblePlanRows(date) {
    const heading=[...document.querySelectorAll('tr')].find(r=>r.innerText.includes('门店名称'));
    const header=heading?.innerText.replace(/\s/g,'');
    if(!header?.startsWith('状态门店名称推广名称诊断结果今日预算出价曝光(次)点击(次)点击均价(元)花费(元)查看地址(次)查看电话(次)查看团购(次)') ||
      !document.querySelector('input[value=TODAY]')?.checked ||
      !document.body.innerText.split('\n').includes(date))return null;
    // Optional columns are configurable. Never interpret a neighbour (e.g. shares) as favorites.
    const columns=[...heading.cells].map(c=>c.innerText.replace(/\s/g,''));
    const idx=columns.indexOf('收藏(次)');
    const order=columns.indexOf('团购订单量(个)');
    return [...document.querySelectorAll('tr[data-row-key]')].map(r=>{
      const cells=[...r.cells].map(c=>c.innerText.trim());
      const favorite=idx>=13 && idx===columns.lastIndexOf('收藏(次)') && cells.length===columns.length
        ? cells[idx] : null;
      const orders=order>=13 && order===columns.lastIndexOf('团购订单量(个)') && cells.length===columns.length
        ? cells[order] : null;
      return [r.dataset.rowKey,...cells.slice(0,13),favorite,orders];
    });
}

export async function plans(list, report) {
  await list.waitForFunction(()=>document.querySelectorAll('tr[data-row-key]').length>0 && document.body.innerText.includes('高新园店'));
  ensure((await list.url()).split(/[?#]/)[0]===listUrl);
  try {
    await list.waitForFunction(id=>document.querySelector('tr[data-row-key="'+id+'"]')?.cells[5]?.innerText.includes('美团'),standardId,{timeout:5000});
  } catch { /* Budget and spend remain available without bids. */ }
  const rows=await list.evaluate(visiblePlanRows,day);
  const result={};
  for(const [key,[id,name]] of Object.entries(bindings)) {
    const found=rows?.filter(r=>r[0]===id && r[2].includes('高新园店') && r[3].split('\n')[0]===name);
    if(found?.length!==1 || rows.filter(r=>r[0]===id).length!==1)continue;
    const r=found[0];
    if(!['已暂停','推广中','已结束'].includes(r[1]))continue;
    const budget=r[5].match(/^日预算(\d+)\s*元/)?.[1];
    result[key]={observed:new Date().toISOString(),status:r[1],spent:cents(r[10]),clicks:integer(r[8]),
      views:integer(r[7]),budget:budget ? Number(budget)*100 : null,
      address:integer(r[11]),calls:integer(r[12]),deals:integer(r[13]),favorites:integer(r[14]),dealOrders:integer(r[15])};
    if(key!=='fast') {
      const bid=label=>cents(r[6].replace(/\s/g,'').match(new RegExp(label+'([0-9]+[.][0-9]{2})(?![0-9])'))?.[1]||'');
      result[key].bids={meituan:bid('美团'),dianping:bid('点评')};
    }
  }
  try {
    await report.waitForFunction(()=>document.body.innerText.includes('推广分析'));
    if(!await report.evaluate(()=>document.body.innerText.includes('推广报表'))) await report.click('text="推广分析"');
    await report.waitForFunction(()=>document.body.innerText.includes('推广报表'));
    if(!await report.evaluate(()=>document.querySelector('input[value=TODAY]')?.checked))await report.click('text="今日"');
    await report.waitForFunction(d=>document.querySelector('input[placeholder="开始日期"]')?.value===d && document.body.innerText.includes('高新园店'),day);
    const mt=await platform(report,'美团'), dp=await platform(report,'点评');
    for(const [key,[,name]] of Object.entries(bindings)){
      const item=result[key];
      if(!item || !mt || !dp)continue;
      const split=[mt,dp].map(rows=>rows.filter(r=>r[0]===name));
      if(split.some(a=>a.length!==1))continue;
      const parts=split.map(([r])=>({clicks:integer(r[1]),spent:cents(r[2])}));
      if(['spent','clicks'].every(k=>parts.every(v=>v[k]!=null)&&parts[0][k]+parts[1][k]===item[k]))item.parts=parts;
    }
  } catch { /* No split is safer than a guessed allocation. */ }
  return result;
}

async function history(report, list, data) {
  await report.goto(listUrl.replace('promo-list.html','operation-record.html'));
  await report.waitForFunction(()=>document.body.innerText.includes('操作时间'));
  await report.click('text="今日"');
  await report.waitForFunction(d=>[...document.querySelectorAll('tbody tr')].some(r=>r.cells[0]?.innerText.startsWith(d)),day,{timeout:8000});
  const records = await report.evaluate(date=>{
    if(!document.querySelector('input[value=TODAY]')?.checked ||
       !document.querySelector('thead')?.innerText.startsWith('操作时间\t操作类型\t操作前\t操作后'))return [];
    const rows=[...document.querySelectorAll('tbody tr')];
    if(rows.length!==Number(document.body.innerText.match(/共\s*(\d+)\s*条/)?.[1])) return [];
    return rows.map(r=>[...r.cells].slice(0,6).map(c=>c.innerText.trim()))
      .filter(c=>c[0]?.startsWith(date+' ') && c[4]==='乐轻松·理疗推拿·精油SPA(高新园店)');
  },day);
  if(!records.length)return;
  await list.reload();
  await list.waitForFunction(()=>document.querySelectorAll('tr[data-row-key]').length>0 && document.body.innerText.includes('高新园店'));
  for(const [key,[id,name]] of Object.entries(bindings)){
    const item=data[key];
    if(!item)continue;
    const same = await list.evaluate(({id,date,name,status,spent,clicks})=>{
      const rows=[...document.querySelectorAll('tr[data-row-key]')].filter(r=>r.dataset.rowKey===id);
      const c=rows[0]?.cells;
      return rows.length===1 && document.body.innerText.split('\n').includes(date) &&
        c[1].innerText.includes('高新园店') && c[2].innerText.split('\n')[0]===name &&
        c[0].innerText.trim()===status && c[9].innerText.trim()===(spent/100).toFixed(2) &&
        c[7].innerText.trim()===String(clicks);
    },{id,date:day,name,...item});
    if(!same||item.spent==null)continue;
    const events=records.filter(c=>c[5]===name);
    item.history=events.filter(c=>['有效暂停','暂停有效'].includes(c[2]+c[3])).map(c=>({time:c[0].slice(11),on:c[3]==='有效'})).reverse();
    item.refreshed=new Date().toISOString();
    const schedule=events.find(c=>c[3].startsWith('周') && c[3].includes('：'));
    if(schedule && schedule[3]==='周一至周四：09:00-20:00、周五至周日：10:00-20:00')
      item.schedule={changed:schedule[0].slice(11),rule:'weekday9-weekend10-end20'};
  }
}

export async function read(task, refreshReports=false) {
  const report=task.page('p1'), list=await task.newPage();
  await Promise.all([report.goto(reportUrl),list.goto(listUrl)]);
  const data={day,kind:'merchant-visible-v1'};
  try {Object.assign(data,await plans(list,report))} catch {console.log('计划列表未核实')}
  try {
    const {hourly,reports}=await import(new URL(import.meta.url).searchParams.get('hourly'));
    await Promise.allSettled([hourly(list,day),...(refreshReports?[reports(list,day)]:[])]);
  } catch {console.log('昨日分时未读取')}
  try {await history(report,list,data)} catch {console.log('操作历史未核实')}
  ensure(today()===day);
  console.log('OPS_SNAPSHOT '+JSON.stringify(data));
}
