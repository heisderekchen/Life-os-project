const DailyOperations = (() => {
'use strict';
const getTodayStr = () => new Date(Date.now()+28800000).toISOString().slice(0,10);
function escapeBusinessMetric(value) {
    const entities = {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'};
    return String(value ?? '').replace(/[&<>"']/g, ch => entities[ch]);
}
function showToast(message) {
    const notice = document.getElementById('promotionNotice');
    notice.textContent = message;
    notice.hidden = false;
    setTimeout(() => { notice.hidden = true }, 4000);
}
async function apiRequest(path, options = {}) {
    const response = await fetch(path, {
        ...options, redirect:'error', credentials:'same-origin', cache:'no-store',
        headers:options.body ? {'Content-Type':'application/json'} : {}
    });
    const data = await response.json();
    if (!response.ok) {
        throw Object.assign(new Error(data.error || '读取推广通失败'), {status:response.status});
    }
    return data;
}
document.getElementById('backToWorkbench').onclick = () => {
    if (document.referrer.startsWith(new URL('../', location.href).href)) history.back();
    else location.assign('../');
};
const clockAt = t => t==null ? '—' : new Date(t+28800000).toISOString().slice(11,19);
function setupCollector() {
    const modal = document.getElementById('collectorDialog');
    const form = modal.querySelector('form');
    const fingerprint = form.querySelector('input');
    const hint = form.querySelector('p');
    const submit = form.querySelector('[type=submit]');
    const cancel = form.querySelector('[type=button]');
    const endpoint = '../api/promotion/collector';
    let state, busy = false;
    function display(data) {
        state = data;
        const bound = data.mode === 'bound';
        const managed = data.mode === 'managed';
        hint.textContent = managed ? '采集凭据由服务器管理。' : bound ?
            '已绑定，指纹末尾为 ' + data.suffix + '。解除后将停止接收这台设备的推广上报。' :
            '仅允许上传推广数据和领取核验任务。请粘贴采集机生成的 SHA-256 指纹，切勿输入密钥。';
        fingerprint.closest('label').hidden = fingerprint.disabled = bound || managed;
        submit.hidden = managed;
        submit.textContent = bound ? '解除绑定' : '绑定采集机';
        cancel.textContent = managed ? '关闭' : '取消';
    }
    async function request(options) {
        busy = true;
        submit.disabled = cancel.disabled = true;
        try {
            const data = await apiRequest(endpoint,{...options,signal:AbortSignal.timeout(10000)});
            display(data);
            if (options.method === 'POST') {
                modal.close();
                showToast(data.mode === 'bound' ? '已绑定，等待采集机上报' : '已解除绑定');
            }
        } catch (error) {
            hint.textContent = error.status === 403 ? '请用工作台所有者账号登录后操作。' :
                error.status ? error.message : '未能确认绑定状态，请重新打开核对。';
            if (error.status !== 400) { state = null; submit.hidden = true; }
        } finally {
            busy = false;
            submit.disabled = cancel.disabled = false;
        }
    }
    document.getElementById('collectorSettings').onclick = () => {
        if (busy) return;
        state = null;
        fingerprint.value = '';
        fingerprint.closest('label').hidden = submit.hidden = true;
        hint.textContent = '正在核对绑定状态…';
        modal.showModal();
        request({});
    };
    cancel.onclick = () => modal.close();
    modal.oncancel = event => { if(busy) event.preventDefault(); };
    form.onsubmit = event => {
        event.preventDefault();
        if (busy || !state || state.mode === 'managed') return;
        if (state.mode === 'bound' && !confirm('确认解除当前推广采集机绑定？')) return;
        const body = state.mode === 'bound' ? {action:'revoke', revision:state.revision} :
            {action:'bind',fingerprint:fingerprint.value.trim()};
        request({method:'POST',body:JSON.stringify(body)});
    };
}
setupCollector();

const specs = {
  "fast": {
    "title": "极速推",
    "source": "经营宝 · 极速推计划",
    "steps": [
      "核对当日授权、计划、预算和截止时间",
      "读取当日计划数据",
      "核算单次新增点击价格",
      "单次点击超过 ¥4.50 时请求暂停",
      "刷新经营宝确认停投",
      "验停后冷却 15 分钟",
      "复核授权、余额和时间并验收恢复"
    ],
    "issue": "缺少当日授权和单次点击记录",
    "action": "接入授权、读数和验停记录"
  },
  "standard": {
    "title": "推广通标准版",
    "source": "经营宝 · 美团与点评共用计划",
    "steps": [
      "核对计划、共享预算和投放时段",
      "刷新确认投放",
      "分平台核对花费、点击和意向",
      "达到预算、时段结束或金额无法核实时请求暂停",
      "刷新经营宝确认停投",
      "读数恢复后复核预算、时段并验收恢复"
    ],
    "issue": "缺少标准版计划记录",
    "action": "接入分平台读数和验停记录"
  }
};
// All dates here are Beijing business dates. Only whole, finished days are eligible.
function trafficReference(data,day,mode,n,method,estimate=false) {
  const shift=(s,i)=>new Date(Date.parse(s)+i*86400000).toISOString().slice(0,10);
  const dow=s=>new Date(s).getUTCDay();
  const weekend=s=>[0,6].includes(dow(s));
  const profiles=(data.profiles||[]).filter(p=>p.last<data.asOf && p.last>=shift(data.asOf,-3)).sort((a,b)=>b.last.localeCompare(a.last));
  const period=mode==='official'?profiles.find(p=>p.size===n):null;
  const last=period?.last||shift(data.asOf,-1);
  const dates=Array.from({length:mode==='same'?n*7:n},(_,i)=>shift(last,-i))
    .filter(d=>mode==='same'?dow(d)===dow(day):mode==='group'?weekend(d)===weekend(day):true);
  const select=rows=>dates.map((d,i)=>({row:rows?.find(r=>r.day===d),weight:method==='weighted'?dates.length-i:1})).filter(x=>x.row);
  // Full-day UV is useful in the table, never as an hourly sample.
  const detailDays=select(data.daily);
  const daily=mode==='same'?[]:detailDays;
  const samples=select(data.samples?.filter(row=>['visit','buy'].every(k=>
    Array.isArray(row[k]) && row[k].length===24 && row[k].every(x=>Number.isSafeInteger(x)&&x>=0))));
  const measured=samples.length;
  const missing=daily.filter(d=>!samples.some(x=>x.row.day===d.row.day));
  const basis=profiles.find(p=>p.size===7);
  const sum=values=>values.reduce((a,b)=>a+b,0);
  const keys=['visit','buy'];
  const canEstimate=mode!=='official' && mode!=='same' && missing.length>0 && basis && keys.every(k=>sum(basis[k])>0);
  const estimated=estimate && canEstimate?missing.length:0;
  if(estimated){
    for(const {row,weight} of missing) {
      const shape={day:row.day};
      for(const k of keys)shape[k]=basis[k].map(v=>v*row[k]/sum(basis[k]));
      samples.push({row:shape,weight});
    }
  }
  const combine=(rows,get)=>rows.length?sum(rows.map(x=>x.weight*get(x.row)))/
    (method==='total'?1:sum(rows.map(x=>x.weight))):null;
  const history={days:period?dates:mode==='official'?[]:samples.map(x=>x.row.day),estimated};
  const summary={},detailSummary={};
  for(const key of keys){
    detailSummary[key]=combine(detailDays,r=>r[key]);
    summary[key]=mode==='same'?null:detailSummary[key];
    history[key]=!history.days.length?null:period?period[key].map(v=>v/(method==='total'?1:n)):
      Array.from({length:24},(_,i)=>combine(samples,r=>r[key][i]));
  }
  // Redemptions have their own coverage and never use estimated visit profiles.
  const redemptions=select(data.redemptions?.filter(row=>Array.isArray(row.redeem) &&
    row.redeem.length===24 && row.redeem.every(x=>Number.isSafeInteger(x) && x>=0)));
  history.redeem=redemptions.length?Array.from({length:24},(_,i)=>combine(redemptions,r=>r.redeem[i])):null;
  detailSummary.redeem=summary.redeem=combine(redemptions,r=>sum(r.redeem));
  return {dates,daily,history,summary,detailSummary,redemptions,dailyCount:detailDays.length,measured,estimated,canEstimate,period,basis,samples};
}
// Estimate partial hours by overlap. Keep minute weights integral until the final division.
function adReference(rows, dates, method, channel) {
  const samples=dates.map((day,i)=>({
    data:rows?.find(row=>row.day===day),
    weight:method==='weighted'?dates.length-i:1
  })).filter(x=>channel?x.data?.[channel]:x.data?.fast && x.data?.standard);
  const divisor=method==='total'?1:samples.reduce((n,x)=>n+x.weight,0);
  function stats({a,b}) {
    if(!samples.length || !(0<=a && a<b && b<=1440))return null;
    const start=Math.floor(a/60), end=Math.ceil(b/60);
    let clicks=0, spent=0, orders=0;
    let complete=true;
    for(const {data,weight} of samples){
      for(const key of channel?[channel]:['fast','standard']){
        const counts=data[key].dealOrders;
        if(!counts)complete=false;
        for(let i=start;i<end;i++){
          const minutes=Math.min(b,(i+1)*60)-Math.max(a,i*60);
          clicks+=data[key].clicks[i]*weight*minutes;
          spent+=data[key].spent[i]*weight*minutes;
          if(counts)orders+=counts[i]*weight*minutes;
        }
      }
    }
    return {
      clicks:clicks/(60*divisor),spent:spent/(60*divisor),
      cpc:clicks?Math.round(spent/clicks):null,
      ...(complete && spent>0 ? {ordersPer100:orders*10000/spent} : {}),
      estimated:a%60!==0 || b%60!==0
    };
  }
  return {stats,count:samples.length};
}
function adRows(history) {
  return [...(history?.ads||[]),...(history?.partialAds||[])];
}
// Spend is already in fen. Never reconstruct it from a rounded CPC.
function planMetric(channel,stats) {
  return channel==='fast' ? stats?.spent : stats?.cpc;
}
const beijingDay = () => getTodayStr();
// Windows describe intent. Only a merchant reading can establish the actual state.
function promotionDay(data, now, readback) {
    const stamp=new Date(now+28800000).toISOString();
    const minute=+stamp.slice(11,13)*60 + +stamp.slice(14,16);
    const today=data?.day===stamp.slice(0,10);
    const saved=today && data.plan?.mode==='manual' && data.plan.day===data.day && !!data.plan.version && data.plan.version!=='new';
    const toMin=t=>Number(t.slice(0,2))*60+Number(t.slice(3));
    const task=data.verification, control=data.control, job=control?.job;
    const checks=[];
    const add=(name,text,level='ok')=>checks.push({name,text,level});
    const configIssue=!saved?'未保存今日配置':readback==='mismatch'?'与保存内容不一致':
        readback==='pending'?'正在核对':readback==='offline'?'刷新失败，显示上次记录':'与保存记录一致';
    add('今日配置',configIssue,saved && !readback?'ok':readback==='pending'?'wait':'warn');
    const unconfirmed=readback==='offline'||readback==='pending';
    const verifying=['queued','running'].includes(task?.state);
    const verified=task?.background && task.state==='verified' && !unconfirmed;
    add('定时核验',unconfirmed?'待确认':!task?.background?'未收到心跳':verifying?'核验中':
        verified?'已收到数据':task.state==='timeout'?'核验超时':'未通过',verified?'ok':verifying&&task?.background?'wait':'warn');
    const managed=saved && data.plan.automatic===true;
    const holds=control?.holds||{};
    const guarded=Object.keys(holds).length>0;
    if(managed){
        const ready=control?.scheduler && control.online && !unconfirmed;
        add('自动启停',!ready?'调度未连接':guarded?'异常计划已停止自动重试':!verified?'等待读数':'调度在线',
            !ready||guarded?'warn':verified?'ok':'wait');
    }
    add('启停通道',unconfirmed?'待确认':control?.online?'连接正常':'未连接',control?.online&&!unconfirmed?'ok':'warn');
    const device=control?.device;
    if(device){
        const available=device.online && !unconfirmed;
        const seen=Number.isFinite(device.lastSeen)?' · '+new Date(device.lastSeen+28800000).toISOString().slice(11,19):'';
        add('设备心跳',available?'在线'+seen:unconfirmed?'待确认':'已中断',available?'ok':'warn');
        const page=available?device.page:'unknown';
        add('经营宝页',({ready:'页面可读取',busy:'正在回读',storage:'本地保护记录异常',unavailable:'检查登录或页面'})[page]||'待核对',
            page==='ready'?'ok':page==='busy'?'wait':'warn');
        add('执行回执',device.pending?device.pending+' 条待自动补报，仅同步结果':available?'无积压':'待核对',
            device.pending?'warn':available?'ok':'wait');
    }
    const result={verified:'已核实',failed:'失败',expired:'已过期',unknown:'结果待确认',queued:'排队中',running:'执行中'};
    const live=saved&&data.plan.multi?.live;
    const lanes=['fast',...(live?live.group.ids:['standard'])].map(id=>{
        const name=id==='fast'?'极速推':id==='standard'?(live?'原按摩':'标准版'):campaignLabel(id).replace('AI·','').replace('·专项','');
        const grouped=live&&id!=='fast';
        const held=grouped&&(live.group.paused||live.group.held.includes(id));
        const windows=grouped?live.rows.standard.windows.filter(w=>w.id===id):[];
        const config=grouped?{windows,fen:windows.reduce((n,w)=>n+w.fen,0)}:saved?data.plan.rows[id]:null;
        const slots=(config?.windows||[]).map(w=>{
            const a=toMin(w.start), b=toMin(w.end);
            return {...w,a,b,phase:b<=minute?'past':a<=minute?'current':'future'};
        });
        const total=slots.reduce((n,w)=>n+w.b-w.a,0);
        const elapsed=slots.reduce((n,w)=>n+Math.max(0,Math.min(w.b,minute)-w.a),0);
        const current=slots.find(w=>w.phase==='current');
        const next=slots.find(w=>w.phase==='future');
        const reading=data.plan?.multi?.metrics?.[id];
        const flow=data.flows.find(f=>f.id===id)??(reading&&{last:reading.last,metrics:reading});
        const m=flow?.metrics;
        const checked=Date.parse(data.day+'T'+flow?.last+'+08:00');
        const recent=t=>Number.isFinite(t) && t<=now+30000 && now-t<300000;
        const fresh=today && !unconfirmed && recent(data.capturedAt) && recent(checked) &&
            !['来源未接入','数据陈旧'].includes(flow?.state) && ['已暂停','推广中','已结束'].includes(m?.status);
        const allocated=slots.reduce((n,w)=>n+(w.fen??0),0);
        const balance=config?.fen==null?null:config.fen-allocated;
        const issues=[];
        const run=managed && current && control?.runs?.[id];
        const used=run && fresh && checked+999>=run.startMs && Number.isSafeInteger(m.spent) &&
            run.startMs===Date.parse(data.day+'T'+current.start+':00+08:00') && m.spent>=run.initialFen
            ? m.spent-run.initialFen : null;
        const capped=used!=null && used>=current.fen;
        if(held||grouped&&!slots.length){
            const alert=held?'暂停排期':'无投放时段';
            const issue=!fresh?'状态待核验':m.status==='推广中'?'仍在推广中':'';
            add(name,alert+(issue?' · '+issue:''),issue?'warn':'ok');
            return {id,name,slots:[],total:0,elapsed:0,issues:issue?[issue]:[],alert};
        }
        if(saved && !config?.fen) issues.push('未设可用日预算');
        if(managed){
            if(!slots.length) issues.push('未设时段');
            if(slots.some(w=>w.fen==null)) issues.push('有时段未填预算');
            if(slots.some(w=>w.fen===0)) issues.push('有零预算时段');
            if(balance<0) issues.push('超配 '+yuan(-balance));
        }
        if(holds[id]) issues.push(holds[id]==='active'?'暂停未生效':holds[id]==='locked'?'已阻止自动启停，等待回读':'暂停待确认');
        if(used!=null && !holds[id] && !capped && run.projectedFen>0 && m.status==='推广中' &&
            now-data.capturedAt<90000 && Math.min(current.fen-used,config.fen-m.spent,m.budget-m.spent)<=run.projectedFen)
            issues.push('按最近 '+run.sampleSeconds+' 秒消耗，下一轮可能超限');
        if(!fresh) issues.push('计划状态待核验');
        else if(managed && current && (now-checked>=90000 || now-data.capturedAt>=90000))
            issues.push('读数超过 90 秒，暂不启动');
        else {
            if(m.status==='已结束') issues.push('计划已结束');
            if(!Number.isSafeInteger(m.spent)||!Number.isSafeInteger(m.budget)) issues.push('平台额度待核验');
            else if(m.spent>=m.budget) issues.push('已达平台日限额');
            else if(config?.fen>0 && m.spent>=config.fen) issues.push('已达日预算');
            else if(config?.fen>m.budget) issues.push('超过平台日限额');
            const boundary=current?.a ?? slots.filter(w=>w.phase==='past').at(-1)?.b ?? 0;
            if(managed && slots.length && !holds[id]) {
                if(checked<Date.parse(data.day+'T00:00:00+08:00')+boundary*60000) issues.push('等待时段切换后核验');
                else if(capped && m.status==='推广中') issues.push('本段已达预算，待确认暂停');
                else if(current && !capped && m.status==='已暂停') issues.push('时段内仍暂停');
                else if(!current && m.status==='推广中') issues.push('时段外仍推广中');
            }
        }
        const observed=fresh && !holds[id]?flow.last+(issues.some(x=>x.includes('仍'))?'':' '+m.status):'';
        add(name,[observed,...issues].filter(Boolean).join(' · '),issues.length?'warn':'ok');
        let alert='';
        if(managed && current) {
            const started=Date.parse(data.day+'T'+current.start+':00+08:00');
            if(holds[id]) alert='暂停待确认';
            else if(!fresh || checked<started) alert='待核验';
            else if(capped && m.status==='推广中') alert='待确认暂停';
            else if(!capped && m.status!=='推广中') alert=m.status;
        }
        return {id,name,slots,current,next,total,elapsed,issues,balance,alert,used,capped};
    });
    const jobs=control?.jobs || (job?[job]:[]);
    for(const job of jobs){
        if(job.target==='已暂停' && holds[job.channel] && !job.reason)continue;
        const name=job.channel==='fast'?'极速推':job.channel==='standard'?'标准版':campaignLabel(job.channel);
        const verb=job.target==='推广中'?'启动':'暂停';
        const at=job.completedAt??job.requestedAt;
        const time=Number.isFinite(at)?new Date(at+28800000).toISOString().slice(11,19)+' ':'';
        const detail=({precheck:'操作前校验失败，未点击',guard:'保护中，未点击',prompt:'请在经营宝核对弹窗',
            alert:'经营宝提示异常',blocked:'页面已变化',readback:'回读未确认',storage:'保护记录异常',
            expired:'指令过期',interaction:'操作结果待核对'})[job.reason];
        add(name+'最近'+verb,time+(job.resolvedAt?'后续已核实暂停':detail||result[job.state]||'待确认'),
            job.resolvedAt||job.state==='verified'?'ok':['running','queued'].includes(job.state)?'wait':'warn');
    }
    if(!jobs.length && !guarded) add('今日启停','暂无操作记录','info');
    return {clock:stamp.slice(11,16),minute,lanes,checks,saved};
}

function mountProgress(slot,button,edit) {
    const panel=document.createElement('section');
    panel.className='promo-day';
    panel.setAttribute('aria-label','今日投放进度');
    panel.innerHTML=`<div class="pd-head"></div><div class="pd-plot"></div>
      <div class="pd-foot"><details><summary></summary><div class="pd-checks"></div></details>
      <button type="button" class="pd-recheck">重新检查</button></div>`;
    panel.querySelector('.pd-head').append(button);
    slot.append(panel);
    const plot=panel.querySelector('.pd-plot'), recheck=panel.querySelector('.pd-recheck');

    let pinned='',previous='',lastMinute=-1,markup='';
    function draw() {
        if(!board || board.day!==beijingDay()){
            plot.hidden=true;
            plot.replaceChildren();
            panel.querySelector('.pd-foot').hidden=true;
            pinned=previous=markup='';
            return;
        }
        const view=promotionDay(board,Date.now(),planReadback);
        const badge=button.querySelector('small');
        const auto=view.saved && board.plan.automatic;
        badge.textContent=auto?(board.control?.scheduler && !planReadback?'托管模式':'托管待核验'):view.saved?'人工模式':'待保存';
        badge.classList.toggle('pd-warn',!!auto && (!board.control?.scheduler || !!planReadback));
        lastMinute=view.minute;
        const marks=[0,3,6,9,12,15,18,21,24].map(n=>
            '<span'+(Math.abs(view.minute-60*n)<45?' class="pd-near"':'')+'>'+String(n).padStart(2,'0')+'</span>').join('');
        if(previous!==board.plan?.version) pinned='';
        previous=board.plan?.version;
        const pct=n=>(n/14.4).toFixed(4)+'%';
        const desc=w=>w.start+'–'+w.end+' · '+(w.fen==null?'预算未填':yuan(w.fen).replace(/\.00$/,''));
        const focused=plot.contains(document.activeElement)?document.activeElement.dataset.key:null;
        plot.classList.toggle('group-schedule',!!board.plan?.multi?.live);
        const line=view.lanes.map((lane,index)=>{
            const {id,name,slots,current,next,total,elapsed}=lane;
            const key=w=>id+'-'+w.start;
            const count=slots.filter(w=>w.phase==='past').length;
            const selected=slots.find(w=>key(w)===pinned);
            const info=current||next;
            const label=info?(current?'当前 ':'下一段 ')+desc(info):
                slots.length?'今日时段已结束':lane.alert||'未设置时段';
            const options=slots.map(w=>`<option value="${key(w)}" ${w===selected?'selected':''}>${w.phase==='past'?'已过':w.phase==='current'?'当前':'计划'} ${desc(w)}</option>`).join('');
            const picker=slots.length?`<select data-key="pick-${id}" aria-label="${name}查看时段" title="查看${name}时段预算"><option value="">${label}</option>${options}</select>`:label;
            const alert=current && lane.alert;
            const spending=lane.used==null?'':`<span class="pd-context${alert?' pd-warn':''}">本段已花 ${yuan(lane.used)}${lane.capped?' · '+(alert||'达额已暂停'):''}</span>`;
            const context=selected && info && selected!==info?
                `<span class="pd-context${alert?' pd-warn':current?' pd-live':''}">${label}${alert?' · '+alert:''}</span>`:'';
            const allocation=lane.balance>0 && slots.length?`<button type="button" class="pd-warn" data-edit="${id}" aria-label="调整${name}时段预算">待分配 ${yuan(lane.balance)} ›</button>`:'';
            const bars=slots.map(w=>{
                const text=name+' '+desc(w);
                return `<button type="button" class="pd-slot ${w.phase}${w===current && lane.alert?' pd-alert':''}" data-key="${key(w)}" title="${text}"
                  aria-label="${text}" aria-pressed="${selected===w}" style="left:${pct(w.a)};width:${pct(w.b-w.a)};--fill:${Math.max(0,Math.min(100,100*(view.minute-w.a)/(w.b-w.a)))}%"></button>`;
            }).join('');
            return `<div class="pd-lane ${id==='fast'?'fast':'standard'}" style="--lane:${index+1}"><div class="pd-name"><strong>${name}</strong><span>${count}/${slots.length} 段已过</span></div>
                <div class="pd-track" role="group" aria-label="${name}计划时段">${bars}</div>
                <div class="pd-note" data-caption="${name}">${picker}${context}${spending}<small>${total?'已过 '+elapsed+'/'+total+' 分钟':''} ${allocation}</small></div></div>`;
        }).join('');
        const html=view.saved?`<div class="pd-axis"><div>${marks}</div></div>${line}
            <div class="pd-cursor" style="--pos:${pct(view.minute)}"><span>${view.clock}</span></div>`:'';
        if(markup!==html){
            plot.innerHTML=html;
            markup=html;
            if(focused) plot.querySelector('[data-key="'+focused+'"]')?.focus({preventScroll:true});
        }
        plot.hidden=!view.saved;
        panel.querySelector('.pd-foot').hidden=false;
        const issues=view.checks.filter(c=>c.level==='warn');
        const summary=panel.querySelector('summary');
        const waiting=view.checks.filter(c=>c.level==='wait');
        const held=view.lanes.filter(lane=>board.control?.holds?.[lane.id]).map(lane=>lane.name);
        const notice=held.length?held.join('、')+(held.length===view.lanes.filter(l=>board.control?.holds?.[l.id]==='active').length?' 暂停未生效':' 暂停待核对'):issues.length?issues.slice(0,2).map(c=>c.name+' '+c.text).join(' · ')+(issues.length>2?' 等 '+issues.length+' 项待核对':''):
            waiting.length?waiting.map(c=>c.name+' '+c.text).join(' · '):'配置已核对 · 采集在线 · '+(auto?'自动启停在线':'人工启停已连接');
        summary.innerHTML=`<strong>健康检查</strong><span class="${issues.length?'pd-warn':''}">${esc(notice)}</span>`;
        panel.querySelector('.pd-checks').innerHTML=[...issues,...view.checks.filter(c=>c.level!=='warn')].map(c=>`<div class="${c.level==='warn'?'pd-warn':''}"><span>${esc(c.name)}</span><b>${esc(c.text)}</b></div>`).join('');
    }
    plot.onchange=e=>{
        pinned=e.target.value;
        draw();
    };
    plot.onclick=e=>{
        if(e.target.dataset.edit) return edit(e.target.dataset.edit==='fast'?'fast':'standard');
        const key=e.target.closest('.pd-slot')?.dataset.key;
        if(!key) return;
        pinned=pinned!==key?key:'';
        draw();
    };
    recheck.onclick=async()=>{
        recheck.disabled=true;
        recheck.textContent='检查中…';
        panel.querySelector('details').open=true;
        try {await load()} finally {recheck.disabled=false;recheck.textContent='重新检查'}
    };
    return {draw,tick(){if(board && new Date().getUTCMinutes()!==lastMinute%60){
        const restore=captureScroll();
        draw();
        restore();
    }},remove(){panel.remove()}};
}

// Compare the saved revision and normalized fields on the next independent GET.
function planMatches(expected,actual) {
    if(actual?.day!==expected.day || actual.mode!=='manual' || actual.version!==expected.version || !!actual.automatic!==!!expected.automatic)return false;
    return ['fast','standard'].every(id=>{
        const a=expected.rows[id],b=actual.rows[id];
        return a.fen===b.fen && a.windows.length===b.windows.length &&
            a.windows.every(({start,end,fen})=>b.windows.some(w=>start===w.start && end===w.end && fen===w.fen)) &&
            (id!=='standard'||['meituan','dianping'].every(k=>a.bids[k]===b.bids[k]));
    });
}
let expectedPlan=null,planReadback='';
function mountDraft(slot, refreshBoard) {
  const channels = {fast:'极速推',standard:'推广通标准版'};
  const money = n=>'¥'+(n/100).toFixed(2);
  const editor = document.createElement('dialog');
  editor.className='plan-editor';
  editor.setAttribute('aria-labelledby','planTitle');
  const lanes={shop:'门店客流',fast:'极速推',standard:'标准版'};
  const metricLabel={shop:'下单',fast:'消耗',standard:'均价'};
  const price=fen=>fen==null?'—':money(Math.round(fen));
  const scale=Array.from({length:25},(_,hour)=>`<span><i>${String(hour).padStart(2,'0')}</i></span>`).join('');
  editor.innerHTML=`<form>
    <div class="plan-heading"><h2 id="planTitle" tabindex="-1" autofocus>投放配置</h2>
      <div class="date-control">投放日期<label class="plan-day"><span></span><input aria-label="投放日期" type="date" required></label></div></div>
    <p class="plan-source" role="status"></p>
    <div class="traffic-ref">
      <h3>历史表现</h3>
      <div class="ref-filters">
        <select aria-label="参考日期类型">
          <option value="official">经营宝分时</option><option value="recent">连续日期</option>
          <option value="same">同星期</option><option value="group">同类日</option>
        </select>
        <select aria-label="参考范围"></select>
        <select aria-label="统计方式"><option value="avg" selected>日均</option><option value="weighted">近期加权</option><option value="total">合计</option></select>
      </div>
      <div class="hour-head"><small></small><button type="button" hidden></button></div>
      <button class="ref-summary" type="button" aria-expanded="false">每日明细</button>
    </div>
    <div class="ref-days" hidden></div>
    <div class="plan-body">
    <div class="shared-axis">
      <div class="axis-caption"><strong></strong><span></span></div>
      <div class="plan-scale" aria-hidden="true">${scale}</div>
      ${Object.entries(lanes).map(([key,title])=>`
        <div class="lane-values" data-values="${key}">
          <strong>${title}</strong>
          <span>${key==='shop'?'访问':'点击'} <b>—</b></span>
          <span>${metricLabel[key]} <b>—</b></span>
          ${key==='shop'?'<span class="redeem">核销 <b>—</b></span>':''}
        </div>
        <div class="drag-track" data-track="${key}" tabindex="0" role="slider" aria-label="${title}${key==='shop'?'':'投放'}时间轴" aria-valuemin="0" aria-valuemax="23">
          <div class="hour-plot" aria-hidden="true"></div><div class="lane-scale" aria-hidden="true"></div>
          ${key==='shop'?'':'<div class="bands"></div><div class="tip"></div>'}
        </div>`).join('')}
      <div class="axis-focus" aria-hidden="true"></div>
    </div>
    <section class="budget-editor">
    <h3>投放时段与预算<small>每 100 元推广费对应的团购单数，含未核销订单</small></h3>
    ${Object.entries(channels).map(([key,title])=>`<fieldset data-channel="${key}" aria-label="${title}">
      <div class="plan-channel"><b>${title}</b><button type="button" class="plan-add" aria-label="${title}添加时段">＋ 时段</button><label><span>日预算 ¥</span><input aria-label="${title}预算" inputmode="decimal" placeholder="待定" maxlength="9"></label></div>
      <div class="slot-header"><span>投放时段</span><span>百元单量</span><span>历史点击</span><span>历史${metricLabel[key]}</span><span>时段预算 ¥</span></div>
      <div class="plan-slots"></div><div class="allocation"><span></span><button class="distribute" type="button" hidden></button></div>
      ${key==='standard'?`<div class="plan-bids">${['美团','点评'].map((n,i)=>`<label><span>${n}出价 ¥</span><input data-bid="${i?'dianping':'meituan'}" aria-label="${n}出价" inputmode="decimal" placeholder="待定" maxlength="9"></label>`).join('')}</div>`:''}
    </fieldset>`).join('')}
    </section>
    </div>
    <div class="plan-bottom">
    <div class="plan-total">日预算合计 <strong>—</strong>
      <div class="plan-auto" role="radiogroup" aria-label="启停模式">
        <label><input name="execution" type="radio" value="manual"><span>人工</span></label>
        <label><input name="execution" type="radio" value="managed"><span>托管</span></label>
      </div>
      <small class="mode-hint"></small>
    </div>
    <p class="plan-feedback" role="alert"></p>
    <div class="plan-actions"><button type="button">取消</button><button type="submit">保存配置</button></div>
    </div>
    <div class="plan-actions ref-return" hidden><button type="button">返回时间轴</button></div>
  </form>`;
  slot.append(editor);
  const form=editor.querySelector('form');
  const date=form.querySelector('input');
  const source=form.querySelector('.plan-source');
  const error=form.querySelector('.plan-feedback');
  const submit=form.querySelector('[type=submit]');
  const [manual,automatic]=form.querySelectorAll('.plan-auto input');
  let canSchedule=false;
  function actionLabel(){
    if(group){
      submit.textContent='预演启停';
      form.querySelector('.mode-hint').textContent=automatic.checked?'核验后按排期逐条启停':'仅保存草稿，不改变当前投放';
      return
    }
    submit.textContent=automatic.checked?'保存并托管':'保存配置';
    form.querySelector('.mode-hint').textContent=automatic.checked?'保存后重新核验，按时段和预算自动启动或暂停':
      canSchedule?'自行启停，超预算不会自动暂停':'自行启停，托管暂未开通';
  }
  manual.onchange=automatic.onchange=()=>{changed();actionLabel()};
  const fields=[...form.querySelectorAll('fieldset')];
  const button=document.createElement('button');
  button.className='plan-open';
  button.innerHTML='<strong>投放配置</strong><span></span><small></small><b>编辑 ›</b>';
  const progress=mountProgress(slot,button,editPlan);
  progress.draw();
  const summary=button.querySelector('span');
  let revision, current, busy=false, dirty=false, request=0;
  function api(day,body) {
    return apiRequest('../api/promotion'+(day?'?day='+encodeURIComponent(day):''), {
      signal: AbortSignal.timeout(10000), cache:'no-store',
      ...(body ? {method:'POST',body:JSON.stringify(body)} : {})
    });
  }
  const std=fields[1], fast=fields[0];
  const pickMode=document.createElement('button');
  pickMode.type='button';pickMode.className='multi-entry';pickMode.textContent='多计划';
  std.querySelector('.plan-add').after(pickMode);
  const originalHeader=std.querySelector('.slot-header').innerHTML;
  const refer=document.createElement('p');
  refer.className='refer';std.append(refer);
  let multi;
  const popup=document.createElement('dialog');popup.className='plan-sheet';slot.append(popup);
  const roster=[
    ["AI·按摩·早","massage_morning",null,9,12,10],
    ["AI·按摩·中","massage_midday",null,12,16,20],
    ["AI·按摩·晚","massage_evening",null,16,20,10],
    ["AI·筋膜刀·专项","fascia",null,9,20,10],
    ["AI·精油SPA·专项","spa",null,9,20,10],
    ["按摩","standard",null,9,20,10]
  ];
  const bidsFor=id=>multi?.catalog?.[id]?.bids??[];

  let linked,undoSpans=null;
  const bounds=(pid,day=current)=>linked.limits(roster[pid][1],day);
  const cash=n=>Number(n).toFixed(2);
  const at=(pid,a,b,fen)=>({pid,start:clock(a),end:clock(b),fen});
  const seed=(pid,day=current)=>{let [a,b]=bounds(pid,day);return at(pid,a,b,roster[pid][5]*100)};
  let group=null;
  const bar=document.createElement('div');
  bar.className='batch';
  std.querySelector('.plan-channel').after(bar);
  const cap=std.querySelector('.plan-channel input');
  function defaultGroup(day){
    const [a,b]=bounds(5,day);
    return {on:true,ids:[],held:[],paused:false,spans:[{a,b}],split:'weight'};
  }
  function project(g,day,fen){
    return linked.allocate({...g,ids:g.ids.map(alias)},day,fen).map(w=>at(pidFor(w.id),w.a,w.b,w.fen));
  }
  function groupTools(){
    const add=std.querySelector('.plan-add');
    const header=std.querySelector('.slot-header');
    header.innerHTML=group?'<span>计划 / 时段</span><span>百元单量</span><span>点评 / 美团 ¥</span><span>预算 ¥</span>':originalHeader;
    std.classList.toggle('multi-plan',!!group);
    std.classList.toggle('unified',!!group?.on);
    bar.hidden=refer.hidden=!group;
    std.querySelector('.plan-channel b').textContent=group?'标准版':'推广通标准版';
    std.querySelector('.plan-bids').hidden=!!group;
    add.textContent=group?'选计划':'＋ 时段';
    add.setAttribute('aria-label',group?'选择标准版计划':'推广通标准版添加时段');
    pickMode.hidden=!multi||!!multi.live;
    pickMode.textContent=group?'单计划':'多计划';
    manual.nextElementSibling.textContent=group?'草稿':'人工';
    if(!group){bar.replaceChildren();return}
    const g=group;
    const lock='<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><rect x="4" y="10" width="16" height="12" rx="3"/><path d="M7 10V7a5 5 0 0 1 10 0'+(g.on?'v3':'')+'M12 15v2"/></svg>';
    bar.innerHTML=`<div class="batch-head">
      <button class="link-lock" type="button" data-lock aria-pressed="${g.on}" aria-label="时段联动" title="${g.on?'解锁后逐条调整':'上锁后统一调整'}">${lock}${g.on?'已锁定':'已解锁'}<span>${g.on?'解锁':'上锁'}</span></button>
      <span class="chosen">已选 ${g.ids.length} 条计划</span>
      <button type="button" class="batch-stop" data-pause>${g.paused?'恢复排期':'统一暂停'}</button>
    </div>${g.on?sharedEditor(g):''}<p class="batch-hint" role="status"></p>`;
    refer.textContent='「参」为原按摩同时段参考。点计划名查看关键词、历史和创意。';
    hints();
  }

  function sharedEditor(g){
    const [lo,hi]=bounds(5);
    const selectTime=(value,side,i)=>{
      const starts=side==='a';
      const options=[];
      for(let n=lo+(starts?0:5);n<=hi-(starts?5:0);n+=5)
        options.push('<option value="'+n+'" '+(n===value?'selected':'')+'>'+clock(n)+'</option>');
      return '<select aria-label="联动第'+(i+1)+'段'+(starts?'开始':'结束')+'" data-edge="'+side+'">'+options.join('')+'</select>';
    };
    const rows=g.spans.map((span,i)=>{
      const {a,b}=span;
      const names=g.ids.filter(pid=>{const [l,r]=bounds(pid);return a<r&&b>l}).map(pid=>roster[pid][0]);
      const counts=[2,3,4,5,6,8,10,12].filter(n=>n*5<=b-a);
      return `<div class="link-row" data-span="${i}">
        <span class="link-num">${String(i+1).padStart(2,'0')}</span>
        ${selectTime(a,'a',i)}<span>–</span>${selectTime(b,'b',i)}
        <span class="link-count" title="${names.join('、')}">${names.length} 条</span>
        <select aria-label="拆分联动第${i+1}段" data-divide ${counts.length?'':'disabled'}><option value="">拆分</option>
        ${counts.map(n=>'<option value="'+n+'">'+n+' 段</option>').join('')}</select>
        <button type="button" data-remove aria-label="删除联动第${i+1}段" ${g.spans.length===1?'disabled':''}>×</button>
      </div>`;
    }).join('');
    return `<div class="linked-times">
      <div class="link-title"><b>联动时段 · ${g.spans.length} 段</b>
        ${undoSpans?'<button type="button" data-undo>撤销</button>':''}
        ${g.spans.length===1&&g.spans[0].b-g.spans[0].a>=25?'<button type="button" data-five>均分 5 段</button>':''}
        <button type="button" data-insert>＋ 时段</button>
      </div>${rows}
    </div>
    <div class="link-results"><b>联动结果</b><span data-result></span>
      <select aria-label="预算分配" data-budget><option value="weight">按比例分配</option><option value="equal" ${g.split==='equal'?'selected':''}>平均分配</option></select>
    </div>`;
  }

  function hints(){
    if(!group||!bar.querySelector('.batch-hint'))return;
    const g=group;
    let note='点计划名单独改时段，其他计划保持不变。';
    if(g.on){
      const windows=project(g,current,0);
      const applied=new Set(windows.map(w=>w.pid));
      const skipped=g.ids.filter(i=>!applied.has(i)).map(i=>roster[i][0]);
      bar.querySelector('[data-result]').textContent=applied.size+' 条计划 · '+windows.length+' 个时段';
      const ratio=[...applied].map(i=>i===1?2:1).join('∶');
      note=!g.ids.length?'点「选计划」选择一起调整的标准版计划。':
        (skipped.length?skipped.join('、')+' 无匹配时段。':'各计划仅在可投时间内联动。')+
        (applied.size?(g.split==='equal'?'计划均分预算':'计划占比 '+ratio)+'，段内按时长分配。':'');
    }
    bar.querySelector('.batch-hint').textContent=(g.paused?'标准版已设为暂停。':'')+note;
  }

  function syncGroup(){
    if(!group?.on)return;
    let fen=0;
    try{fen=amount(cap)||0}catch{}
    setRanges(std,project(group,current,fen));
    hints();
  }

  function commitSpans(next,undo=false){
    try{
      const spans=linked.sharedRanges({spans:next},current);
      undoSpans=undo?null:group.spans;
      group.spans=spans;
      groupTools();syncGroup();changed();
    }catch(e){
      groupTools();render(std);
      error.textContent=e.message;
    }
  }

  function individual(){
    if(!group.on)return;
    group.on=false;
    group.ids=[...new Set(ranges.get(std).map(w=>w.pid))];
    undoSpans=null;
    groupTools();render(std);changed();
  }
  function backToGroup(){
    if(group.on)return;
    const data=ranges.get(std);
    const ids=[...new Set(data.map(w=>w.pid))].sort((a,b)=>a-b);
    const choices=[group.spans,...ids.map(pid=>data.filter(w=>w.pid===pid).map(({a,b})=>({a,b})).sort((x,y)=>x.a-y.a))];
    const apply=spans=>{
      try{spans=linked.sharedRanges({spans},current)}
      catch(e){
        const message=popup.open&&popup.querySelector('.link-impact');
        (message||error).textContent=e.message;
        return
      }
      group={...group,ids,on:true,spans};
      undoSpans=null;popup.close();groupTools();syncGroup();changed();
    };
    if(!ids.length){apply(group.spans);return}
    pop('重新锁定时段','<label class="sheet-line">联动依据<select aria-label="联动依据"><option>上次联动时段</option>'+
      ids.map(i=>'<option>'+roster[i][0]+'</option>').join('')+'</select></label>'+
      '<p class="link-preview"></p><p class="link-impact"></p><p>将替换逐条调整的时段，按标准版日预算重新分配。单独暂停的计划仍保留暂停。</p>',
      '锁定并同步',()=>apply(choices[select.selectedIndex]));
    const select=popup.querySelector('select');
    select.onchange=()=>{
      const spans=choices[select.selectedIndex];
      const preview=project({...group,ids,spans},current,0);
      popup.querySelector('.link-preview').textContent=spans.map(format).join('、');
      popup.querySelector('.link-impact').textContent=ids.map(i=>roster[i][0]+' '+preview.filter(w=>w.pid===i).length+' 段').join('，');
    };
    select.onchange();
  }

  bar.onclick=e=>{
    e.stopPropagation();
    const button=e.target.closest('button');
    if(!button||drag||busy)return;
    const g=group,spans=g.spans;
    if(button.matches('[data-lock]')){g.on?individual():backToGroup();return}
    if(button.matches('[data-pause]')){g.paused=!g.paused;groupTools();changed();return}
    if(!g.on)return;
    try{
      if(button.matches('[data-remove]'))commitSpans(spans.filter((_,i)=>i!==+button.closest('[data-span]').dataset.span));
      if(button.matches('[data-five]'))commitSpans(linked.divide(spans[0],5));
      if(button.matches('[data-insert]'))commitSpans(linked.insertRange(spans,current));
      if(button.matches('[data-undo]'))commitSpans(undoSpans,true);
    }catch(e){error.textContent=e.message}
  };
  bar.onchange=e=>{
    const input=e.target;
    if(!group.on||drag||busy)return;
    if(input.matches('[data-budget]')){group.split=input.value;syncGroup();changed();return}
    const row=input.closest('[data-span]');
    if(!row)return;
    const i=+row.dataset.span,spans=group.spans.slice();
    if(input.matches('[data-divide]')){
      if(!input.value)return;
      spans.splice(i,1,...linked.divide(spans[i],Number(input.value)));
    }else spans[i]={...spans[i],[input.dataset.edge]:Number(input.value)};
    commitSpans(spans);
  };
  function showPlan(w){
    const i=w.pid;
    pop('计划详情',info(i,w)+'<div class="sheet-line"><b>'+format(w)+'</b><strong>¥'+w.amount+'</strong></div><p>解锁后可独立调整，保留当前排期和金额。</p>','应用',()=>{applyHold(i);popup.close();render(std,w)});
    const adjust=document.createElement('button');adjust.type='button';adjust.textContent='解锁并调整';
    adjust.onclick=()=>{applyHold(i);popup.close();individual();times(w)};
    popup.querySelector('.plan-actions').prepend(adjust)
  }
  function pop(title,body,action,done){
    popup.innerHTML='<h3 id="subhead">'+title+'</h3>'+body+'<div class="plan-actions"><button type="button">返回</button>'+(action?'<button type="button">'+action+'</button>':'')+'</div>';
    popup.setAttribute('aria-labelledby','subhead');
    const btns=popup.querySelectorAll('.plan-actions button');btns[0].onclick=()=>popup.close();
    if(done)btns[1].onclick=done;
    if(!popup.open)popup.showModal();popup.scrollTop=0;
  }
  function info(pid,w){
    const p=roster[pid], [a,b]=bounds(pid);
    const s=w&&slotMetrics(std,w);
    const m=multi?.metrics?.[p[1]], entry=multi?.catalog?.[p[1]], bids=bidsFor(p[1]);
    return '<div class="sheet-line"><b>'+p[0]+'</b><span>'+clock(a)+'–'+clock(b)+'</span></div>'+
      '<p>'+(m?'今日 '+escapeBusinessMetric(m.last)+' · '+escapeBusinessMetric(m.status)+' · 点击 '+(m.clicks??'—')+' · 花费 '+price(m.spent)+' · 日限额 '+price(m.budget)+' · 团购单量 '+(m.dealOrders??'—'):'今日尚未核实')+'</p>'+
      '<label class="sheet-line">单独暂停此计划<input type="checkbox" class="hold-plan" value="'+pid+'" '+(group.held.includes(pid)?'checked':'')+'></label>'+
      (bids.length?'<div class="sheet-line"><span>关键词</span><span>点评 / 美团</span></div>':'')+
      bids.map(([word,dp,mt])=>'<div class="sheet-line"><b>'+escapeBusinessMetric(word)+'</b><strong>¥'+cash(dp/100)+' / ¥'+cash(mt/100)+'</strong></div>').join('')+
      (entry?'<p>建档配置 · '+(entry.premium?'商品加价 ¥'+cash(entry.premium/100)+'。':'无商品加价。')+'关键词出价仅供核对。</p>'+
        '<p>创意记录 · 方图 '+entry.squares+' 张，横竖白图各 1 张。</p>':'<p>暂无出价和创意记录</p>')+
      (s?'<div class="sheet-line"><b>'+(s.reference?'原按摩参考':'本计划')+' · '+format(w)+'</b><strong>'+s.ratio+' 单 / 百元</strong></div><p>历史点击 '+s.clicks+'　历史均价 '+s.amount+'。</p>':'')
  }
  function applyHold(pid){
    const held=new Set(group.held);
    if(popup.querySelector('.hold-plan').checked)held.add(pid);else held.delete(pid);
    group.held=[...held];changed();
  }
  function addPlans(){
    const selected=new Set(group.on?group.ids:ranges.get(std).map(w=>w.pid));
    pop('选择标准版计划','<p>原「按摩」与分时计划互斥。'+(group.on?'更改选择后，日预算会在参与投放的计划间重新分配。':'新增计划的预算可单独调整。')+'</p><div class="sets"><button type="button" data-set="012">按摩三段</button><button type="button" data-set="01234">全部 AI 计划</button><button type="button" data-set="">清空</button></div>'+
    roster.map(([name,id],i)=>'<label class="sheet-line"><span><input type="checkbox" value="'+i+'" '+(selected.has(i)?'checked':'')+'> '+name+'</span><small>'+bounds(i).map(clock).join('–')+'</small></label>').join('')+
    '<p class="conflict" role="alert"></p>','应用到排期',()=>{
      const ids=[...popup.querySelectorAll('input:checked')].map(el=>Number(el.value));
      if(ids.includes(5)&&ids.some(i=>i<3)){popup.querySelector('.conflict').textContent='原按摩与分时计划只能选一组';return}
      group.ids=ids;popup.close();groupTools();
      if(group.on){syncGroup();changed();return}
      let data=ranges.get(std).filter(w=>ids.includes(w.pid));
      for(const i of ids)if(!selected.has(i)){const v=seed(i);data.push({pid:i,a:minutes(v.start),b:minutes(v.end),amount:cash(v.fen/100)})}
      ranges.set(std,data.sort((x,y)=>x.pid-y.pid||x.a-y.a));popup.close();render(std);changed()
    });
    popup.querySelector('.sets').onclick=e=>{const ids=e.target.dataset.set;if(ids!=null)popup.querySelectorAll('input').forEach(i=>i.checked=ids.includes(i.value))}
  }
  function times(w){
    const [lo,hi]=bounds(w.pid);
    const opts=(v,start)=>Array.from({length:(hi-lo)/5},(_,i)=>lo+5*(i+(start?0:1))).map(n=>'<option value="'+n+'" '+(n===v?'selected':'')+'>'+clock(n)+'</option>').join('');
    const data=ranges.get(std);
    pop('计划与时段',info(w.pid,w)+'<div class="sheet-line"><label>开始 <select aria-label="开始时间">'+opts(w.a,true)+'</select></label><label>结束 <select aria-label="结束时间">'+opts(w.b,false)+'</select></label></div>'+
    '<div class="sheet-line"><button type="button" class="add-window">＋ 同计划时段</button><span>每 5 分钟一档</span></div><p class="conflict" role="alert"></p>','应用时段',()=>saveTime(false));
    popup.querySelector('.add-window').onclick=()=>saveTime(true);
    function saveTime(extra){
      const [a,b]=[...popup.querySelectorAll('select')].map(e=>Number(e.value));
      const msg=popup.querySelector('.conflict');
      if(!allowed(data,w,a,b)){msg.textContent='请检查起止时间或同计划重叠时段';return}
      let focus=w;
      if(extra){
        const used=data.filter(v=>v.pid===w.pid&&v!==w).concat({a,b}).sort((x,y)=>x.a-y.a);
        let from=lo;
        for(const x of used){if(from<x.a)break;from=x.b}
        if(from>=hi){msg.textContent='经营宝时段已排满，请先缩短时段再添加';return}
        focus={pid:w.pid,a:from,b:Math.min(hi,from+60,used.find(x=>x.a>from)?.a??hi),amount:''};data.push(focus)
      }
      applyHold(w.pid);Object.assign(w,{a,b});data.sort((x,y)=>x.pid-y.pid||x.a-y.a);popup.close();render(std,focus);changed();
      if(extra)std.querySelectorAll('[data-slot-budget]')[data.indexOf(focus)].focus()
    }
  }
  const pidFor=id=>roster.findIndex(p=>p[1]===id);
  const alias=i=>roster[i][1];
  function decodeGroup(view){
    const g=view.group;
    view.rows.standard.windows=view.rows.standard.windows.map(({id,...w})=>({...w,pid:pidFor(id)}));
    return {...g,spans:linked.sharedRanges(g,current),ids:g.ids.map(pidFor),held:g.held.map(pidFor)}
  }
  const overviewList=document.createElement('details');
  overviewList.className='campaign-list';
  slot.append(overviewList);
  function drawCampaigns(data){
    const m=data.multi;
    overviewList.hidden=!m;
    if(!m)return;
    const entries=roster.map(([name,id])=>{
      const v=m.metrics?.[id];
      const slot=m.live?.group.ids.includes(id);
      const note=slot?(m.live.group.held.includes(id)||m.live.group.paused?'暂停排期':
        !m.live.rows.standard.windows.some(w=>w.id===id)?'无时段':m.allowed?'已排期':'未授权'):
        id==='standard'&&data.automatic&&data.rows.standard.windows.length?'已排期':'未纳入';
      const item=m.summary?.items.find(item=>item.id===id);
      const state=v?((Date.now()-Date.parse(data.day+'T'+v.last+'+08:00')>300000?'上次 ':'')+(item?.selected?item.phase:v.status))+' · '+v.last+'　'+(v.clicks??'—')+' 点击　'+price(v.spent)+(item?.selected?' / '+price(item.budget):''):'今日未核实';
      return '<div class="sheet-line"><b>'+name+'</b><span>'+escapeBusinessMetric(state)+'</span><span>'+note+'</span></div>'
    });
    const verified=roster.filter(p=>m.metrics?.[p[1]]).length;
    overviewList.innerHTML='<summary>标准版计划 · 今日已采集 '+verified+' / '+roster.length+(m.staged?' · 有草稿':'')+
      (m.live?' · 托管预算 '+price(m.live.rows.standard.fen):'')+'</summary>'+entries.join('');
  }
  function reviewGroup(rows){
    const slots=rows.standard.windows;
    if(!slots.length)throw Object.assign(Error('请先选择统一时段内可投的计划'),{input:cap});
    if(slots.some(w=>!w.fen))throw Object.assign(Error('请提高日预算或减少时段，每段至少分配 ¥0.01'),{input:cap});
    if(automatic.checked&&rows.fast.windows.some(w=>!w.fen))
      throw Object.assign(Error('请填写极速推时段预算'),{input:fast.querySelector('.plan-channel input')});
    const auto=automatic.checked;
    const ids=group.ids.map(alias);
    const held=group.held.map(alias).filter(id=>ids.includes(id));
    const body={day:current,version:revision,stageVersion:multi.stageVersion,automatic:auto,
      group:{...group,ids,held},rows:{...rows,standard:{...rows.standard,windows:slots.map(({pid,...w})=>({id:alias(pid),...w}))}}};
    const all=[...rows.fast.windows,...slots];
    const options=[...new Set([0,540,720,810,960,1200,...all.flatMap(w=>[minutes(w.start),minutes(w.end)])])].sort((a,b)=>a-b);
    pop(current+' · 启停预演','<div class="sheet-line"><b>日预算 '+total(rows)+'</b><span>已分配 '+money(all.reduce((s,w)=>s+(w.fen||0),0))+'</span></div>'+
      '<label class="sheet-line">查看时间<select aria-label="查看时间">'+options.map(n=>'<option '+(n===810?'selected':'')+'>'+clock(n)+'</option>').join('')+'</select></label>'+
      '<div class="preview-rows"></div><p>'+(auto?'将替换该日的极速推及标准版排期，按预算、状态和授权重新核验。':'仅保存草稿，不修改生效排期或经营宝状态。')+'</p><p role="alert" class="conflict"></p>',
      auto?'确认保存并托管':'保存草稿',async()=>{
        if(busy||!revision||current!==body.day||revision!==body.version)return;
        busy=true;
        const buttons=popup.querySelectorAll('button');
        buttons.forEach(b=>b.disabled=true);
        let saved;
        try{
          saved=await apiRequest('../api/promotion?multi=1',{method:'POST',body:JSON.stringify(body),signal:AbortSignal.timeout(10000)});
          if(auto)revision=saved.version;else multi.stageVersion=saved.stageVersion;
          const live=await api(current);
          if(auto?live.version!==saved.version:live.multi.stageVersion!==saved.stageVersion)throw Error();
          popup.close();editor.close();
          refreshBoard(auto?live:{day:null});
          showToast(current+(auto?' 已保存托管排期':' 多计划草稿已保存，现有排期不变'))
        }catch(e){
          if(saved||!e.status||e.status===409){revision=null;submit.disabled=true}
          popup.querySelector('.conflict').textContent=e.status&&!saved?e.message:'保存结果待核对，请重新打开配置确认';
        }finally{busy=false;buttons.forEach((b,i)=>b.disabled=!!i&&!revision)}
      });
    const slider=popup.querySelector('select');
    slider.onchange=()=>{
      const t=slider.value;
      popup.querySelector('.preview-rows').innerHTML=[null,...group.ids].map(i=>{
        const list=all.filter(w=>(w.pid??null)===i).sort((x,y)=>x.start.localeCompare(y.start));
        const active=list.find(w=>w.start<=t&&t<w.end),next=list.find(w=>w.start>t);
        const stop=i!==null&&(group.paused||group.held.includes(i));
        const state=stop?'暂停排期':active?'计划投放 · '+price(active.fen):next?'下一段 '+next.start:list.length?'时段结束':'无投放时段';
        return '<div class="sheet-line"><b>'+(i==null?'极速推':roster[i][0])+'</b><span>'+state+'</span></div>'
      }).join('')
    };
    slider.onchange();
  }
  popup.oncancel=e=>{if(busy)e.preventDefault()};
  function total(rows) {
    const values=Object.values(rows).map(r=>r.fen);
    return values.every(Number.isInteger)?money(values.reduce((a,b)=>a+b,0)):'待补全';
  }
  function update(data) {
    if (!button.isConnected) return;
    if (editor.open && current < beijingDay()) {
      if(popup.open&&!busy)popup.close();
      revision=null; submit.disabled=true;
      error.textContent='已跨日，请选择今天或未来日期';
    }
    if (!data || data.day !== beijingDay()) {
      summary.textContent='读取中';
      progress.draw();
      return;
    }
    progress.draw();
    drawCampaigns(data);
    if(editor.open && revision && !drag && JSON.stringify(rawHistory)!==JSON.stringify(data.hourly)) drawHistory(data.hourly);
    summary.textContent=({preview:'待设置',manual:'已保存',auto:'来自 Get2Work'}[data.mode]+' · '+total(data.multi?.live?.rows??data.rows));
  }
  const minutes=v=>60*Number(v.slice(0,2))+Number(v.slice(3));
  const clock=n=>[Math.floor(n/60),n%60].map(v=>String(v).padStart(2,'0')).join(':');
  const clamp=(n,lo,hi)=>Math.min(hi,Math.max(lo,n));
  const fraction=(e,el)=>{
    const rect=el.getBoundingClientRect();
    return clamp((e.clientX-rect.left)/rect.width,0,1);
  };
  let history,rawHistory;
  const axis=form.querySelector('.shared-axis');
  const tracks=new Map([...axis.querySelectorAll('[data-track]')].map(el=>[el.dataset.track,el]));
  const track=field=>tracks.get(field.dataset.channel);
  const caption=axis.querySelector('.axis-caption');
  const ticks=axis.querySelectorAll('.plan-scale span');
  const focusBand=axis.querySelector('.axis-focus');
  let pickedField;
  const adStats=new Map();
  function slotMetrics(field,w) {
    const pid=field===std?w?.pid:null;
    const own=pid!=null&&pid<5?adStats.get(alias(pid))?.stats(w):null;
    const result=own??(pid===3||pid===4?null:w&&adStats.get(field)?.stats(w));
    const clicks=result?.clicks;
    const metric=planMetric(field.dataset.channel,result);
    const ratio=result?.estimated?null:result?.ordersPer100;
    const prefix=result?.estimated?'≈':'';
    return {
      reference:!own&&pid!=null&&pid<3,
      ratio:ratio==null?'—':prefix+(ratio>0 && ratio<.005?'<0.01':ratio.toFixed(2)),
      clicks:clicks==null?'—':prefix+(clicks>0 && clicks<.05?'<0.1':String(Math.round(clicks*10)/10)),
      amount:metric==null?'—':prefix+price(metric),
      estimated:!!result?.estimated
    };
  }
  // Report buckets are whole hours. A partial edge contributes between zero
  // and its entire count. Count each touched bucket at most once per window.
  function rangeStats({a,b}) {
    return ['visit','buy','redeem'].map(key=>{
      if(!history?.[key] || a>=b)return '—';
      let low=0,high=0;
      for(let i=Math.floor(a/60);i<Math.ceil(b/60);i++){
        const n=history[key]?.[i];
        if(!Number.isFinite(n) || n<0)return '—';
        high+=n;
        if(a<=i*60 && (i+1)*60<=b)low+=n;
      }
      const approx=key!=='redeem' && history.estimated?'≈':'';
      const num=n=>n>0&&n<.05?'<0.1':String(Math.round(n*10)/10);
      return approx+(low===high?num(low):num(Math.floor(low*10+1e-8)/10)+'–'+num(Math.ceil(high*10-1e-8)/10));
    });
  }
  // All three lanes read the same selection. The store is counted once.
  function showMetrics(field,w,mode='range') {
    const valid=w && w.a<w.b;
    const label=mode==='error'?'时段无效':mode==='day'?'全天'+method.selectedOptions[0].textContent:valid?format(w):'选择时段';
    const daily=(mode==='day' || history?.dailyOnly) && history?.dailySummary;
    const values={shop:daily|| (valid?rangeStats(w):['—','—','—'])};
    const shopLegend=axis.querySelector('[data-values=shop]');
    shopLegend.classList.toggle('full-day',!!daily);
    shopLegend.querySelector('strong').dataset.unit=daily?'全日':'人次';
    let note='';
    for(const f of fields){
      const stats=slotMetrics(f,w);
      values[f.dataset.channel]=[stats.clicks,stats.amount];
      if(stats.estimated)note='广告按分钟估算';
    }
    caption.querySelector('strong').textContent=label;
    caption.querySelector('span').textContent=note;
    focusBand.hidden=!valid || mode==='day';
    ticks.forEach((tick,hour)=>tick.classList.toggle('boundary',!focusBand.hidden && (hour*60===w.a || hour*60===w.b)));
    if(valid){
      focusBand.style.left=w.a/14.4+'%';
      focusBand.style.width=(w.b-w.a)/14.4+'%';
    }
    axis.classList.toggle('inspecting',mode==='hour');
    const text=[label,note,daily?'全日访问和下单按人数，核销按人次':'人次'];
    for(const [key,counts] of Object.entries(values)){
      const legend=axis.querySelector('[data-values="'+key+'"]');
      legend.querySelectorAll('b').forEach((b,i)=>{
        b.textContent=counts[i];
        b.classList.toggle('missing',counts[i]==='—');
      });
      text.push(lanes[key],...Array.from(legend.querySelectorAll('span'),span=>span.textContent));
    }
    for(const rail of tracks.values()){
      rail.setAttribute('aria-valuenow',valid?Math.floor(w.a/60):0);
      rail.setAttribute('aria-valuetext',text.filter(Boolean).join('，'));
    }
    if(drag && field){
      const index=ranges.get(field).indexOf(drag.w);
      field.querySelectorAll('.plan-slots>[data-row]').forEach((row,i)=>row.classList.toggle('tracking',i===index));
      field.classList.add('tracking');
    } else {
      for(const f of fields){
        f.classList.remove('tracking');
        const index=mode==='range'&&field===f?(lockedRail(f)?
          group.spans.findIndex(s=>s.a<=w.a&&s.b>=w.b):(ranges.get(f)||[]).indexOf(w)):-1;
        track(f).querySelectorAll('.band').forEach((band,i)=>band.classList.toggle('selected',i===index));
      }
    }
  }
  function inspect(field,h) {
    const a=clamp(h,0,23)*60;
    showMetrics(field,{a,b:a+60},'hour');
  }
  function restore() {
    const picked=pickedField?.querySelector('.plan-slots .selected [data-pick]');
    const w=picked && ranges.get(pickedField)?.[+picked.dataset.pick];
    if(w)showMetrics(pickedField,w);
    else showMetrics(null,{a:0,b:1440},'day');
  }
  const ref=form.querySelector('.traffic-ref');
  const [mode,period,method]=ref.querySelectorAll('select');
  const head=ref.querySelector('.hour-head small');
  const estimate=ref.querySelector('.hour-head button');
  const summaryDay=ref.querySelector('.ref-summary');
  const table=form.querySelector('.ref-days');
  const rangesByMode={official:[7,30],recent:[5,10,14,30],same:[4,6,8,12],group:[14,28,56]};
  const storageKey='happyspa.traffic.v1';
  let estimating=false;
  function options(length) {
    period.replaceChildren(...rangesByMode[mode.value].map(n=>new Option('近'+n+(mode.value==='same'?'周':'天'),n)));
    if(rangesByMode[mode.value].includes(Number(length)))period.value=length;
    method.options[1].disabled=mode.value==='official';
    if(method.options[1].disabled && method.value==='weighted')method.value='avg';
  }
  let savedRef;
  try{savedRef=JSON.parse(localStorage.getItem(storageKey))}catch{}
  if(Object.hasOwn(rangesByMode,savedRef?.mode))mode.value=savedRef.mode;
  options(savedRef?.length);
  const footer=form.querySelector('.plan-bottom');
  const back=form.querySelector('.ref-return');
  const backButton=back.querySelector('button');
  function showDetails(visible) {
    table.hidden=back.hidden=!visible;
    footer.hidden=visible;
    ref.querySelector('h3').textContent=visible?'每日明细':'历史表现';
    summaryDay.setAttribute('aria-expanded',String(visible));
    if(visible)table.scrollTop=0;
  }
  function returnToAxis() {
    showDetails(false);
    summaryDay.focus({preventScroll:true});
  }
  ref.onchange=e=>{
    if(e.target===mode)options();
    estimating=false;
    if(!table.hidden)table.scrollTop=0;
    try{localStorage.setItem(storageKey,JSON.stringify({mode:mode.value,length:period.value}))}catch{}
    drawHistory(rawHistory);
  };
  estimate.onclick=()=>{estimating=!estimating;drawHistory(rawHistory)};
  summaryDay.onclick=()=>{
    if(busy)return;
    showDetails(true);
    backButton.focus({preventScroll:true});
  };
  backButton.onclick=returnToAxis;
  function weekdayRows({dates,history:series,samples,measured,redemptions}) {
    if (!measured && !redemptions.length) return;
    const label=method.value==='avg'?'平均':method.value==='total'?'合计':'加权平均';
    const stamp=day=>day.slice(5).replace('-','/');
    const stat=n=>n==null?'—':n>0&&n<.05?'&lt;0.1':String(Math.round(n*10)/10);
    const hours=Array.from({length:24},(_,i)=>{
      const detail=dates.map(day=>{
        const item=samples.find(x=>x.row.day===day)?.row;
        const redeem=redemptions.find(x=>x.row.day===day)?.row.redeem[i];
        return '<div class="weekday-line"><span>'+stamp(day)+'</span><span>'+(item?.visit[i]??'—')+'</span><span>'+(item?.buy[i]??'—')+'</span><span>'+(redeem??'—')+'</span></div>';
      }).join('');
      return '<button type="button" class="weekday-line" aria-expanded="false"><span>'+clock(i*60)+'–'+clock((i+1)*60)+'</span><b>'+
        stat(series.visit?.[i])+'</b><b>'+stat(series.buy?.[i])+'</b><b>'+stat(series.redeem?.[i])+'</b></button><section hidden>'+detail+'</section>';
    }).join('');
    table.insertAdjacentHTML('beforeend','<div class="weekday-line"><span>时段 · '+label+'</span><span>访问</span><span>下单</span><span>核销</span></div>'+hours);
  }
  function reference(h) {
    const dow=new Date(current).getUTCDay();
    mode.options[2].textContent='只看周'+'日一二三四五六'[dow];
    mode.options[3].textContent=[0,6].includes(dow)?'仅周末':'仅周一至五';
    const d=s=>s.slice(5).replace('-','/');
    const number=n=>n==null?'—':n>0&&n<.05?'&lt;0.1':String(Math.round(n*10)/10);
    summaryDay.hidden=estimate.hidden=true;
    head.textContent='暂无分时客流';
    if(!h)return null;
    if(!h.samples){
      if(mode.value==='same')return null;
      if(h.days?.length)head.textContent='分时合计 · '+h.days.length+' 天';
      return h;
    }
    const r=trafficReference(h,current,mode.value,Number(period.value),method.value,estimating);
    const {dates,history:series,daily,estimated}=r;
    series.dates=dates;
    // Daily UVs are separate observations. Never distribute them over the 24 hours.
    if(r.dailyCount && !series.days.length && !series.redeem){
      series.dailyOnly={count:r.dailyCount,days:dates.length};
    }
    if(daily.length || (r.dailyCount && !series.days.length)){
      series.dailySummary=[r.detailSummary.visit,r.detailSummary.buy,r.detailSummary.redeem].map(x=>x==null?'—':x>0&&x<.05?'<0.1':String(Math.round(x*10)/10));
    }
    const count=dates.length;
    const span=d(dates.at(-1))+'–'+d(dates[0]);
    const coverage=series.days.length;
    const rows=adRows(h);
    const [fastDays,standardDays]=['fast','standard'].map(key=>adReference(rows,dates,'total',key).count);
    const allDay={a:0,b:1440};
    const gaps=coverage===count && r.redemptions.length===count && fastDays===count && standardDays===count && !estimated && (!daily.length || daily.length===count)?'':
      ' · 访问/下单分时 '+coverage+'/'+count+(estimated?'（估算 '+estimated+' 天）':'')+
      ' · 核销 '+r.redemptions.length+'/'+count+
      (fastDays===standardDays?' · 广告 '+fastDays+'/'+count:' · 极速推 '+fastDays+'/'+count+' · 标准版 '+standardDays+'/'+count)+
      (daily.length && daily.length!==coverage?' · 全日 '+daily.length+'/'+count:'');
    head.textContent=span+gaps;
    head.title='分时按人次，核销按服务开始时间统计。非整点显示范围。≈ 表示广告数据按重叠分钟估算。';
    estimate.hidden=!r.canEstimate;
    estimate.textContent=estimated?'仅实测':'估算缺口';
    estimate.setAttribute('aria-pressed',String(!!estimated));
    ref.classList.toggle('estimating',!!estimated);
    summaryDay.hidden=false;
    const totals=[...dates.map(day=>({day,dates:[day],method:'total'})),
      {day:null,dates,method:method.value}];
    const same=mode.value==='same';
    table.classList.toggle('by-weekday',same);
    table.innerHTML='<div><span>日期</span><span>全日访问</span><span>全日下单</span><span>全日核销</span>'+(same?'<span>访问/下单分时</span>':'')+'<span>极速点击</span><span>极速消耗</span><span>标准点击</span><span>标准均价</span></div>'+
      totals.map(item=>{
        const hours=item.day?(r.samples.some(x=>x.row.day===item.day)?'完整':'缺失'):coverage+'/'+count;
        const stat=item.day?h.daily?.find(row=>row.day===item.day):r.detailSummary;
        const redeem=item.day?r.redemptions.find(x=>x.row.day===item.day)?.row.redeem.reduce((a,b)=>a+b,0):stat.redeem;
        const result=key=>adReference(rows,item.dates,item.method,key).stats(allDay);
        const fast=result('fast'), standard=result('standard');
        return `<div><span>${item.day?d(item.day):method.selectedOptions[0].textContent}</span><b>${number(stat?.visit)}</b><b>${number(stat?.buy)}</b><b>${number(redeem)}</b>${same?'<span>'+hours+'</span>':''}<b>${number(fast?.clicks)}</b><b>${price(fast?.spent)}</b><b>${number(standard?.clicks)}</b><b>${price(standard?.cpc)}</b></div>`;
      }).join('')+'<p>访问、下单全日按人数，分时按人次。核销按服务开始时间计人次。各项按有记录的日期统计，— 表示缺失。非整点显示范围。广告非整点时段按重叠分钟估算。标准版均价按花费除以点击次数计算。'+
      (method.value==='weighted'?'越近的日期权重越大，花费与点击同步加权。':'')+
      (estimated?'缺失的访问、下单按近 7 天分时占比估算。':'')+'</p>';
    if(same)weekdayRows(r);
    return series;
  }
  function drawHistory(data) {
    rawHistory=data;
    const h=history=reference(data);
    if(summaryDay.hidden && !table.hidden)showDetails(false);
    for(const [,id] of roster)adStats.set(id,adReference(adRows(data),h?.dates||[],method.value,id));
    const charts=fields.map(field=>{
      const ads=adReference(adRows(data),h?.dates||[],method.value,field.dataset.channel);
      adStats.set(field,ads);
      const hours=Array.from({length:24},(_,i)=>ads.stats({a:60*i,b:60*(i+1)}));
      return [hours.map(x=>x?.clicks),hours.map(x=>planMetric(field.dataset.channel,x))];
    });
    // Clicks share one scale. Spend and CPC have separate units and scales.
    const clickMax=Math.max(1,...charts.flatMap(c=>c[0]).filter(Number.isFinite));
    const clickLimit=clickMax<10?Math.ceil(clickMax):Math.ceil(clickMax/5)*5;
    const plot=(rail,values,max)=>{
      const shop=rail.dataset.track==='shop';
      const scale=rail.querySelector('.lane-scale');
      const labeled=shop?values.some(v=>v?.some(Number.isFinite)):values[0]?.some(Number.isFinite);
      scale.textContent=!labeled?'':shop?String(Math.ceil(max[0])):'¥'+max[1]/100;
      scale.dataset.clickLimit=!shop && labeled?max[0]+'次':'';
      scale.title=shop?'访问、下单、核销':rail.dataset.track==='fast'?'消耗金额（元）':'单次点击均价（元）';
      const fallback=shop && h?.dailyOnly;
      rail.querySelector('.shop-daily')?.remove();
      rail.classList.toggle('no-profile',!!data && !labeled && !fallback);
      if(fallback){
        const info=document.createElement('div');
        info.className='shop-daily';
        info.textContent='全日'+method.selectedOptions[0].textContent+'（'+fallback.count+'/'+fallback.days+' 天）';
        const missing=document.createElement('span');
        missing.textContent='暂无逐小时记录';
        info.append(missing);
        info.title='每日明细可查各日访问和下单人数';
        rail.append(info);
      }
      rail.querySelector('.hour-plot').innerHTML=Array.from({length:24},(_,i)=>{
        const height=(v,k)=>v?'max(2px, '+100*v/max[k]+'%)':'0';
        if(shop)return '<div>'+values.map((v,k)=>`<i style="height:${height(v?.[i],k)}"></i>`).join('')+'</div>';
        const cost=values[1]?.[i];
        const second=
          Number.isFinite(cost) && (cost>0 || values[0][i]>0)?`<em style="bottom:${100*cost/max[1]}%"></em>`:'';
        return `<div><i style="height:${height(values[0]?.[i],0)}"></i>${second}</div>`;
      }).join('');
    };
    axis.classList.toggle('daily-only',!!h?.dailyOnly);
    tracks.get('shop').inert=!!h?.dailyOnly;
    const store=[h?.visit,h?.buy,h?.redeem];
    const cap=Math.ceil(Math.max(1,...store.flat().filter(Number.isFinite)));
    plot(tracks.get('shop'),store,[cap,cap,cap]);
    fields.forEach((field,i)=>{
      const peak=Math.max(1,...charts[i][1].filter(Number.isFinite));
      const step=peak>=10000?5000:peak>=1000?1000:100;
      plot(track(field),charts[i],[clickLimit,Math.ceil(peak/step)*step]);
      field.querySelectorAll('[data-pick]').forEach(b=>updateRow(field,b,ranges.get(field)[+b.dataset.pick]));
    });
    restore();
  }
  table.onclick=e=>{
    const button=e.target.closest('button.weekday-line');
    if(!button)return;
    const detail=button.nextElementSibling;
    detail.hidden=!detail.hidden;
    button.setAttribute('aria-expanded',String(!detail.hidden));
  };
  function updateRow(field,button,w) {
    const ad=slotMetrics(field,w);
    if(group&&field===std){
      const v=ranges.get(std)[+button.dataset.pick],i=v.pid,p=roster[i],t=ad.ratio;
      const bids=bidsFor(p[1]);
      const price=bids.length===1?bids[0].slice(1).map(n=>cash(n/100)).join(' / '):bids.length?bids.length+' 个关键词':'查看计划';
      button.title='查看关键词、创意和时段';
      button.setAttribute('aria-label',p[0]+' '+format(w)+' '+price);
      button.innerHTML='<span class="idcell">'+p[0]+'<time>'+(group.held.includes(i)?'暂停排期 · ':'')+format(w)+'</time></span><b><small>百元单量</small>'+(ad.reference&&t!=='—'?'参 ':'')+t+'</b><b><small>点评 / 美团</small>'+price+'</b>';return
    }
    const [visit,buy,redeem]=rangeStats(w);
    const index=+button.dataset.pick+1;
    const note=ad.estimated?'，广告按分钟估算':'';
    button.setAttribute('aria-label',title(field)+'第'+index+'段 '+format(w)+note+
      '，访问 '+visit+'，下单 '+buy+'，核销 '+redeem+'，百元单量 '+ad.ratio+' 单/百元，点击 '+ad.clicks+'，'+metricLabel[field.dataset.channel]+' '+ad.amount);
    button.title=ad.ratio==='—'?'缺少团购订单数据或时段花费为零':'按经营宝报表时段统计，订单可能来自更早的点击，未必已核销';
    button.innerHTML=`<time>${format(w)}</time><b><small>百元单量</small>${ad.ratio}</b>
      <b><small>历史点击</small>${ad.clicks}</b><b><small>历史${metricLabel[field.dataset.channel]}</small>${ad.amount}</b>`;
  }

  const ranges=new Map();
  const title=f=>channels[f.dataset.channel];
  const format=w=>clock(w.a)+'–'+clock(w.b);
  let drag;
  const expandedPlans=new Set();
  function foldPlans(slots,data){
    // Keep all the native row inputs in order, even when a plan is collapsed.
    const rows=Array.from(slots.children);
    for(const pid of group.ids){
      const matches=rows.filter((_,i)=>data[i].pid===pid);
      if(!matches.length)continue;
      const button=document.createElement('button');
      button.type='button';
      button.className='link-plan';
      const total=matches.reduce((n,row)=>n+Math.round(Number(row.querySelector('input').value)*100),0);
      button.innerHTML='<b>'+roster[pid][0]+'</b><span>'+(group.held.includes(pid)?'暂停 · ':'')+matches.length+' 段</span><strong>'+money(total)+'</strong>';
      const show=expanded=>{
        button.setAttribute('aria-expanded',String(expanded));
        for(const row of matches)row.hidden=!expanded;
      };
      button.onclick=e=>{
        e.stopPropagation();
        if(expandedPlans.has(pid))expandedPlans.delete(pid);else expandedPlans.add(pid);
        show(expandedPlans.has(pid));
      };
      matches[0].before(button);
      show(expandedPlans.has(pid));
    }
  }
  const lockedRail=field=>field===std&&group?.on;
  const railData=field=>lockedRail(field)?group.spans:ranges.get(field);
  function render(field,active=null) {
    const data=ranges.get(field);
    if(active && pickedField && field!==pickedField)pickedField.querySelector('.plan-slots .selected')?.classList.remove('selected');
    track(field).querySelector('.bands').innerHTML=railData(field).map((w,i)=>
      `<div data-lane="${w.pid??0}" title="${w.pid!=null?roster[w.pid][0]:format(w)}" class="band ${active===w?'selected':''}" data-i="${i}" style="left:${w.a/14.4}%;width:${(w.b-w.a)/14.4}%"><i data-end="a"></i><i data-end="b"></i></div>`).join('');
    const slots=field.querySelector('.plan-slots');
    const folded=lockedRail(field)&&group.spans.length>1;
    field.querySelector('.slot-header').hidden=!data.length||folded;
    if(field===std)track(field).classList.toggle('parallel',!!group&&!group.on&&data.some((v,i)=>data.slice(i+1).some(x=>v.a<x.b&&v.b>x.a)));
    slots.innerHTML=data.map((w,i)=>`<span data-row="${i}" class="${active===w?'selected':''}">
      <button type="button" data-pick="${i}"></button>
      <input data-slot-budget="${i}" aria-label="${title(field)}第${i+1}段预算" inputmode="decimal" maxlength="9" placeholder="选填">
      <button type="button" data-del="${i}" aria-label="删除${title(field)}第${i+1}段">×</button></span>`).join('');
    slots.querySelectorAll('[data-slot-budget]').forEach((input,i)=>{input.value=data[i].amount??'';input.readOnly=field===std&&!!group?.on;if(input.readOnly)input.tabIndex=-1});
    if(group&&field===std&&!group.on){group.ids=[...new Set(data.map(w=>w.pid))];const n=bar.querySelector('.chosen');if(n)n.textContent='已选 '+group.ids.length+' 条计划'}
    slots.querySelectorAll('[data-pick]').forEach((b,i)=>updateRow(field,b,data[i]));
    if(folded)foldPlans(slots,data);
    if(active || pickedField===field)pickedField=active?field:null;
    restore();
  }
  function setRanges(field,windows) {
    ranges.set(field,windows.map(w=>({pid:w.pid??null,a:minutes(w.start),b:minutes(w.end),amount:w.fen==null?'':(w.fen/100).toFixed(2)})));
    track(field).classList.remove('adding');
    track(field).querySelector('.tip').textContent='';
    render(field);
  }
  function select(field,w) {
    render(field,w);
    const slots=field.querySelector('.plan-slots');
    slots.insertAdjacentHTML('beforeend',`<div class="fine">${['a','b'].map((side,i)=>`<span><button type="button" data-side="${side}" data-shift="-5" aria-label="${i?'结束':'开始'}提前五分钟">−</button>${i?'结束':'开始'} ${clock(w[side])}<button type="button" data-side="${side}" data-shift="5" aria-label="${i?'结束':'开始'}推迟五分钟">＋</button></span>`).join('')}</div>`);
  }
  function allowed(data,w,a,b) {
    const [lo,hi]=w?.pid!=null?bounds(w.pid):[0,1440];
    return a>=lo&&b<=hi&&a<b&&!data.some(v=>v!==w && (v.pid??null)===(w?.pid??null) && v.a<b && v.b>a);
  }
  for(const field of fields) {
    const rail=track(field);
    const tip=track(field).querySelector('.tip');
    const slots=field.querySelector('.plan-slots');
    let selected;
    field.onclick=e=>{
      const button=e.target.closest('button');
      if(!button || drag || field.disabled || bar.contains(button))return;
      rail.classList.remove('adding');
      tip.textContent='';
      const data=ranges.get(field);
      const {del,pick,side,shift}=button.dataset;
      if(group&&field===std&&button.matches('.plan-add')){addPlans();return}
      if(button===pickMode)return;
      if(button.matches('.distribute')){
        const {fen,sum}=budget(field);
        const empty=data.filter(w=>!w.amount?.trim());
        if(!empty.length || fen==null || sum>=fen)return;
        const rest=fen-sum;
        empty.forEach((w,i)=>{
          const share=Math.floor(rest/empty.length)+(i<rest%empty.length?1:0);
          w.amount=(share/100).toFixed(2);
        });
        render(field,empty[0]);changed();
        slots.querySelectorAll('input')[data.indexOf(empty[0])].focus({preventScroll:true});
      } else if(del!=null){data.splice(+del,1);render(field);changed()}
      else if(pick!=null){
        selected=data[+pick];if(group&&field===std){render(std,selected);group.on?showPlan(selected):times(selected);return}
        select(field,selected);
      } else if(side){
        const next={...selected,[side]:selected[side]+Number(shift)};
        if(!allowed(data,selected,next.a,next.b)) {error.textContent='请检查时段边界或重叠';return}
        Object.assign(selected,next);
        select(field,selected);changed();
        slots.querySelector('[data-side="'+side+'"][data-shift="'+shift+'"]').focus({preventScroll:true});
      } else {
        render(field);
        if(e.detail===0) {
          let a=0;
          for(const w of data){if(w.a>a)break;a=w.b}
          const b=Math.min(a+60,data.find(w=>w.a>a)?.a??1440);
          if(b<=a){error.textContent='没有空余时段';return}
          selected={a,b};data.push(selected);data.sort((x,y)=>x.a-y.a);
          select(field,selected);changed();
          slots.querySelector('[data-side]').focus();return;
        }
        rail.classList.add('adding');
        tip.textContent='在时间轴上拖选';
        rail.scrollIntoView({block:'nearest'});
      }
    };
    const pos=e=>group&&field===std?Math.round(fraction(e,rail)*288)*5:Math.round(fraction(e,rail)*96)*15;
    rail.onpointerdown=e=>{
      if(field.disabled || drag || !e.isPrimary || e.button!==0)return;
      const data=railData(field);
      const band=e.target.closest('.band');
      const w=band && !rail.classList.contains('adding')?data[+band.dataset.i]:null;
      if(group&&!group.on&&field===std&&!w){inspect(field,Math.floor(fraction(e,rail)*24));return}
      const t=pos(e);
      rail.setPointerCapture(e.pointerId);
      const tiny=w && e.pointerType==='touch' && band.getBoundingClientRect().width<42;
      drag={rail,id:e.pointerId,t,w,mode:w?(tiny?'move':e.target.dataset.end||'move'):'new',initial:w?{...w}:null};
      error.textContent='';
      rail.classList.remove('adding');
      tip.textContent='';
      if(w)showMetrics(field,w,'drag');
      else inspect(field,Math.floor(fraction(e,rail)*24));
    };
    rail.onpointermove=e=>{
      if(!drag){
        if(e.pointerType==='mouse' && !field.disabled) inspect(field,Math.floor(fraction(e,rail)*24));
        return;
      }
      if(drag.rail!==rail || drag.id!==e.pointerId)return;
      const {t,w,mode,initial}=drag;
      const at=pos(e);
      if(t===at && !drag.moved)return;
      drag.moved=true;
      let a,b;
      if(!w){a=Math.min(t,at);b=Math.max(t,at)}
      else {
        ({a,b}=initial);
        if(mode==='move'){const shift=clamp(at-t,-a,1440-b);a+=shift;b+=shift}
        else if(mode==='a')a=at;
        else b=at;
      }
      drag.next={a,b};
      const data=railData(field);
      const ok=allowed(data,w,a,b)&&(!lockedRail(field)||(a>=bounds(5)[0]&&b<=bounds(5)[1]));
      rail.classList.toggle('invalid',!ok);
      showMetrics(field,ok?drag.next:null,ok?'drag':'error');
      if(w&&!lockedRail(field))updateRow(field,slots.querySelectorAll('[data-pick]')[data.indexOf(w)],ok?{...w,...drag.next}:w);
      const bag=rail.querySelector('.bands');
      let preview=w?bag.children[data.indexOf(w)]:bag.querySelector('.preview');
      if(!preview){preview=document.createElement('div');preview.className='band preview';bag.append(preview)}
      preview.style.left=Math.min(a,b)/14.4+'%';
      preview.style.width=Math.abs(b-a)/14.4+'%';
      bag.querySelectorAll('.selected').forEach(el=>el.classList.remove('selected'));
      preview.classList.add('selected');
    };
    const endDrag=e=>{
      if(!drag || drag.rail!==rail || drag.id!==e.pointerId)return;
      const {w,next}=drag;
      drag=null;
      tip.textContent='';
      rail.classList.remove('invalid');

      const data=ranges.get(field);
      if(e.type!=='pointerup'){render(field);return}
      if(lockedRail(field)){
        const spans=group.spans.slice();
        if(!next){
          if(w)bar.querySelectorAll('[data-edge=a]')[spans.indexOf(w)]?.focus();
          else inspect(field,Math.floor(fraction(e,rail)*24));
          return;
        }
        if(w)spans[spans.indexOf(w)]=next;else spans.push(next);
        commitSpans(spans.sort((x,y)=>x.a-y.a));return;
      }
      if(group&&!next&&field===std&&w){render(std,w);times(w);return}
      if(!next && w && e.clientY>=rail.getBoundingClientRect().bottom-22){
        selected=w;select(field,w);
        if(e.pointerType==='touch')slots.querySelector('.fine').scrollIntoView({block:'nearest'});
        return;
      }
      if(!next){inspect(field,Math.floor(fraction(e,rail)*24));return}
      if(!next || !allowed(data,w,next.a,next.b)) {
        render(field);
        if(next)error.textContent='请避开已有时段，结束时间须晚于开始时间';
        return;
      }
      if(w)Object.assign(w,next);else data.push(next);
      data.sort((x,y)=>(x.pid??0)-(y.pid??0)||x.a-y.a);
      render(field,w||next);changed();
    };
    rail.onpointerup=rail.onpointercancel=rail.onlostpointercapture=endDrag;
    rail.onpointerleave=e=>{if(!drag && e.pointerType==='mouse')restore()};
    slots.onfocusin=e=>{
      if(!e.target.matches('[data-slot-budget]'))return;
      if(pickedField && pickedField!==field)pickedField.querySelector('.plan-slots .selected')?.classList.remove('selected');
      pickedField=field;
      const i=+e.target.dataset.slotBudget;
      slots.querySelectorAll('[data-row]').forEach(row=>row.classList.toggle('selected',+row.dataset.row===i));
      slots.querySelector('.fine')?.remove();
      showMetrics(field,ranges.get(field)[i]);
    };
    slots.onmouseover=e=>{
      const row=e.target.closest('[data-pick]');
      if(!drag && row)showMetrics(field,ranges.get(field)[+row.dataset.pick]);
    };
    slots.onmouseleave=()=>{if(!drag)restore()};
  }
  const shopTrack=tracks.get('shop');
  shopTrack.onpointermove=shopTrack.onpointerdown=e=>{
    if(!drag && revision)inspect(null,Math.floor(fraction(e,shopTrack)*24));
  };
  shopTrack.onpointerleave=e=>{if(!drag && e.pointerType==='mouse')restore()};
  for(const rail of tracks.values()){
    rail.onkeydown=e=>{
      if(!['ArrowLeft','ArrowRight'].includes(e.key) || drag)return;
      e.preventDefault();
      inspect(null,Number(rail.getAttribute('aria-valuenow'))+(e.key==='ArrowLeft'?-1:1));
    };
  }
  function amount(input,value=input.value) {
    const v=value.trim();
    if(!v)return null;
    if(input.dataset.bid && Number(v)===0)
      throw Object.assign(Error(input.getAttribute('aria-label')+'须大于零，或留空待定'),{input});
    if(!/^\d{1,6}(\.\d{1,2})?$/.test(v))
      throw Object.assign(Error('请检查'+input.getAttribute('aria-label')+'，金额最多两位小数'),{input});
    return Math.round(Number(v)*100);
  }
  function budget(f) {
    const cap=f.querySelector('.plan-channel input');
    const fen=amount(cap);
    const inputs=f.querySelectorAll('[data-slot-budget]');
    const windows=ranges.get(f).map((w,i)=>{
      const slot={...(group&&f===std?{pid:w.pid}:{}),start:clock(w.a),end:clock(w.b)};
      if(w.amount?.trim())slot.fen=amount(inputs[i],w.amount);
      return slot;
    });
    const sum=windows.reduce((s,w)=>s+(w.fen??0),0);
    if(fen==null && windows.some(w=>w.fen!=null))
      throw Object.assign(Error('请填写'+title(f)+'日预算'),{input:cap});
    if(fen!=null && sum>fen)throw Object.assign(Error(title(f)+'超出日预算 '+money(sum-fen)),{input:cap});
    return {fen,windows,sum};
  }
  function read() {
    const rows={};
    for(const f of fields){
      const key=f.dataset.channel;
      const {fen,windows}=budget(f);
      rows[key]={fen,windows};
      if(key==='standard')rows[key].bids=Object.fromEntries([...f.querySelectorAll('[data-bid]')].map(i=>[i.dataset.bid,amount(i)]));
    }
    return rows;
  }
  function showTotal() {
    for(const f of fields){
      const line=f.querySelector('.allocation span');
      const distribute=f.querySelector('.distribute');
      distribute.hidden=true;
      try {
        const {fen,sum,windows}=budget(f);
        line.textContent=fen==null?'':!windows.length?'未设置时段':
          '已分配 '+money(sum)+' · 待分配 '+money(fen-sum);
        line.classList.toggle('pd-warn',windows.length>0 && fen>sum);
        line.classList.remove('over');
        const empty=windows.filter(w=>w.fen==null);
        distribute.hidden=!empty.length || fen==null || sum>=fen;
        distribute.textContent=empty.length===1?'填入剩余':'均分剩余';
        distribute.title='只分配给未填写的时段';
      } catch(e) {
        line.textContent=e.message;
        line.classList.remove('pd-warn');
        line.classList.add('over');
      }
    }
    const label=form.querySelector('.plan-total strong');
    try {label.textContent=total(read())} catch {label.textContent='—'}
  }
  function changed() {
    dirty=true;
    error.textContent='';
    form.querySelector('[aria-invalid]')?.removeAttribute('aria-invalid');
    showTotal();
  }
  async function open(day,prefer=null) {
    const id=++request;
    current=day;
    undoSpans=null;group=null;expandedPlans.clear();
    date.min=beijingDay();
    date.value=day;
    date.previousElementSibling.textContent=day+'  ▾';
    revision=null;
    manual.disabled=automatic.disabled=true;
    submit.disabled=true;
    dirty=false;
    error.textContent='';
    source.textContent='读取中…';
    pickedField=null;
    estimating=false;showDetails(false);
    drawHistory(null);
    form.querySelector('.plan-body').scrollTop=0;
    form.querySelector('[aria-invalid]')?.removeAttribute('aria-invalid');
    fields.forEach(f=>{
      f.disabled=true;
      f.querySelectorAll('input').forEach(i=>i.value='');
      setRanges(f,[]);
    });
    showTotal();
    try {
      const data=await api(day);
      if(data.multi&&!linked)linked=await import('./linked-slots.mjs');
      if (!editor.open || id!==request) return;
      if(data.day!==day) throw Error('日期不符');
      multi=data.multi;
      const view=multi?.staged||multi?.live;
      group=null;
      if(multi&&(prefer??!!(view||data.mode==='preview'))){
        group=view?decodeGroup(view):defaultGroup(day);
        if(view)data.rows=view.rows;
        else data.rows.standard.windows=[];
        data.automatic=!!(multi.live&&!multi.staged&&multi.allowed);
        data.canSchedule=multi.allowed;
      }
      groupTools();
      revision=data.version;
      canSchedule=!!data.canSchedule;
      automatic.checked=data.automatic ?? (data.mode!=='manual' && canSchedule);
      manual.checked=!automatic.checked;
      manual.disabled=false;
      automatic.disabled=!canSchedule;
      actionLabel();
      drawHistory(data.hourly);
      source.textContent=group?(multi.staged?'多计划草稿 · 未生效':multi.live?'当前托管排期':''):data.mode==='auto'?data.source:'';
      for (const field of fields) {
        const row=data.rows[field.dataset.channel];
        const money=field.querySelector('input');
        money.value=row.fen==null?'':(row.fen/100).toFixed(2);
        field.querySelectorAll('[data-bid]').forEach(i=>{
          const bid=row.bids[i.dataset.bid];
          i.value=bid==null?'':(bid/100).toFixed(2);
        });
        setRanges(field,row.windows);
        field.disabled=false;
      }
      syncGroup();pickedField=null;
      restore();
      showTotal();
      submit.disabled=false;
    } catch(e) {
      if(id===request) {source.textContent='';error.textContent=e.status || e.input ? e.message : '配置读写失败，请检查连接后重试'}
    }
  }
  date.onclick=()=>{
    if(date.showPicker && !date.disabled) {
      try {date.showPicker()} catch {}
    }
  };
  date.onchange=()=>{
    if(!date.value || !date.validity.valid || (dirty && !confirm('放弃当前修改并切换日期？'))) {date.value=current;return}
    open(date.value);
  };
  form.oninput=e=>{
    const field=e.target.closest('fieldset');
    if(!field||bar.contains(e.target))return;
    if(e.target===cap&&group?.on)syncGroup();
    const i=e.target.dataset.slotBudget;
    if(i!=null)ranges.get(field)[+i].amount=e.target.value;
    changed();
  };
  async function editPlan(channel) {
    method.value='avg';
    editor.showModal();
    await open(beijingDay());
    if(channel && editor.open && revision) {
      const field=fields.find(f=>f.dataset.channel===channel);
      const inputs=[...field.querySelectorAll('[data-slot-budget]')];
      (inputs.find(i=>!i.value)||inputs[0]||field.querySelector('.plan-channel input')).focus();
    }
  }
  pickMode.onclick=()=>{
    if(!dirty||confirm('放弃当前修改并切换配置？'))open(current,!group)
  };
  button.onclick=()=>editPlan();
  footer.querySelector('.plan-actions [type=button]').onclick=()=>{if (!busy) editor.close()};
  editor.oncancel=e=>{
    if(busy || !table.hidden)e.preventDefault();
    if(!table.hidden)returnToAxis();
  };
  form.onsubmit=async e=>{
    e.preventDefault();
    if (!table.hidden || !revision || busy || drag || date.value!==current) return;
    try {
      const rows=read();
      if(group){reviewGroup(rows);return}
      busy=submit.disabled=date.disabled=true;
      fields.forEach(f=>f.disabled=true);
      manual.disabled=automatic.disabled=true;
      const saved=await api(null,{day:current,version:revision,rows,automatic:automatic.checked});
      editor.close();
      if(button.isConnected) refreshBoard({...saved,rows,automatic:automatic.checked});
    } catch(e) {
      error.textContent=e.status || e.input ? e.message : '配置读写失败，请检查连接后重试';
      if(e.input) {
        e.input.setAttribute('aria-invalid','true');
        e.input.focus();
        e.input.scrollIntoView({block:'nearest'});
      }
    }
    finally {manual.disabled=false;automatic.disabled=!canSchedule;busy=submit.disabled=date.disabled=false;fields.forEach(f=>f.disabled=false)}
  };
  return {update,tick:progress.tick,close(){popup.remove();overviewList.remove();editor.remove();progress.remove()}};
}

const el = id => document.getElementById(id);
const overview = el('promotionOverview');
const detail = el('operationsDetail');
const refresh = el('refreshOperations');
const status = el('operationsStatus');

const esc = v => escapeBusinessMetric(v);
const yuan = n => Number.isFinite(n) ? '¥' + (n/100).toFixed(2) : '—';
const qty = n => Number.isFinite(n) ? n : '—';
let board, draft, timer, request, active=true;

const verificationBar = el('promotionVerification');
const verifyButton = el('verifyPromotion');
const verifyLabel = el('verificationLabel');
const verifyCountdown = el('verificationCountdown');
const verifySchedule = el('verificationSchedule');
const verifyMessage = el('verificationMessage');
let sending = false;
const inProgress = () => ['queued','running'].includes(board?.verification?.state);

function showVerification() {
    const task = board?.verification;
    const cooldown = Math.max(0,Math.ceil(((task?.retryAt || 0)-Date.now())/1000));
    verifyButton.disabled = !board || sending || inProgress() || cooldown>0;
    verifyLabel.textContent = sending ? '提交中…' : inProgress() ? '核验中…' : '立即核验';
    const countdown = !sending && !inProgress() && cooldown ? cooldown+'s' : '';
    if(verifyCountdown.textContent!==countdown){
        const restore=captureScroll();
        verifyCountdown.textContent=countdown;
        restore();
    }
}
async function verifyPromotion() {
    if (!active || verifyButton.disabled || board?.day!==beijingDay()) return;
    const current = draft;
    sending=true;
    showVerification();
    verifyMessage.textContent='正在提交核验请求…';
    try {
        const task=await apiRequest('../api/promotion?verify=1',{method:'POST',body:'{}',signal:AbortSignal.timeout(10000)});
        if (current!==draft || !board) return;
        board.verification=task;
        renderPromotion();
        await load();
    } catch {
        if (current===draft) {
            verificationBar.dataset.warning=true;
            verifyMessage.textContent='未确认请求结果，请刷新查看。';
        }
    } finally {
        if (current===draft) {sending=false; showVerification()}
    }
}
verifyButton.onclick=verifyPromotion;
function renderVerification(plans,outdated,missing) {
    const task=board.verification;
    const state=task?.state;
    const scheduled=task?.trigger==='scheduled';
    const next=task?.nextAt;
    const adaptive=task?.background && task.intervalSeconds<60;
    const interval=adaptive?'托管核验间隔至少 '+task.intervalSeconds+' 秒':
        task?.background ? '后台每 '+task.intervalSeconds/60+' 分钟核验' : '';
    verifySchedule.title=interval;
    verifySchedule.textContent=!task?.background ? '未收到后台心跳'
        : adaptive ? '托管核验 ≥ '+task.intervalSeconds+' 秒'
        : next>Date.now() ? '下次约 '+clockAt(next).slice(0,5) : interval;
    verifySchedule.dataset.offline=!task?.background;
    const messages={
        queued:'已提交，等待采集端接收…',
        running:(scheduled?'定时':'手动')+'核验中，正在读取经营宝计划…',
        failed:'核验失败，请检查经营宝登录和数据回传。',
        timeout:'核验超时，请检查后台采集程序。'
    };
    const time=plans.map(p=>p.last).sort()[0];
    const label=state==='verified' ? (scheduled?'定时核验':'手动核验') : '最近核验';
    const prior=missing.length ? missing.join('、')+' 暂无完整记录'
        : outdated.length ? '上次记录 '+time+'，已超过 5 分钟' : '';
    verifyMessage.textContent=[messages[state],prior].filter(Boolean).join(' · ')
        || label+' '+time;
    verificationBar.dataset.warning=Boolean(prior || ['failed','timeout'].includes(state));
    showVerification();
}

function timeline(metrics,last) {
    if (!metrics.history?.length) return '';
    const percent = t => t.split(':').reduce((n,v)=>60*n+Number(v),0)/864;
    return `<div class="ops-events" aria-label="投放记录">${metrics.history.map(({time,on},i) => {
        const start = percent(time);
        const end = percent(metrics.history[i+1]?.time || last);
        return `<i class="${on?'running':'paused'}" title="${esc(time)} ${on?'启用':'暂停'}"
            style="left:${start}%;width:${end-start}%"></i>`;
    }).join('')}</div><div class="ops-hours"><span>00</span><span>06</span><span>12</span><span>18</span><span>24</span></div>
    <p>实色启用 · 斜纹暂停</p>`;
}

let channel='fast';
function promotionBudget(metrics) {
    const sum=key=>metrics.length && metrics.every(m=>Number.isSafeInteger(m[key]))
        ? metrics.reduce((n,m)=>n+m[key],0) : null;
    const budget=sum('budget'), spent=sum('spent');
    return {budget,spent,clicks:sum('clicks'),views:sum('views'),
        remaining:budget!=null && spent!=null?budget-spent:null,
        percent:budget>0 && spent!=null?100*spent/budget:null};
}
function configuredMetrics(metrics,plan,id,day) {
    const saved=plan?.mode==='manual' && plan.day===day ? plan.rows[id] : null;
    return {...metrics,budget:saved?.fen ?? null};
}
function clickCost({spent,clicks}) {
    return clicks>0 && Number.isFinite(spent) ? Math.round(spent/clicks) : null;
}
// Compare distinct readings only. Polling 工作台 again is not a new merchant observation.
function fastChange(previous,current) {
    const before=previous?.flows?.find(f=>f.id==='fast');
    const after=current.flows.find(f=>f.id==='fast');
    if (previous?.day!==current.day || ![before,after].every(f=>f?.metrics?.status &&
        f.state!=='数据陈旧' && f.state!=='来源未接入' && f.last!=='暂无' &&
        Number.isSafeInteger(f.metrics.clicks) && Number.isSafeInteger(f.metrics.spent))) return null;
    if (before.last===after.last) {
        return before.metrics.clicks===after.metrics.clicks && before.metrics.spent===after.metrics.spent
            ? previous.fastChange : null;
    }
    const time=t=>Date.parse(current.day+'T'+t+'+08:00');
    const span=time(after.last)-time(before.last);
    const clicks=after.metrics.clicks-before.metrics.clicks;
    const spent=after.metrics.spent-before.metrics.spent;
    if (!(span>0 && span<=300000) || clicks<0 || spent<0) return null;
    return {from:before.last,to:after.last,clicks,spent};
}
function futureBudget(windows,last,remaining) {
    if (!windows?.length || !last || last==='暂无' || remaining==null) return null;
    const later=windows.filter(w=>w.start>last.slice(0,5));
    const assigned=later.filter(w=>w.fen!=null);
    if (!assigned.length) return null;
    const reserved=assigned.reduce((sum,w)=>sum+w.fen,0);
    return {count:assigned.length,reserved,gap:Math.max(0,reserved-Math.max(0,remaining))};
}
function sameTimeAverage(ads,day,plan) {
    if (!ads?.length || !plan.last || plan.last==='暂无') return '';
    const [hour,minute]=plan.last.split(':').map(Number);
    const dates=Array.from({length:7},(_,i)=>new Date(Date.parse(day)-(i+1)*86400000).toISOString().slice(0,10));
    const ref=adReference(ads,dates,'avg',plan.id);
    const result=ref.stats({a:0,b:hour*60+minute});
    if (!result) return '';
    const mark=result.estimated?'≈':'';
    const clicks=result.clicks>0 && result.clicks<0.05?'<0.1':String(Math.round(result.clicks*10)/10);
    const cost=planMetric(plan.id,result);
    const coverage=ref.count===7?'':'（'+ref.count+'/7 天）';
    return '<span class="promo-line"><span>近 7 天日均'+coverage+' · 截至 '+plan.last.slice(0,5)+'</span>'+
        '<span>点击 '+mark+clicks+'</span><span>'+(plan.id==='fast'?'消耗 ':'均价 ')+
        (cost==null?'—':mark+yuan(Math.round(cost)))+'</span></span>';
}
function fastMonitor(plan,saved,remaining,change) {
    const future=futureBudget(saved?.windows,plan.last,remaining);
    const period=change ? '<span class="promo-line"><span>'+change.from+'–'+change.to+'</span>'+
        '<span>新增 '+change.clicks+' 点击</span><span>消耗 '+yuan(change.spent)+'</span>'+
        '<span>均价 '+yuan(clickCost(change))+'</span></span>' : '';
    const reserve=future ? '<span>后续 '+future.count+' 段已配 '+yuan(future.reserved)+
        (future.gap?'　<b class="promo-over">预算缺口 '+yuan(future.gap)+'</b>':'')+'</span>' : '';
    return period+reserve;
}
function standardMonitor(m,bids) {
    if (!m.parts) {
        if (bids?.meituan==null && bids?.dianping==null) return '';
        return '<span>配置出价　美团 '+yuan(bids.meituan)+' · 点评 '+yuan(bids.dianping)+'</span>';
    }
    return '<span class="promo-platforms"><span>平台</span><span>点击</span><span>消耗</span><span>均价</span><span>配置出价</span>'+
        m.parts.map((p,i)=>'<b>'+(i?'点评':'美团')+'</b><b>'+qty(p.clicks)+'</b><b>'+yuan(p.spent)+
            '</b><b>'+yuan(clickCost(p))+'</b><b>'+yuan(i?bids?.dianping:bids?.meituan)+'</b>').join('')+'</span>';
}
const confirmPlan=el('promotionConfirm');
const confirmAction=el('confirmPromotion');
let pendingControl=null;
const controlling=(id,target)=>(board?.control?.jobs||[board?.control?.job]).some(j=>
    j?.state==='queued'||(j?.state==='running' && (!id || j.channel===id || target!=='已暂停')));
function planSwitch(plan,remaining) {
    const job=board.control?.jobs?.find(j=>j.channel===plan.id)??board.control?.job;
    const own=job?.channel===plan.id;
    const checked=Date.parse(board.day+'T'+plan.last+'+08:00');
    const receipt=own && job.state==='verified' &&
        (job.completedAt>board.capturedAt || job.completedAt>checked+999);
    const state=receipt?job.target:plan.metrics?.status;
    const stale=receipt?Date.now()-job.completedAt>=300000:plan.state==='数据陈旧';
    const running=state==='推广中';
    const action=running?(board.control?.holds?.[plan.id]?'手动暂停':'暂停'):'启动';
    const busy=controlling(plan.id,running?'已暂停':'推广中') || !!pendingControl;
    const scheduled=board.plan?.automatic;
    const reason=!running && board.control?.holds?.[plan.id]?'上次暂停待确认，请先核对经营宝':!running && scheduled?'托管模式按时段启动，人工暂停后本段不再启动':!running && inProgress()?'正在核验最新记录':
        !running && planReadback?'请重新检查投放配置':!board.control?.online?'启停服务未连接':
        stale || !(Date.now()-checked<300000)?'请先核验计划状态':
        own && (job.completedAt??job.requestedAt)>=board.capturedAt?'请先核验最新状态':
        !running && !(remaining>0)?'请核对剩余预算':!running && !(plan.platformBudget>plan.metrics?.spent)?'请核对经营宝日限额':'';
    const lamp=stale?'stale':running?'on':state==='已暂停'?'off':'idle';
    const managed=!running && scheduled && !(own && ['queued','running'].includes(job.state));
    const label=managed?(board.control?.holds?.[plan.id]?'待核对':board.control?.scheduler?'托管中':'待托管'):own && controlling()?(job.state==='queued'?'等待中':'回读中'):action;
    return {
        state,stale,
        light:`<span class="promo-state" data-light="${lamp}"><i aria-hidden="true"></i>${stale && state?'上次 · ':''}${esc(state || plan.state)}</span>`,
        button:running || state==='已暂停'?`<button type="button" class="promo-switch" data-control="${plan.id}" data-target="${running?'已暂停':'推广中'}"
            aria-label="${label}${plan.title}" title="${reason || action+plan.title}" ${busy || reason?'disabled':''}>
            ${managed?'':`<i class="fa-solid fa-${running?'pause':'play'}" aria-hidden="true"></i>`}${label}</button>`:''
    };
}
function campaignLabel(id){
    return ({massage_morning:'AI·按摩·早',massage_midday:'AI·按摩·中',massage_evening:'AI·按摩·晚',
        fascia:'AI·筋膜刀·专项',spa:'AI·精油SPA·专项'})[id]??'标准版';
}
function controlNotice() {
    const holds=board.control?.holds;
    const blocked=Object.keys(holds||{}).filter(id=>holds[id]);
    if(blocked.length){
        const names=blocked.map(id=>specs[id]?.title??campaignLabel(id)).join('、');
        const active=blocked.every(id=>holds[id]==='active');
        return names+(active?' 暂停未生效，最近核验仍在推广。':' 暂停结果待确认。')+'请到经营宝核对，系统不会自动重复点击暂停。';
    }
    const job=board.control?.job;
    if (!job || job.resolvedAt) return '';
    const name=specs[job.channel]?.title??campaignLabel(job.channel);
    const verb=job.target==='推广中'?'启动':'暂停';
    if (job.state==='queued') return name+' · '+verb+'请求已提交，等候 miniDesktop 接收';
    if (job.state==='running') return name+' · 正在核实'+verb+'结果';
    const end=job.completedAt??job.requestedAt;
    if (Date.now()-end>300000) return '';
    const m=board.plan?.multi?.metrics?.[job.channel];
    const plan=board.flows.find(f=>f.id===job.channel)??(m?{last:m.last,metrics:m}:null);
    const observed=Date.parse(board.day+'T'+plan?.last+'+08:00');
    const current=plan?.metrics?.status;
    if (board.capturedAt>end && observed>end && !['数据陈旧','来源未接入'].includes(plan.state) &&
        ['推广中','已暂停','已结束'].includes(current) && ['unknown','failed','verified'].includes(job.state)) {
        if (current===job.target) return '';
        return name+' · '+plan.last.slice(0,5)+' 核验'+current+(job.state==='verified'?'':'，'+verb+'未生效');
    }
    return name+' · '+({verified:'经营宝已确认'+verb+'，等待刷新',failed:'未能执行，请核验后重试',
        expired:'请求已过期，未执行',unknown:'结果待确认，请立即核验，勿重复操作'}[job.state] || '请立即核验');
}
function askControl(button) {
    if (!board || button.disabled || controlling(button.dataset.control,button.dataset.target) || pendingControl) return;
    const {control:id,target}=button.dataset;
    const start=target==='推广中';
    const name=specs[id].title;
    const saved=board.plan.rows[id];
    const metrics=board.flows.find(f=>f.id===id).metrics;
    el('promotionConfirmTitle').textContent=(start?'启动':'暂停')+name+'？';
    el('promotionConfirmNote').textContent='高新园店 · '+(id==='standard'?'美团和点评共用计划':'极速推计划')+'。'+
        (start?'启动后将产生广告费用。工作台 剩余 '+yuan(saved.fen-metrics.spent)+'，经营宝日限额 '+yuan(metrics.budget)+'。只启动计划，不调整平台限额。'
        :'将向经营宝发送暂停请求，预算和投放配置保持不变。');
    confirmAction.textContent=start?'确认启动':'确认暂停';
    const body={day:board.day,channel:id,target,capturedAt:board.capturedAt,version:board.plan.version};
    confirmAction.onclick=()=>submitControl(body);
    confirmPlan.showModal();
}
confirmPlan.querySelector('button').onclick=()=>confirmPlan.close();
async function submitControl(body) {
    confirmPlan.close();
    if (pendingControl || !board) return;
    if (body.target==='推广中' && (inProgress() || planReadback || !board.control?.online)) {
        status.textContent='请等待核验完成并核对配置后再启动';
        return;
    }
    if (board.capturedAt!==body.capturedAt || board.plan.version!==body.version || board.day!==beijingDay()) {
        status.textContent='记录已更新，请核对后重新操作';return;
    }
    const current=draft;
    pendingControl=body;
    renderPromotion();
    status.textContent='正在提交'+specs[body.channel].title+'操作…';
    let error='';
    try {
        await apiRequest('../api/promotion?control=1',{method:'POST',body:JSON.stringify(body),signal:AbortSignal.timeout(10000)});
    } catch(e) {
        error=e.status?e.message:'提交结果待确认，请刷新，勿重复操作';
    } finally {
        pendingControl=null;
        if (current===draft && active) {
            await load();
            if (error && current===draft) status.textContent=error;
        }
    }
}
// A confirmed stop explains the last action. The *current* plan only explains
// whether delivery is eligible now; never invent a cause from today's balance.
function managedStatus(plan,saved,control) {
    if(!board.plan?.automatic || !saved || board.control?.holds?.[plan.id])return '';
    const line=(title,detail,warn=false,amount='')=>'<span class="promo-explanation'+(warn?' needs-check':'')+'"><strong>'+
        esc(title)+'</strong>'+(amount?'<span>'+esc(amount)+'</span>':'')+'<span>'+esc(detail)+'</span></span>';
    const job=board.control?.jobs?.find(j=>j.channel===plan.id);
    const reasons={slot:'本段预算已用完',daily:'已达计划日预算',platform:'已达经营宝日限额',
        outside:'不在投放时段',manual:'人工暂停',stale:'核验数据过期，保护性暂停',
        unconfirmed:'花费或限额异常，保护性暂停',boundary:'时段切换，保护性暂停'};
    const pause=job?.pause;
    const cause=reasons[pause?.reason];
    let amount='';
    if(cause && ['slot','daily','platform'].includes(pause.reason) &&
       Number.isSafeInteger(pause.used) && Number.isSafeInteger(pause.limit)){
        amount='暂停时已用 '+yuan(pause.used)+' / '+yuan(pause.limit);
    }
    if(job && ['queued','running'].includes(job.state)){
        const stop=job.target==='已暂停';
        return line(stop?'正在暂停，等待经营宝确认':'正在启动，等待经营宝确认',
            stop && cause?cause:'请等待本次操作结果，勿重复操作');
    }
    if(planReadback==='offline' || planReadback==='mismatch')
        return line('配置待确认',planReadback==='offline'?'刷新失败，当前显示上次记录':'当前配置与保存内容不一致，请重新检查',true);
    if(board.control?.rechecking?.includes(plan.id) || planReadback==='pending'){
        if(!board.control?.online || !board.control.scheduler)return line('新计划待核对','托管服务离线，请检查采集机',true);
        if(board.verification?.state==='failed' || board.verification?.state==='timeout')
            return line('新计划核验未完成','请检查经营宝登录状态并重新核验',true);
        return line('正在核对新计划','核验经营宝后，按当前时段和剩余额度调整启停');
    }
    if(control.state!=='已暂停')return '';
    const now=Date.now(), clock=clockAt(now).slice(0,5);
    const slot=saved.windows.find(w=>w.start<=clock && clock<w.end);
    const next=saved.windows.find(w=>w.start>clock);
    const run=board.control?.runs?.[plan.id], spent=plan.metrics?.spent;
    const restarted=plan.metrics?.history?.some(event=>event.on &&
        Date.parse(board.day+'T'+event.time+'+08:00')>job?.completedAt);
    const confirmed=job?.target==='已暂停' && job.state==='verified' && job.completedAt && cause && !restarted;
    const title=confirmed?'上次暂停 '+clockAt(job.completedAt)+' · '+cause:'暂停原因未确认';
    const explain=(message,warn=false)=>line(title,message,warn,confirmed?amount:'');
    const nextCheck=next?'下段 '+next.start+'–'+next.end+'，届时重新核验':'今日无后续时段';
    if(control.stale || !Number.isSafeInteger(spent) || !Number.isSafeInteger(plan.platformBudget))
        return explain('当前状态待确认，请重新核验',true);
    if(!board.control?.online || !board.control.scheduler)return explain('托管服务离线，请检查采集机',true);
    if(!saved.windows.length)return explain('今日未设置投放时段');
    if(spent>=plan.platformBudget)return explain('经营宝日限额已用完，暂不启动');
    if(spent>=saved.fen && Number.isSafeInteger(saved.fen))return explain('今日预算已用完，暂不启动');
    if(!slot&&!confirmed)return line(next?'待投放':'今日时段已结束',nextCheck);
    if(!slot)return explain(confirmed && pause.reason==='outside'?nextCheck:'当前不在投放时段 · '+nextCheck);
    const start=Date.parse(board.day+'T'+slot.start+':00+08:00');
    if(confirmed && pause.reason==='manual' && job.requestedAt>=start)return explain('本段不再自动启动 · '+nextCheck);
    if(run?.startMs===start && spent-run.initialFen>=slot.fen)return explain(confirmed && pause.reason==='slot'?nextCheck:'本段额度已用完 · '+nextCheck);
    if(job?.target==='推广中' && ['failed','unknown'].includes(job.state))
        return explain('启动未确认，请核对经营宝和启停记录',true);
    return explain('当前时段 '+slot.start+'–'+slot.end+' 仍暂停，请核对经营宝',true);
}

function groupCard(summary) {
    const items=summary.items.filter(r=>r.selected||r.phase==='推广中'||r.warning);
    const groups=new Map();
    for(const item of items){
        if(!groups.has(item.phase))groups.set(item.phase,[]);
        groups.get(item.phase).push(item.name);
    }
    const counts=[...groups].sort(([a],[b])=>Number(b==='推广中')-Number(a==='推广中'))
        .map(([state,list])=>list.length+' 条'+state).join(' · ');
    const active=groups.get('推广中')||[];
    const next=items.filter(r=>r.phase==='待投放').sort((a,b)=>a.next.localeCompare(b.next));
    const warnings=items.filter(r=>r.warning);
    const details=[];
    if(active.length)details.push('推广中　'+active.join('、'));
    if(next.length)details.push('待投放　'+next.map(r=>r.name+' '+r.next).join('、'));
    const stopped=items.filter(r=>r.phase!=='推广中'&&r.phase!=='待投放'&&!r.warning);
    if(stopped.length)details.push(stopped.map(r=>r.name+' '+r.phase).join('、'));
    if(warnings.length)details.push('需核对　'+warnings.map(r=>r.name+' '+r.phase).join('、'));
    if(!details.length)details.push('查看各计划的实际状态和已分配预算');
    if(summary.items.some(r=>!r.selected&&r.metrics.spent>0))details.push('消耗含未纳入排期计划的今日花费');
    return {
        light:'<span class="promo-state" data-light="'+(summary.active?'on':warnings.length?'off':'idle')+'"><i aria-hidden="true"></i>'+esc(counts)+'</span>',
        body:'<span class="promo-explanation">'+details.map(line=>'<span'+(line.startsWith('需核对')?' class="promo-over"':'')+'>'+esc(line)+'</span>').join('')+'</span>',
        button:'<button class="promo-switch" type="button" data-show-plans>计划明细 ›</button>'
    };
}

function promotionCard(plan,showTime,saved,change) {
    const m=plan.metrics || {};
    const {percent,remaining}=promotionBudget([m]);
    const usage=percent==null?'—':percent.toFixed(1)+'%';
    const rate=m.views>0 && Number.isFinite(m.clicks)?(100*m.clicks/m.views).toFixed(2)+'%':'—';
    const stats=[['曝光',qty(m.views)],['点击',qty(m.clicks)],['点击率',rate],['点击均价',yuan(m.clicks===0 && m.spent===0 ? 0 : clickCost(m))]];
    const intents=[['location-dot','查看地址',m.address],['phone','查看电话',m.calls],['ticket','查看团购',m.deals]];
    const baseline=plan.summary?'':sameTimeAverage(adRows(board.plan?.hourly),board.day,plan);
    const monitor=plan.summary?'':plan.id==='fast'?fastMonitor(plan,saved,remaining,change):standardMonitor(m,saved?.bids);
    const control=plan.summary?groupCard(plan.summary):planSwitch(plan,remaining);
    const hold=!plan.summary&&board.control?.holds?.[plan.id];
    return `<div class="promo-card${hold?' pause-alert':''}" data-plan="${plan.id}">
        <button type="button" data-channel-view="${plan.id}" aria-pressed="${plan.id===channel}" aria-controls="operationsDetail">
        <span class="promo-head"><strong>${plan.title}</strong>${control.light}</span>
        ${hold?`<span class="pause-result">${hold==='active'?'暂停未生效':'暂停待确认'} · 请核对经营宝</span>`:''}
        ${control.body??managedStatus(plan,saved,control)}
        ${showTime?'<small>'+(plan.last==='暂无'?'尚未核验':esc(plan.last)+' 核验')+'</small>':''}
        <span class="promo-use">
            <span class="promo-ring" style="--use:${Math.min(100,percent||0)}%"><b>${usage}</b><small>预算使用</small></span>
            <span class="promo-values">
                <span>消耗 <strong>${yuan(m.spent)}</strong></span>
                <span>配置预算 ${yuan(m.budget)}</span>
                <span class="${remaining<0?'promo-over':''}">${remaining<0?'超出预算 '+yuan(-remaining):'预算剩余 '+yuan(remaining)}</span>
                <span class="promo-cap">${plan.summary?'已选 '+plan.summary.items.filter(r=>r.selected).length+' 条计划':'经营宝限额 '+yuan(plan.platformBudget)}</span>
            </span>
            <span class="promo-stats">${stats.map(([title,value])=>`<span>${title}<b>${value}</b></span>`).join('')}</span>
        </span>
        <span class="promo-intent">
            <strong>关键意向<small>（次）</small></strong>
            ${intents.map(([icon,label,n])=>`<span><i class="fa-solid fa-${icon}" aria-hidden="true"></i>${label} <b${n==null?' aria-label="未回传"':''}>${n==null?'未回传':qty(n)}</b></span>`).join('')}
        </span>
        ${baseline||monitor?'<span class="promo-monitor">'+baseline+monitor+'</span>':''}
    </button>${control.button}</div>`;
}
overview.onclick=event=>{
    if(event.target.closest('[data-show-plans]')){
        const list=document.querySelector('.campaign-list');
        if(list){list.open=true;list.querySelector('summary').focus();list.scrollIntoView({block:'center'})}
        return;
    }
    const button=event.target.closest('[data-control]');
    if (button) return askControl(button);
    const id=event.target.closest('[data-channel-view]')?.dataset.channelView;
    if (!['fast','standard'].includes(id) || !board) return;
    channel=id;
    renderPromotion();
};
// The overview and detail have fixed, ordered sections. Build off-screen and
// keep unchanged sections mounted. Emptying the live overview in WebKit can
// clamp the document scroll position to zero even when its final height is unchanged.
function updateSections(container,html) {
    const template=document.createElement('template');
    template.innerHTML=html;
    const sections=Array.from(template.content.children);
    sections.forEach((next,index)=>{
        const current=container.children[index];
        if(!current) container.append(next);
        else if(!current.isEqualNode(next)) current.replaceWith(next);
    });
    while(container.children.length>sections.length) container.lastElementChild.remove();
}

function renderPromotion() {
    const restore=captureScroll();
    paintPromotion();
    restore();
}

function paintPromotion() {
    const plans=['fast','standard'].map(id=>({id,state:'来源未接入',step:0,passed:[],last:'暂无',evidence:[],
        ...specs[id],...board.flows.find(f=>f.id===id)}));
    for (const plan of plans) {
        plan.platformBudget=plan.metrics?.budget;
        plan.metrics=configuredMetrics(plan.metrics,board.plan,plan.id,board.day);
    }
    const savedRows=board.plan?.mode==='manual' && board.plan.day===board.day ? board.plan.rows : null;
    const summary=board.plan.multi?.summary;
    if(summary)Object.assign(plans[1],{title:'标准版',summary,metrics:{...summary.totals,status:summary.status},
        last:summary.last||'暂无',state:summary.uncertain?'数据陈旧':'进行中'});
    const totals=promotionBudget(plans.map(p=>p.metrics||{}));
    const row=plans.find(p=>p.id===channel);
    const m=row.metrics || {};
    const outdated=plans.filter(p=>p.state==='数据陈旧').map(p=>p.title);
    const missing=plans.filter(p=>p.last==='暂无' || p.state==='来源未接入' || !p.metrics.status || p.metrics.spent==null).map(p=>p.title);
    renderVerification(plans,outdated,missing);
    status.classList.toggle('pause-alert',!!Object.keys(board.control?.holds||{}).length);
    status.textContent=controlNotice() || (totals.budget==null ? '请补全今日两项预算' :
        !board.control?.online?'启停服务未连接，暂不可操作':'');
    const expandedEvidence=detail.querySelector('details[data-channel][open]')?.dataset.channel===channel;
    const expandedSteps=detail.querySelector('details[data-steps][open]')?.dataset.steps===channel;
    const focus=document.activeElement?.dataset.channelView;
    const controlFocus=document.activeElement?.dataset.control;
    const summaryFocus=detail.contains(document.activeElement) && document.activeElement.matches('summary')
        ? (document.activeElement.closest('[data-steps]') ? '[data-steps]' : '[data-channel]') : null;
    updateSections(overview,`<div class="promo-total"><strong>今日预算 ${totals.budget==null?'待设置':yuan(totals.budget)}</strong>
        <span>已花 <b>${yuan(totals.spent)}</b></span>
        <span class="${totals.remaining<0?'promo-over':''}">${totals.remaining<0?'超出':'剩余'} <b>${yuan(totals.remaining<0?-totals.remaining:totals.remaining)}</b></span>
        <span>${qty(totals.clicks)} 点击 · ${qty(totals.views)} 曝光</span></div>
        ${plans.map(plan=>promotionCard(plan,plans[0].last!==plans[1].last,savedRows?.[plan.id],board.fastChange)).join('')}`);
    if (controlFocus) overview.querySelector('[data-control="'+controlFocus+'"]')?.focus({preventScroll:true});
    if (focus) overview.querySelector('[data-channel-view="'+focus+'"]')?.focus({preventScroll:true});
    if(row.summary){
        updateSections(detail,`<section class="standard-breakdown"><h3>标准版计划明细</h3>
            ${row.summary.items.map(r=>`<div><strong>${esc(r.name)}</strong><span>${esc(r.phase)}${r.selected?'':' · 未纳入'}</span>
                <span>${qty(r.metrics.views)} 曝光 · ${qty(r.metrics.clicks)} 点击</span><span>消耗 ${yuan(r.metrics.spent)}${r.selected?' / '+yuan(r.budget):''}</span></div>`).join('')}</section>`);
        return;
    }
    updateSections(detail,`
        <section>
            <h3>${row.title}</h3>
            <details data-steps="${channel}" ${expandedSteps?'open':''}><summary>核验步骤 · ${row.passed.length}/${row.steps.length}</summary>
            <ol>${row.steps.map((step,i) => {
                const done = row.passed.includes(i);
                const current = i === row.step && !done && row.state !== '数据陈旧';
                return `<li class="${done?'verified':current?'pending':''}" ${current?'aria-current="step"':''}>
                    <span aria-label="${done?'已核验':'未核验'}">${done?'✓':i+1}</span>${esc(step)}</li>`;
            }).join('')}</ol></details>
        </section>
        <section>
            <h3>核验记录</h3>
            ${row.state==='阻塞'||row.state==='尝试但未验收'?`<dl><dt>当前情况</dt><dd>${esc(row.issue)}</dd><dt>下一步</dt><dd>${esc(row.action)}</dd></dl>`:''}
            ${timeline(m,row.last)}
            <details data-channel="${channel}" ${expandedEvidence?'open':''}><summary>${esc(row.source)} · 平台原始记录</summary>
            ${row.state!=='阻塞' && row.state!=='尝试但未验收'?`<p>${esc(row.issue)} · ${esc(row.action)}</p>`:''}
            <p>平台限额仅供核对，余额按已保存预算计算。</p>
            ${row.evidence.map(e=>'<p>'+esc(e)+'</p>').join('') || '<p>暂无可核验记录</p>'}</details>
            ${(row.prior || []).map(p=>'<p>历史待核 · '+esc(p.day)+' · '+esc(p.issue)+'</p>').join('')}
        </section>`);
    if(summaryFocus) detail.querySelector(summaryFocus+' summary')?.focus({preventScroll:true});
}

function clearContent() {
    status.classList.remove('pause-alert');
    confirmPlan.close();
    board=null;
    planReadback='';
    verifyMessage.textContent=verifySchedule.textContent='';
    showVerification();

    overview.replaceChildren();
    detail.replaceChildren();
    draft?.update(null);
}

// Measure immediately before a background repaint, never before awaiting the network.
// Follow a changing bottom only for readers already there. Otherwise restore
// their offset synchronously, without a delayed scroll that could override input.
function captureScroll() {
    const root=document.scrollingElement;
    if(!root) return ()=>{};
    const top=root.scrollTop;
    const max=root.scrollHeight-root.clientHeight;
    // Allow subpixel rounding at the bottom, but leave Safari overscroll alone.
    if(top<0 || top>max+1) return ()=>{};
    // Only follow the bottom within scrollHeight/clientHeight rounding error.
    const pinned=top>0 && max-top<=1;
    return () => {
        const nextMax=root.scrollHeight-root.clientHeight;
        const target=pinned && nextMax!==max ? nextMax : top;
        if(root.scrollTop!==target) root.scrollTop=target;
    };
}

function open(){
    verificationBar.hidden=verifyButton.hidden=overview.hidden=detail.hidden=false;
    draft=mountDraft(el('operationsDraft'),saved=>{
        if (saved.day===board?.day && saved.day===beijingDay()) {
            request?.abort();
            expectedPlan=saved;
            planReadback='pending';
            board.plan={...board.plan,...saved,mode:'manual',source:'工作台 已保存'};
            draft.update(board.plan);
            renderPromotion();
        }
        load();
        if (saved.day>beijingDay()) showToast(saved.day+' 投放配置已保存');
    });

    let tick=0;
    timer=setInterval(()=>{
        if (document.hidden) return;
        showVerification();
        draft.tick();
        const next=board?.verification?.nextAt;
        const checking=board?.control?.rechecking?.length || controlling() || inProgress() || (next && Math.abs(next-Date.now())<30000);
        if (++tick%(checking?3:30)===0 || (board && board.day!==beijingDay())) resume();
    },1000);
    document.addEventListener('visibilitychange',resume);
    refresh.onclick=()=>load(true);
    load();
}
let refreshReset;
function refreshFeedback(label='刷新') {
    clearTimeout(refreshReset);
    const busy=label==='刷新中';
    refresh.setAttribute('aria-busy',String(busy));

    el('refreshOperationsLabel').textContent=label;
    if(!busy && label!=='刷新') refreshReset=setTimeout(()=>refreshFeedback(),2200);
}
async function load(byClick=false) {
    if (!active) return;
    const day = beijingDay();
    el('operationsDay').textContent = day + ' · 北京时间';
    if (board?.day !== day) {
        clearContent();
        status.textContent = '正在读取今日记录…';
    }
    request?.abort();
    const controller = request = new AbortController();
    const timeout = setTimeout(()=>controller.abort(), 10000);
    refresh.disabled = true;
    if(byClick) refreshFeedback('刷新中');
    else if(refresh.getAttribute('aria-busy')==='true') refreshFeedback();
    const previous=board;
    try {
        const path='../api/promotion';
        const data = await apiRequest(path,{cache:'no-store',signal:controller.signal});
        if (controller !== request) return;
        if (data.day !== beijingDay()) throw Error();
        const restore=captureScroll();
        data.fastChange=fastChange(board,data);
        board = data;
        {
            planReadback=expectedPlan?.day===data.day && !planMatches(expectedPlan,data.plan)?'mismatch':'';
            if (!planReadback) expectedPlan=null;
            draft.update(data.plan);
            renderPromotion();
        }
        restore();
        if(byClick){
            const unchanged=previous?.day===data.day &&
                previous.capturedAt===data.capturedAt && previous.plan?.version===data.plan?.version &&
                previous.verification?.state===data.verification?.state &&
                JSON.stringify(previous.control?.jobs)===JSON.stringify(data.control?.jobs) &&
                JSON.stringify(previous.control?.holds)===JSON.stringify(data.control?.holds) &&
                previous.control?.device?.page===data.control?.device?.page && previous.control?.device?.pending===data.control?.device?.pending;
            refreshFeedback(unchanged?'无更新':'已刷新');
        }
    } catch (err) {
        if (controller !== request) return;

        if (err.status===403 || err.status===401) {
            clearContent();
            clearInterval(timer);
            status.textContent='登录已失效或无权访问，请返回工作台重新登录。';
            return;
        }
        const restore=captureScroll();
        if (board?.day!==beijingDay()) clearContent();
        {
            planReadback='offline';
            if(board) {draft.update(board.plan);paintPromotion()}
            verifySchedule.textContent='';
            verificationBar.dataset.warning=true;
            verifyMessage.textContent='暂时无法确认核验状态';
        }
        if(byClick) refreshFeedback('重试');
        status.textContent = board ? '刷新失败，当前显示上次读取的记录。' : '今日运营记录读取失败，请刷新重试。';
        restore();
    } finally {
        clearTimeout(timeout);
        if (controller === request) {
            request = null;
            refresh.disabled = false;
        }
    }
}
function resume() {
    if (!document.hidden && !request) load();
}

open();
})();
