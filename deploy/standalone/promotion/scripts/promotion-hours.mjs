const aliases=['massage_morning','massage_midday','massage_evening','fascia','spa'];
// Input is the complete, redacted "美团+点评 / 分小时 / 按时间拆分" report.
// Only after reconciling all plans can absent hourly lines be counted as zero.
export function promotionHours(pages) {
    const check = ok => { if (!ok) throw new Error('推广分时报表不完整或合计不符'); };
    const {dates:[first,last],total} = pages[0];
    const days = new Map(), seen = new Set();
    const hasOrders=total.length===3;
    const empty = () => ({clicks:Array(24).fill(0),spent:Array(24).fill(0),
        ...(hasOrders ? {dealOrders:Array(24).fill(0)} : {})});
    for (let t=Date.parse(first);t<=Date.parse(last);t+=86400000) {
        check(days.size < 90);
        const day = new Date(t).toISOString().slice(0,10);
        days.set(day.slice(5),{day,fast:null,standard:null});
    }
    check(days.size && [...days.values()][0].day===first && [...days.values()].at(-1).day===last);
    let clicks=0, spent=0, orders=0;
    const matched = new Set();
    for (const [index,page] of pages.entries()) {
        check(page.page===index+1 && page.more===(index+1<pages.length) && page.rows.length
            && page.dates[0]===first && page.dates[1]===last
            && page.total.length===total.length && total.every((value,i)=>page.total[i]===value));
        for (const [date,range,channel,n,fen,count] of page.rows) {
            const row=days.get(date), hour=Number(range.slice(0,2));
            const label=i=>String(i).padStart(2,'0')+':00';
            check(row && hour>=0 && hour<24 && range===label(hour)+'~'+label(hour+1)
                && Number.isSafeInteger(n) && n>=0 && Number.isSafeInteger(fen) && fen>=0 && (n || !fen));
            if(hasOrders){
                check(Number.isSafeInteger(count) && count>=0);
                orders+=count;
            }
            clicks+=n;
            spent+=fen;
            if (channel==='other') continue;
            const id=[date,channel,hour].join('/');
            check(['fast','standard',...aliases].includes(channel) && !seen.has(id));
            seen.add(id);
            matched.add(channel);
            // Missing hours within an observed plan-day differ from a missing plan-day.
            row[channel] ??= empty();
            row[channel].clicks[hour]=n;
            row[channel].spent[hour]=fen;
            if(hasOrders)row[channel].dealOrders[hour]=count;
        }
    }
    check((matched.size>=2||[...matched].some(k=>aliases.includes(k))) && clicks===total[0] && spent===total[1] && (!hasOrders || orders===total[2]));
    return [...days.values()].filter(row=>row.fast || row.standard || aliases.some(k=>row[k]));
}

// Operate on the selected merchant report only. Exclude identifiers at source.
export async function readPromotionHours(page, {shop,fast,standard,first,last,campaigns={}}) {
    const names=[fast,standard,...Object.values(campaigns)];
    if(!Object.keys(campaigns).every(k=>aliases.includes(k)) || !names.every(n=>typeof n==='string'&&n.trim()) ||
        new Set(names).size!==names.length)throw Error('推广名称不唯一');
    if (![shop,fast,standard,first,last].every(s=>typeof s==='string' && s.trim()) || fast===standard) {
        throw new Error('请指定门店、两项计划和日期区间');
    }
    const pages=[];
    for(let index=1;index<=200;index++){
        const data=await page.evaluate(({shop,fast,standard,campaigns})=>{
            const rows=[...document.querySelectorAll('tr')].map(t=>Array.from(t.cells,c=>c.innerText.trim()));
            const dates=['开始日期','结束日期'].map(label=>document.querySelector('input[placeholder="'+label+'"]')?.value);
            if(!rows[0]?.join('').startsWith('日期时段推广名称推广门店门店ID曝光(次)点击(次)点击均价(元)花费(元)')
                || rows[1]?.[0]!=='数据汇总' || !document.body.innerText.includes('美团+点评')) {
                throw new Error('请检查推广报表列与平台范围');
            }
            const index=rows[0].indexOf('团购订单量(个)');
            if(index!==rows[0].lastIndexOf('团购订单量(个)'))throw new Error('团购订单列重复');
            const numbers=r=>{
                const clicks=r[6].replaceAll(',',''), cost=r[8].replaceAll(',','');
                if(!/^\d+$/.test(clicks) || !/^\d+(\.\d{1,2})?$/.test(cost))throw new Error('分时数据缺失');
                const values=[Number(clicks),Math.round(100*Number(cost))];
                if(index!==-1){
                    const count=r[index]?.replaceAll(',','');
                    if(!/^\d+$/.test(count))throw new Error('团购订单量缺失');
                    values.push(Number(count));
                }
                return values;
            };
            const next=document.querySelector('.merchant-pagination__next');
            return {
                page:Number(document.querySelector('.merchant-pagination__item--active')?.innerText||1),
                more:!!next && !next.className.includes('disabled'),dates,total:numbers(rows[1]),
                rows:rows.slice(2).map(row=>{
                    if(row[4]!==shop)throw new Error('推广门店不匹配');
                    const channel=row[2]===fast?'fast':row[2]===standard?'standard':Object.keys(campaigns).find(k=>campaigns[k]===row[2])??'other';
                    return [row[0],row[1],channel,...numbers(row)];
                })
            };
        },{shop,fast,standard,campaigns});
        if(data.page!==index || data.dates[0]!==first || data.dates[1]!==last)throw new Error('请检查报表日期与页码');
        pages.push(data);
        if(!data.more)return promotionHours(pages);
        const previous=await page.evaluate(()=>document.querySelectorAll('tr')[2].innerText);
        await page.click('.merchant-pagination__next');
        await page.waitForFunction(([n,old])=>
            Number(document.querySelector('.merchant-pagination__item--active')?.innerText)===n &&
            document.querySelectorAll('tr').length>2 && document.querySelectorAll('tr')[2].innerText!==old,
        [index+1,previous],{timeout:8000});
    }
    throw new Error('推广分时报表未读完');
}
