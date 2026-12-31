import { store, bindings as plans, enabledPlans } from './promotion-device.mjs';
// miniDesktop only. Supply a dedicated signed-in merchant page, never the read-only collector's page.
const listURL='https://e.dianping.com/app/peon-hornet-promo/promopoiid/'+store+'/html/promo-list.html';
const legacy=key=>key==='standard'||key==='fast';
const managed=Object.keys(plans).filter(key=>legacy(key)||enabledPlans.has(key));
const allowedJob=job=>legacy(job.channel)||(enabledPlans.has(job.channel)&&job.scheduled===true);
const shopDay=()=>new Date(Date.now()+28800000).toISOString().slice(0,10);

// Scope a single native click to the exact control validated in this document.
// Recheck at dispatch so a stale row can never reverse a state that has already changed.
export function merchantRow({url,id,name,job,apply,inspect=false,marker,checkOnly=false,probe=false}) {
    if (location.href.split(/[?#]/)[0]!==url || !document.querySelector('input[value=TODAY]')?.checked ||
        !document.body.innerText.split('\n').includes(job.day)) return null;
    const rows=document.querySelectorAll('tr[data-row-key="'+id+'"]');
    const cells=rows[0]?.cells;
    if (rows.length!==1 || !cells[1]?.innerText.includes('高新园店') ||
        cells[2]?.innerText.trim().split('\n')[0]!==name) return null;
    const status=cells[0].innerText.trim();
    if (!['已暂停','推广中'].includes(status)) return null;
    if (!inspect && (!apply || status===job.target)) return {status};
    const start=status==='已暂停';
    if (!inspect && job.target!==(start?'推广中':'已暂停')) return null;
    if (start && !inspect) {
        for(const [key,label] of job.peers??[]){
            const others=document.querySelectorAll('tr[data-row-key="'+key+'"]');
            const c=others[0]?.cells;
            if(others.length!==1||!c[1]?.innerText.includes('高新园店')||
                c[2]?.innerText.trim().split('\n')[0]!==label||
                !['已暂停','已结束'].includes(c[0]?.innerText.trim()))return null;
        }
        const spent=cells[9]?.innerText.trim().replace(/^(\d{1,3}(?:,\d{3})+)(?=\.\d{2}$)/,n=>n.replaceAll(',',''));
        const limit=cells[4]?.innerText.replace(/\s/g,'').match(/^日预算(\d+)元/);
        if (!limit || Number(limit[1])*100!==job.platformBudget || !/^\d+\.\d{2}$/.test(spent) ||
            !(Number(spent.replace('.',''))<Math.min(job.budget,job.platformBudget))) return null;
    }
    // The status badge is display-only. Hovering a plan renders its own adjacent action row.
    const expanded=rows[0].nextElementSibling;
    if (!expanded?.matches('tr.promo-list-expand-row')) return null;
    const controls=[...expanded.querySelectorAll('.launch-expanded-row button.edit-btn')]
        .filter(el=>el.innerText.trim()===(start?'恢复':'暂停'));
    if (controls.length!==1) return null;
    const control=controls[0];
    const style=getComputedStyle(control);
    if (!control.getClientRects().length || control.disabled ||
        control.closest('[disabled],[aria-disabled="true"],[inert],.disabled') ||
        style.visibility!=='visible' || style.pointerEvents==='none' || !(Number(style.opacity)>0)) return null;
    if (inspect) return {status};
    if (Date.now()>=job.expiresAt ||
        new Date(Date.now()+28800000).toISOString().slice(0,10)!==job.day) return null;
    if (!start && [...document.querySelectorAll('.merchant-modal,dialog[open],[role=dialog],[role=alertdialog],.ant-modal-content,.ant-popover-inner,.ant-dropdown-menu')]
            .some(el=>el.getClientRects?.().length && getComputedStyle(el).visibility==='visible'))return null;
    if (checkOnly) return control;
    if (probe) return {candidate:true};
    if (!/^[a-f0-9-]{36}$/.test(marker || '')) return null;
    control.setAttribute('data-core-control',marker);
    const types=['pointerdown','mousedown','click'];
    // A browser click can resolve even when the guard stopped the event.
    const dispatch=Symbol.for('happyspa.dispatch.'+marker);
    window[dispatch]='event_missing';
    let consumed=false;
    const gate=event=>{
        if(consumed && !start && !control.contains(event.target))return;
        let valid=false;
        try {
            valid=!consumed && event.isTrusted && control.contains(event.target) &&
                control.getAttribute('data-core-control')===marker &&
                merchantRow({url,id,name,job,apply:true,checkOnly:true})===control;
        } catch { /* Reject if the merchant document changed. */ }
        if (!valid) {
            event.preventDefault();
            event.stopImmediatePropagation();
        }
        if (!valid || event.type==='click') {
            if (!consumed) window[dispatch]=valid?'click_dispatched':'event_blocked';
            if(valid && !start){
                const key=Symbol.for('happyspa.pause.'+marker);
                window[key]=id;
                setTimeout(()=>{delete window[key]},12000);
            }
            consumed=true;
            control.removeAttribute('data-core-control');
        }
    };
    for (const type of types) window.addEventListener(type,gate,true);
    setTimeout(()=>{
        delete window[dispatch];
        for (const type of types) window.removeEventListener(type,gate,true);
        control.removeAttribute('data-core-control');
    },4500);
    return {armed:true};
}

// EGO exposes mouse.move, not Playwright locator.hover. Never click to expand.
async function revealActions(page,id) {
    const point=await page.evaluate(key=>{
        const rows=document.querySelectorAll('tr[data-row-key="'+key+'"]');
        if (rows.length!==1) return null;
        const row=rows[0];
        row.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'});
        const rect=row.getBoundingClientRect();
        const x=(Math.max(0,rect.left)+Math.min(innerWidth,rect.right))/2;
        const y=(Math.max(0,rect.top)+Math.min(innerHeight,rect.bottom))/2;
        if (document.elementFromPoint(x,y)?.closest('tr')!==row) return null;
        return {x,y};
    },id);
    if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) throw Error('Merchant row unavailable');
    await page.mouse.move(point.x,point.y);
    await page.waitForFunction(key=>{
        const row=document.querySelector('tr[data-row-key="'+key+'"]');
        const next=row?.nextElementSibling;
        return next?.matches('tr.promo-list-expand-row') &&
            !!next.querySelector('.launch-expanded-row button.edit-btn');
    },id,{timeout:3000});
}

// Only idle checks can reuse the document. Never cache states, amounts or buttons.
const inspected=new WeakMap();
const maxPageAge=20000;
export async function inspectPlans(page) {
    const day=shopDay();
    const prior=inspected.get(page);
    inspected.delete(page); // a failed DOM check forces navigation on the next pass
    const age=prior?performance.now()-prior.loadedAt:Infinity;
    const reuse=prior?.day===day && age>=0 && age<maxPageAge;
    if(!reuse)await page.goto(listURL,{timeout:12000});
    const loadedAt=reuse?prior.loadedAt:performance.now();
    await page.waitForFunction(ids=>document.querySelector('input[value=TODAY]')?.checked &&
        ids.every(id=>document.querySelector('tr[data-row-key="'+id+'"]')),[plans.fast[0],plans.standard[0]],{timeout:12000});
    const states=[];
    for (const key of managed) {
        const [id,name]=plans[key];
        try {
            await revealActions(page,id);
            const row=await page.evaluate(merchantRow,{url:listURL,id,name,job:{day},apply:false,inspect:true});
            if (!row || day!==shopDay()) throw Error('Merchant control unavailable');
            states.push(row.status);
        }catch(error){
            if(legacy(key))throw error;
            states.push(null);
        }
    }
    inspected.set(page,{day,loadedAt,states:[...states],reloaded:!reuse});
    return states;
}

// Runs in the merchant document. A generic dialog, another plan or any
// ambiguous action must never become a confirmation for a paid operation.
export function outcome({id,target,job,url,name,marker,arm=false,after=false}) {
    const visible=el=>el.getClientRects().length && getComputedStyle(el).visibility==='visible';
    const find=selector=>[...document.querySelectorAll(selector)].filter(visible);
    const active='推广中';
    const getConfirmation=()=>{
        if(target!=='已暂停' || job?.target!==target || Date.now()>=job.expiresAt ||
            location.href.split(/[?#]/)[0]!==url || !document.querySelector('input[value=TODAY]')?.checked ||
            new Date(Date.now()+28800000).toISOString().slice(0,10)!==job.day ||
            !document.body.innerText.split('\n').includes(job.day))return null;
        const rows=document.querySelectorAll('tr[data-row-key="'+id+'"]');
        const cells=rows[0]?.cells;
        if(rows.length!==1 || cells[0].innerText.trim()!==active ||
           !cells[1]?.innerText.includes('高新园店') || cells[2]?.innerText.trim().split('\n')[0]!==name)return null;
        const modals=find('.merchant-modal');
        const modal=modals[0];
        if(modals.length!==1 || find('dialog[open],[role=dialog],[role=alertdialog],.ant-modal-content,.ant-popover-inner,.ant-dropdown-menu')
            .some(el=>!modal.contains(el)&&!el.contains(modal)) ||
            find('[role=alert],.ant-message-error,.ant-notification-notice-error').length ||
            [...modal.querySelectorAll('input,select,textarea,[contenteditable=true]')].some(visible))return null;
        const fast=job.channel==='fast';
        const title=fast?'真的要暂停推广吗':'暂停将失去推广带来的客流，确认暂停吗';
        const text=modal.innerText.replace(/\s/g,'');
        if(!text.includes(title) || (fast?!text.includes('继续推广'):!text.includes('取消')))return null;
        const buttons=[...modal.querySelectorAll(fast?'div.fast-cpc-pause__modal-footer-confirm':'.merchant-modal__footer button')]
            .filter(el=>visible(el)&&el.innerText.trim()===(fast?'仍要暂停':'暂停'));
        const btn=buttons[0];
        if(buttons.length!==1 || btn.closest('[disabled],[aria-disabled=true],[inert],.disabled') ||
            getComputedStyle(btn).pointerEvents==='none' || Number(getComputedStyle(btn).opacity)<=0)return null;
        return btn;
    };
    const signal=Symbol.for('happyspa.confirm.'+marker);
    if(arm){
        if(!/^[a-f0-9-]{36}$/.test(marker || ''))return false;
        const btn=getConfirmation();
        if(!btn || window[signal] || window[Symbol.for('happyspa.pause.'+marker)]!==id)return false;
        window[signal]='armed';
        btn.setAttribute('data-pause-confirm',marker);
        const gate=e=>{
            let valid=false;
            try{
                valid=window[signal]==='armed' && e.isTrusted && btn.contains(e.target) &&
                    btn.getAttribute('data-pause-confirm')===marker && getConfirmation()===btn;
            }catch{ /* fail closed on a changed document */ }
            if(!valid){e.preventDefault();e.stopImmediatePropagation()}
            if(!valid || e.type==='click'){
                if(window[signal]==='armed')window[signal]=valid?'confirmed':'blocked';
                btn.removeAttribute('data-pause-confirm');
            }
        };
        const types=['pointerdown','mousedown','click'];
        for(const type of types)window.addEventListener(type,gate,true);
        setTimeout(()=>{
            for(const type of types)window.removeEventListener(type,gate,true);
            btn.removeAttribute('data-pause-confirm');
            delete window[signal];
        },4500);
        return true;
    }
    if(find('[role=alert],.ant-message-error,.ant-notification-notice-error').length)return 'alert';
    if(find('.merchant-modal,dialog[open],[role=dialog],[role=alertdialog],.ant-modal-content,.ant-popover-inner,.ant-dropdown-menu').length){
        if(after)return null;
        return getConfirmation()?'pause_prompt':'prompt';
    }
    return document.querySelector('tr[data-row-key="'+id+'"]')?.cells[0]?.innerText.trim()===target?'target':null;
}

async function loadPlan(page,id){
    await page.goto(listURL,{timeout:12000});
    await page.waitForFunction(key=>document.querySelector('tr[data-row-key="'+key+'"]') &&
        document.querySelector('input[value=TODAY]')?.checked,id,{timeout:12000});
}

export async function applyPlan(page,job,trace=()=>{},confirmStart,beforePauseClick,getReadPage) {
    if (!allowedJob(job) || !['推广中','已暂停'].includes(job.target) ||
        job.day!==shopDay() || !(Date.now()<job.expiresAt)) return {state:'failed'};
    inspected.delete(page);
    const [id,name]=plans[job.channel];
    if(job.target==='推广中' && (job.channel.startsWith('massage_')||job.channel==='standard'&&job.grouped)){
        const peers=['standard','massage_morning','massage_midday','massage_evening'].filter(k=>k!==job.channel);
        if(peers.some(k=>!plans[k]))return {state:'failed'};
        job={...job,peers:peers.map(k=>plans[k])};
    }
    const scope={id,name,url:listURL,job};
    const open=()=>loadPlan(page,id);
    let attempted=false;
    try {
        await open();
        trace('loaded');
        await revealActions(page,id);
        trace('actions_visible');
        // Slow network/disk operations must not consume the short-lived event guard.
        if(job.scheduled && job.target==='推广中' && !(await confirmStart?.()))return {state:'failed'};
        if(Date.now()>=job.expiresAt || shopDay()!==job.day)return {state:'failed'};
        const marker=crypto.randomUUID();
        let result=await page.evaluate(merchantRow,{...scope,apply:true,marker,probe:!!beforePauseClick});
        if(result?.candidate){
            if(!(await beforePauseClick()))return {state:'failed'};
            result=await page.evaluate(merchantRow,{...scope,apply:true,marker});
        }
        if (!result) {trace('precheck_failed');return {state:'failed'}}
        if (result.armed) {
            if (typeof page.click!=='function' || Date.now()>=job.expiresAt) return {state:'failed'};
            if (beforePauseClick && !(await beforePauseClick()))return {state:'failed'};
            if (Date.now()>=job.expiresAt) return {state:'failed'};
            attempted=true;
            trace('click_requested');
            const check={...scope,target:job.target,marker};
            let dispatched=false;
            try {
                await page.click('css=tr[data-row-key="'+id+'"] + tr.promo-list-expand-row .launch-expanded-row button.edit-btn[data-core-control="'+marker+'"]',
                    {clickCount:1,timeout:3000});
                trace('click_returned');
                const signal=await page.evaluate(({marker})=>window[Symbol.for('happyspa.dispatch.'+marker)],{marker});
                dispatched=signal==='click_dispatched';
                if (['click_dispatched','event_blocked','event_missing'].includes(signal)) trace(signal);
                await page.waitForFunction(outcome,check,{timeout:6500});
            } catch { trace('interaction_unconfirmed') }
            let observed=await page.evaluate(outcome,check);
            if(observed==='pause_prompt'){
                trace('pause_prompt');
                if(!dispatched || job.target!=='已暂停' || !(await page.evaluate(outcome,{...check,arm:true}))){
                    trace('prompt');
                    return {state:'unknown'};
                }
                trace('pause_confirm_requested');
                await page.click('css=[data-pause-confirm="'+marker+'"]',{clickCount:1,timeout:3000});
                const confirmed=await page.evaluate(key=>window[Symbol.for('happyspa.confirm.'+key)],marker);
                if(confirmed!=='confirmed'){trace('prompt');return {state:'unknown'}}
                trace('pause_confirm_dispatched');
                await page.waitForFunction(outcome,{...check,after:true},{timeout:6500}).catch(()=>{trace('confirmation_timeout')});
                observed=await page.evaluate(outcome,check);
                if(observed==='pause_prompt')observed='prompt';
            }
            if(observed==='target' && job.target==='已暂停')trace('target_seen');
            if (observed==='prompt' || observed==='alert') {
                trace(observed);
                if(job.target!=='已暂停'||!getReadPage)return {state:'unknown'};
            }
        } else if (result.status!==job.target) return {state:'failed'};
        // Even if the target wait timed out, reopen once to read back. Never repeat the click.
        const reader=getReadPage?await getReadPage():page;
        if(getReadPage && reader===page)throw Error('Readback page must be separate');
        await loadPlan(reader,id);
        const readback=await reader.evaluate(merchantRow,{...scope,apply:false});
        if (readback?.status===job.target && shopDay()===job.day) return {state:'verified',status:readback.status};
        trace(readback?'target_not_observed':'readback_unavailable');
    } catch {trace(attempted?'readback_error':'before_click_error')}
    return {state:attempted?'unknown':'failed'};
}

// Persist a separate unresolved-pause latch for each plan; unreadable state fails closed.
const pauseKey=channel=>'gaoxinyuan:'+plans[channel][0];
const transientStorage=new Set(['EPERM','EBUSY','EACCES','EAGAIN','EINTR','EMFILE','ENFILE','EIO']);
const storageDelay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const pendingWrites=new Map();
export async function createPauseGuard(file=new URL('./m12-pause-guard.json',import.meta.url),
    {fs,delay=storageDelay}={}){
    fs??=await import('node:fs/promises');
    const keys=managed.map(pauseKey);
    async function load(){
        const value=JSON.parse(await fs.readFile(file,'utf8'));
        const known=Object.keys(plans).map(pauseKey);
        if(value?.version!==1 || !value.locks ||
           !Object.keys(value.locks).every(key=>known.includes(key)&&typeof value.locks[key]==='boolean') ||
           !['fast','standard'].every(k=>typeof value.locks[pauseKey(k)]==='boolean'))throw Error('guard_state_invalid');
        // Existing latches survive enrollment and withdrawal. A missing NEW latch is
        // locked until a fresh inspection AND independent paused read release it.
        for(const key of keys)value.locks[key]??=true;
        return value;
    }
    async function persist(channel,locked,trace){
        const key=pauseKey(channel);
        if(!keys.includes(key)||typeof locked!=='boolean')throw Error('guard_input_invalid');
        let expected;
        for(let attempt=1;attempt<=3;attempt++){
            let stage=expected?'verify':'read',owned=false;
            const tmp=new URL(file.href+'.'+crypto.randomUUID()+'.tmp');
            try{
                // After a successful rename, retry only the readback, never the write.
                const value=await load();
                if(expected){
                    if(keys.some(k=>value.locks[k]!==expected[k]))throw Error('guard_verify_failed');
                    return;
                }
                if(value.locks[key]===locked)return;
                value.locks[key]=locked;
                stage='open';
                const handle=await fs.open(tmp,'wx',0o600);
                owned=true;
                try{
                    stage='write';
                    await handle.writeFile(JSON.stringify(value),'utf8');
                    stage='sync';
                    await handle.sync();
                }finally{
                    try{await handle.close()}catch(error){stage='close';throw error}
                }
                stage='rename';
                await fs.rename(tmp,file);
                owned=false;
                expected=value.locks;
                stage='verify';
                const current=await load();
                if(keys.some(k=>current.locks[k]!==value.locks[k]))throw Error('guard_verify_failed');
                return;
            }catch(error){
                trace('guard_fs_'+stage);
                const code=error?.code;
                trace(transientStorage.has(code)?'guard_io_'+code.toLowerCase():'guard_io_other');
                if(attempt===3 || !transientStorage.has(code))throw error;
            }finally{
                // Never remove the live guard or a stale file left by another invocation.
                if(owned)await fs.unlink(tmp).catch(()=>trace('guard_cleanup_failed'));
            }
            trace('guard_write_retry_'+(attempt+1));
            await delay(attempt===1?150:600);
        }
    }
    return {
        async locked(channel){return (await load()).locks[pauseKey(channel)]},
        async set(channel,locked,trace=()=>{}){
            // Serialize updates across both plans and handles in this controller.
            const prior=pendingWrites.get(file.href)??Promise.resolve();
            const write=prior.catch(()=>{}).then(()=>persist(channel,locked,trace));
            pendingWrites.set(file.href,write);
            try{await write}finally{if(pendingWrites.get(file.href)===write)pendingWrites.delete(file.href)}
        }
    };
}
// Only a new merchant read can release a latch, never the idle document.
async function readProtectedPlan(page,job){
    const [id,name]=plans[job.channel];
    if(job.day!==shopDay())return null;
    inspected.delete(page);
    await loadPlan(page,id);
    const row=await page.evaluate(merchantRow,{url:listURL,id,name,job,apply:false});
    return job.day===shopDay() && Date.now()<job.expiresAt ? row?.status??null : null;
}
// Retry only inside the same live command after a dispatched pause and
// independent proof the plan stayed active. A restart never inherits this loop.
export async function executePause(page,job,trace,guard,getReadPage,authorize){
    if(job.target!=='已暂停'||![1,2,3].includes(job.pauseAttempt)||!getReadPage)return {state:'failed'};
    let clicked=false;
    for(let attempt=job.pauseAttempt;attempt<=3;attempt++){
        const retry=attempt!==job.pauseAttempt;
        const current={...job};
        let permitted=false;
        const before=async()=>{
            if(permitted)return true;
            if(retry){
                if(Date.now()+15000>=job.expiresAt || !await guard.locked(job.channel))return false;
                const grant=await authorize(attempt);
                if(!grant?.valid || !Number.isSafeInteger(grant.deadline))return false;
                current.expiresAt=Math.min(current.expiresAt,grant.deadline);
                if(Date.now()+10000>=current.expiresAt)return false;
                trace('pause_retry_'+attempt);
            }else{
                try{await guard.set(job.channel,true,trace)}
                catch{trace('guard_storage_error');throw Error('Pause guard unavailable')}
                trace('guard_locked');
            }
            permitted=true;
            return true;
        };
        const events=[];
        const record=step=>{events.push(step);trace(step)};
        try{
            if(retry){
                if(Date.now()+15000>=current.expiresAt)break;
                const reader=await getReadPage();
                if(!reader || reader===page)break;
                const state=await readProtectedPlan(reader,current);
                if(!state)break;
                if(state==='已暂停'){
                    if(await readProtectedPlan(page,current)==='已暂停')return {state:'verified',status:state};
                    break;
                }
                if(state!=='推广中')break;
            }
            const next=await applyPlan(page,current,record,null,before,getReadPage);
            clicked ||= events.includes('click_requested');
            if(next.state==='verified')return next;
            if(!clicked){
                if(permitted && next.state==='failed'){
                    await guard.set(job.channel,false,trace);
                    trace('guard_rolled_back');
                }
                return next;
            }
            // An interrupted retry cannot convert a previous click into a precheck failure.
            if(!events.includes('click_dispatched') || !events.includes('target_not_observed') ||
                events.includes('target_seen') || events.includes('alert') || events.includes('prompt') || !getReadPage || !authorize)break;
            if(attempt===3){trace('pause_attempts_exhausted');break}
        }catch{trace('pause_retry_unavailable');break}
    }
    trace('pause_attention_required');
    return {state:'unknown'};
}
async function guardedControl(page,job,trace,confirmStart,guard,getReadPage,authorize){
    const channel=job.channel;
    if(!allowedJob(job)||!Object.hasOwn(plans,channel)||!['推广中','已暂停'].includes(job.target)||
       job.day!==shopDay()||!(Date.now()<job.expiresAt))return {state:'failed'};
    const scheduled=Boolean(job.scheduled);
    if(scheduled){
        let locked;
        try{locked=await guard.locked(channel)}catch{trace('guard_blocked');trace('guard_storage_error');return {state:'unknown'}}
        if(locked){
            trace('guard_blocked');
            let status=null;
            try{
                status=await readProtectedPlan(page,job);
                if(status==='已暂停'){
                    status=null;
                    const reader=await getReadPage?.();
                    if(reader && reader!==page)status=await readProtectedPlan(reader,job);
                }
            }catch{}
            if(status!=='已暂停'){
                trace(status==='推广中'?'guard_still_active':'guard_read_unavailable');
                return {state:'unknown'};
            }
            try{await guard.set(channel,false,trace);trace('guard_released')}catch{trace('guard_storage_error');return {state:'unknown'}}
            // A held automatic start never dispatches: only a subsequent fresh request may start.
            if(job.target==='推广中'){trace('guard_start_blocked');return {state:'unknown'}}
            return {state:'verified',status};
        }
    }
    if(job.target==='已暂停' && [1,2,3].includes(job.pauseAttempt) && getReadPage){
        const result=await executePause(page,job,trace,guard,getReadPage,authorize);
        if(result.state==='verified'){
            try{await guard.set(channel,false,trace);trace('guard_released')}catch{trace('guard_storage_error')}
        }
        return result;
    }
    let armed=false;
    const beforePauseClick=scheduled&&job.target==='已暂停'?async()=>{
        if(armed)return true;
        try{await guard.set(channel,true,trace);armed=true;trace('guard_locked');return true}
        catch{trace('guard_storage_error');return false}
    }:undefined;
    const result=await applyPlan(page,job,trace,confirmStart,beforePauseClick,getReadPage);
    // Only a proven pre-click failure may roll back a lock acquired by this invocation.
    if(armed && result.state==='failed'){
        try{await guard.set(channel,false,trace);trace('guard_rolled_back')}catch{trace('guard_storage_error')}
    }
    if(result.state==='verified'&&result.status==='已暂停'){
        try{if(await guard.locked(channel)){await guard.set(channel,false,trace);trace('guard_released')}}catch{trace('guard_storage_error')}
    }
    return result;
}

const productionOrigin = origin => origin === 'https://happyspa.studio' || origin === 'https://heisderek.com'
function transport({origin,token,startedAt}) {
    if (!(productionOrigin(origin) || /^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) ||
        typeof token!=='string' || token.length<32 ||
        (productionOrigin(origin) && (!Number.isSafeInteger(startedAt) || startedAt<=0 || startedAt>Date.now())))
        throw Error('Invalid control configuration');
    return async(task,data)=>{
        const response=await fetch(origin+'/workbench/api/promotion/sync?task=control-'+task,{
            method:'POST',redirect:'error',signal:AbortSignal.timeout(task==='result'?4000:10000),
            headers:{'X-Promotion-Scheduler':'1','X-Promotion-Receipt':'2',authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify(data)
        });
        if (!response.ok) throw Error('Control '+task+' failed: '+response.status);
        return response.json();
    };
}

// Persist only the final, sanitized receipt. The outbox contains no executable jobs.
export async function createReceiptQueue(file=new URL('./promotion-receipts.json',import.meta.url)){
    const fs=await import('node:fs/promises');
    async function read(){
        let rows;
        try{rows=JSON.parse(await fs.readFile(file,'utf8'))}
        catch(error){if(error.code==='ENOENT')return [];throw error}
        if(!Array.isArray(rows) || rows.some(r=>!r || typeof r.id!=='string' ||
           !Object.hasOwn(plans,r.channel) || !['failed','verified','unknown'].includes(r.state)))
            throw Error('Invalid receipt queue');
        return rows;
    }
    async function write(rows){
        const tmp=new URL(file.href+'.tmp');
        const handle=await fs.open(tmp,'w',0o600);
        try{await handle.writeFile(JSON.stringify(rows));await handle.sync()}finally{await handle.close()}
        await fs.rename(tmp,file);
    }
    return {
        read,
        async put(receipt){
            const rows=await read();
            if(rows.some(r=>r.id===receipt.id))throw Error('Duplicate receipt');
            await write([...rows,receipt]);
        },
        async ack(id){await write((await read()).filter(r=>r.id!==id))}
    };
}

const deviceState=async(guard,queue,page)=>({page,fast:await guard.locked('fast'),
    standard:await guard.locked('standard'),pending:(await queue.read()).length});

// Heartbeat only. Never claim a job or grant execution permission on a failed page.
export async function reportDevice(options,page='unavailable'){
    const send=transport(options);
    let device;
    try{device=await deviceState(options.pauseGuard??await createPauseGuard(),
        options.receiptQueue??await createReceiptQueue(),page)}
    catch{device={page:'storage',fast:true,standard:true,pending:0}}
    await send('pulse',device);
}

// Rotate failed receipts so one conflicting result cannot starve later acknowledgements.
let nextReceipt=0;
export async function pollControl(page,options) {
    const {origin,startedAt,onDiagnostic,pauseGuard,getReadPage}=options;
    const send=transport(options);
    if(productionOrigin(origin) && typeof getReadPage!=='function')throw Error('Independent reader required');
    const guard=pauseGuard??await createPauseGuard();
    const queue=options.receiptQueue??(productionOrigin(origin)?await createReceiptQueue():null);
    let device;
    if(queue){
        // Flush at most one older receipt per cycle. A down channel must not starve the other.
        const backlog=await queue.read();
        const pending=backlog.length && backlog[nextReceipt%backlog.length];
        if(pending){
            try{
                const ack=await send('result',pending);
                if(ack.state!==pending.state)throw Error('Receipt mismatch');
                await queue.ack(pending.id);
                nextReceipt=0;
            }catch{
                nextReceipt=(nextReceipt+1)%backlog.length;
                try{onDiagnostic?.({at:Date.now(),channel:pending.channel,step:'receipt_deferred'})}catch{}
            }
        }
        device=await deviceState(guard,queue,'ready');
        const inspection=inspected.get(page);
        if(!inspection || inspection.day!==shopDay() || performance.now()-inspection.loadedAt>=30000)
            throw Error('Fresh inspection required');
        for(const [i,key] of managed.entries()){
            if(!legacy(key))device[key]=!inspection.states[i] || await guard.locked(key);
        }
        // Never unlock on a cached document. Require a new load AND an independent read.
        if(inspection.reloaded && getReadPage){
            inspection.reloaded=false;
            for(const [i,channel] of managed.entries()){
                if(!device[channel] || inspection.states[i]!=='已暂停')continue;
                let state;
                try{
                    const reader=await getReadPage();
                    if(reader===page)throw Error('Readback page must be separate');
                    state=await readProtectedPlan(reader,{day:inspection.day,channel,expiresAt:Date.now()+25000});
                }catch{
                    // Keep this latch closed without starving the other plan of a safety stop.
                    try{onDiagnostic?.({at:Date.now(),channel,target:'已暂停',step:'guard_read_unavailable'})}catch{}
                    continue;
                }
                if(state==='已暂停'){
                    try{await guard.set(channel,false)}
                    catch{
                        try{onDiagnostic?.({at:Date.now(),channel,target:state,step:'guard_storage_error'})}catch{}
                        continue;
                    }
                    device[channel]=false;
                    try{onDiagnostic?.({at:Date.now(),channel,target:state,step:'guard_released'})}catch{}
                }
            }
        }
    }
    const {job}=await send('poll',device?{device}:{});
    if(!job)return;
    const steps=[];
    const trace=step=>{
        steps.push(step);
        if(!Object.hasOwn(plans,job.channel) || !['已暂停','推广中'].includes(job.target))return;
        try{onDiagnostic?.({at:Date.now(),channel:job.channel,target:job.target,step})}catch{}
    };
    trace('claimed');
    const old=startedAt && !((job.requestedAt??job.expiresAt-90000)>=startedAt);
    const result=old?{state:'failed'}:
        await guardedControl(page,job,trace,async()=> (await send('check',{id:job.id})).valid===true,guard,getReadPage,
            attempt=>send('check',{id:job.id,channel:job.channel,target:'已暂停',attempt}));
    trace(result.state);
    const receipt={id:job.id,channel:job.channel,...result};
    // Finding an already paused plan is not evidence that we paused it.
    if(job.scheduled && job.target==='已暂停' && result.state==='verified' &&
       steps.includes('click_dispatched') && steps.includes('pause_confirm_dispatched'))receipt.pauseConfirmed=true;
    if(queue){
        if(result.state!=='verified'){
            receipt.reason=old?'expired':steps.includes('guard_storage_error')?'storage':
                steps.includes('guard_blocked')?'guard':steps.includes('prompt')?'prompt':
                steps.includes('alert')?'alert':steps.includes('event_blocked')?'blocked':
                result.state==='failed' && !steps.includes('click_requested')?'precheck':
                steps.includes('target_not_observed')?'readback':'interaction';
        }
        await queue.put(receipt);
    }
    const ack=await send('result',receipt);
    if(queue && ack.state===receipt.state)await queue.ack(job.id);
    return ack;
}
