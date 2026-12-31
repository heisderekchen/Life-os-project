// Only a capable miniDesktop poll may claim scheduled work. No timers in the UI.
import {channels,extra,compatible,groupRemaining} from './campaigns.mjs';
const active='推广中', paused='已暂停';
const at=(day,time)=>Date.parse(day+'T'+time+':00+08:00');

export function currentSlot(day,plan,now) {
    return plan?.windows.find(w=>at(day,w.start)<=now && now<at(day,w.end));
}

// A new sample is not permission to click an unconfirmed stop again.
// Intake, scheduling and the dashboard use the same freshness limits.
export const leaseMs=150000;
export function stopUnconfirmed(command,now,ttl) {
    return command?.target===paused && !command.resolved_ms && (['unknown','failed'].includes(command.state) ||
        (command.state==='running' && now-command.requested_ms>=ttl));
}

// This is the minimum interval *after a reading*, not a promise about billing latency.
// One observation covers both plans. Use the tighter of the three spending caps.
export function monitorInterval(day,now,plan,flows,runs,holds={}) {
    if(!plan?.automatic)return null;
    let interval=Infinity;
    for(const channel of channels){
        const config=plan[channel];
        if(!config)continue;
        const slot=currentSlot(day,config,now);
        const preflight=config.windows.some(w=>at(day,w.start)>now && at(day,w.start)-now<=30000);
        if(holds[channel]){interval=Math.min(interval,45000);continue}
        if(!slot && !preflight)continue;
        const metrics=flows.find(f=>f.id===channel)?.metrics;
        const run=runs[channel];
        let ms=30000;
        if(slot && run?.startMs===at(day,slot.start) && metrics?.status===active &&
            Number.isSafeInteger(metrics.spent) && Number.isSafeInteger(metrics.budget)){
            const initial=run.initialFen;
            const cap=Math.min(slot.fen,config.fen-initial,metrics.budget-initial);
            const used=metrics.spent-initial;
            if(cap>0 && used>=0){
                const percent=100*used/cap;
                ms=percent>=95?5000:percent>=80?10000:percent>=50?15000:30000;
            }
        }
        interval=Math.min(interval,ms);
    }
    return Number.isFinite(interval)?interval:null;
}

// Fetch at most one command per channel, including a lost receipt across midnight.
export function latestCommands(db,since) {
    return db.prepare(`SELECT c.channel,c.target,c.state,c.actor,c.request_id,c.requested_ms,c.completed_ms,c.business_date,
            c.revision,e.reason,e.attempt,e.resolved_ms,e.platform_fen,a.spent_fen,
            p.reason AS pause_reason,p.used_fen,p.limit_fen,p.slot_end,
            eligible.pause_id AS recoverable,started.pause_id AS recovered_from
        FROM promotion_commands c LEFT JOIN promotion_execution e ON e.request_id=c.request_id
        LEFT JOIN promotion_restart_readings a ON a.request_id=c.request_id
        LEFT JOIN promotion_pause_reasons p ON p.request_id=c.request_id
        LEFT JOIN promotion_recovery_starts eligible ON eligible.pause_id=c.request_id AND eligible.request_id IS NULL AND eligible.confirmed=1
        LEFT JOIN promotion_recovery_starts started ON started.request_id=c.request_id
        WHERE c.rowid IN (
            ${channels.map(()=>`SELECT (SELECT rowid FROM promotion_commands WHERE business_date>=? AND channel=?
                    ORDER BY business_date DESC,requested_ms DESC LIMIT 1)`).join(' UNION ALL ')}
        ) ORDER BY requested_ms DESC`).bind(...channels.flatMap(key=>[since,key]));
}

// A poll is not a reading. Both leases must start after the confirmed stop
// and independently establish a paused, affordable plan within this run.
function canResume({last,day,now,channel,run,slot,config,collector,snapshot,reads,device,revision}) {
    if(!last?.recoverable || last.actor!=='scheduler' || last.pause_reason!=='stale' ||
       last.state!=='verified' || last.target!==paused || !last.completed_ms ||
       last.business_date!==day || last.revision!==revision || last.requested_ms<run.start_ms ||
       run.end_ms!==at(day,slot.end) || last.slot_end!==slot.end ||
       device?.page!=='ready' || device[channel]!==false || device.pending!==0 ||
       reads.length!==2 || collector?.state!=='verified' ||
       reads[1].request_id!==collector.request_id || snapshot.verification_id!==collector.request_id ||
       reads[1].captured_ms!==snapshot.captured_at)return false;
    let floor=Math.max(run.initial_fen,last.used_fen??0);
    let previous=last.completed_ms;
    let previousCheck=0;
    for(const read of reads){
        const fact=JSON.parse(read.facts)[channel];
        const checked=Date.parse(day+'T'+fact?.last+'+08:00');
        if(read.requested_ms<previous || read.captured_ms<=previous || read.captured_ms>now ||
           now-read.captured_ms>=90000 || !(checked>previousCheck && checked+999>=read.requested_ms &&
           checked<=now+1000 && now-checked<90000) || fact.status!==paused ||
           // The legacy board may lack its own stop receipt. Require the
           // scheduler's physical proof above and the same fresh data as control-check.
           ['数据陈旧','来源未接入','阻塞'].includes(fact.state) ||
           !Number.isSafeInteger(fact.spent) || !Number.isSafeInteger(fact.budget) ||
           fact.spent<floor || fact.spent>=Math.min(config.fen,fact.budget,run.initial_fen+slot.fen))return false;
        previous=read.captured_ms;
        previousCheck=checked;
        floor=fact.spent;
    }
    return true;
}

export async function schedulePoll(db,day,now,ttl,device=null,multi=false) {
    const yesterday=new Date(at(day,'00:00')).toISOString().slice(0,10);
    const [,saved,source,agent,history,runs,checks]=await db.batch([
        db.prepare(`INSERT INTO promotion_schedule_agent VALUES(1,?) ON CONFLICT(id)
            DO UPDATE SET seen_ms=excluded.seen_ms WHERE seen_ms<=?`).bind(now,now-10000),
        db.prepare('SELECT plan,revision FROM daily_operations_drafts WHERE business_date=?').bind(day),
        db.prepare(`SELECT captured_at,json_extract(payload,'$.day') AS day,
            json_extract(payload,'$.verificationId') AS verification_id,json_extract(payload,'$.flows') AS flows FROM daily_operations_source WHERE id=1`),
        db.prepare('SELECT request_id,last_poll_ms,state,requested_ms FROM promotion_verification WHERE id=1'),
        latestCommands(db,yesterday),
        db.prepare(`SELECT r.* FROM promotion_schedule_runs r
            JOIN daily_operations_drafts d ON r.business_date=d.business_date
            WHERE r.business_date>=? AND json_extract(d.plan,'$.automatic')=1 ORDER BY r.start_ms DESC`)
            .bind(yesterday),
        db.prepare(`SELECT q.* FROM promotion_rechecks q JOIN daily_operations_drafts d USING(business_date,revision)
            WHERE q.business_date=?`).bind(day)
    ]);
    const draft=saved.results[0], plan=JSON.parse(draft?.plan||'null');
    const snapshot=source.results[0];
    const flows=JSON.parse(snapshot?.flows||'[]');
    const remaining=groupRemaining(plan?.group,flows,day,now);
    const collector=agent.results[0];
    const reads=history.results.some(row=>row.recoverable)
        ? (await db.prepare('SELECT * FROM promotion_recovery_reads ORDER BY captured_ms').all()).results : [];
    const actions=[], updates=[];
    const capture=snapshot?.captured_at??0;
    const finish=channel=>db.prepare(`DELETE FROM promotion_rechecks WHERE business_date=? AND channel=?
        AND revision=? AND EXISTS (SELECT 1 FROM daily_operations_source WHERE id=1 AND captured_at=?)`)
        .bind(day,channel,draft.revision,capture);
    const holds={},currentRuns={};
    let followUp=false;
    for(const channel of channels){
        if(extra.includes(channel)&&typeof device?.[channel]!=='boolean')continue;
        const config=plan?.automatic && plan[channel]?.windows.length?plan[channel]:null;
        const slot=currentSlot(day,config,now);
        const start=slot && at(day,slot.start);
        const last=history.results.find(r=>r.channel===channel);
        if(last && ['queued','running'].includes(last.state) && now-last.requested_ms<ttl)continue;
        const check=checks.results.find(r=>r.channel===channel);
        const run=runs.results.find(r=>r.channel===channel && r.start_ms===start)
            ?? runs.results.find(r=>r.channel===channel);
        // Manual takeover releases today's runs. A managed run from yesterday
        // still needs its midnight stop until an operator takes control.
        const adopted=run?.request_id.startsWith('observed:') &&
            (!last || last.requested_ms<Number(run.request_id.split(':')[1]));
        const owned=run && (last?.request_id===run.request_id || adopted);
        const uncertain=stopUnconfirmed(last,now,ttl);
        if(!check && !config && !owned && !(uncertain && run && last.requested_ms>=run.start_ms))continue;
        const same=run && start===run.start_ms;
        const flow=snapshot?.day===day && flows.find(f=>f.id===channel);
        const checked=Date.parse(day+'T'+flow?.last+'+08:00');
        const m=flow?.metrics;
        const fresh=now-checked>=-1000 && snapshot.captured_at<=now && now-checked<90000 && now-snapshot.captured_at<90000 &&
            !['数据陈旧','来源未接入','阻塞'].includes(flow?.state) && [active,paused,'已结束'].includes(m?.status);
        const after=!last || (snapshot?.captured_at>(last.completed_ms??last.requested_ms) &&
            checked+999>=(last.completed_ms??last.requested_ms));
        // A snapshot from before the save, an in-flight read or a history import
        // cannot authorize an edit. Existing stale-data safety stops still apply.
        const rechecked=check && fresh && after && collector?.state==='verified' &&
            collector.request_id===snapshot.verification_id && collector.request_id!==check.prior_lease &&
            collector.requested_ms>=check.saved_ms && capture>=check.saved_ms && checked+999>=check.saved_ms;
        if(fresh && after && m.status==='已结束'){
            if(rechecked)updates.push(finish(channel));
            continue;
        }
        if(check && !rechecked){
            followUp=true;
            if(!owned || fresh)continue;
        }
        // Only explicit proof that the browser never attempted a click permits
        // a new decision. Keep retries bounded and require a new observation.
        // An uncommitted guard is a pre-click failure only with an explicit failed
        // receipt. Never retry uncertain delivery, a held plan, or a later slot.
        const storageStop=last?.target===paused && last.reason==='storage';
        const nextStart=storageStop?Math.min(...(config?.windows??[]).map(w=>at(day,w.start))
            .filter(start=>last.requested_ms<start)):Infinity;
        const storageBeforeClick=storageStop &&
            device?.page==='ready' && device[channel]===false && device.pending===0 &&
            now>=last.requested_ms && now-last.requested_ms<ttl && now+15000<nextStart;
        const precheck=last?.state==='failed' && (last.reason==='precheck' || storageBeforeClick) && last.actor==='scheduler'
            && last.business_date===day && last.revision===(draft?.revision??'new') && last.attempt<3;
        const retry=precheck && fresh && after && now-last.completed_ms>=15000;
        const retryStart=retry && !last.recovered_from && owned && same && last.target===active && m.status===paused &&
            run.end_ms===at(day,slot.end) && m.spent===(last.spent_fen??run.initial_fen) && m.budget===last.platform_fen;
        const retryStop=retry && uncertain && last.target===paused && m.status===active;
        if(device?.[channel] || (uncertain && !retryStop && !(fresh && after && m.status===paused))){
            holds[channel]=true;
            followUp=true;
            continue;
        }
        if(same)currentRuns[channel]={startMs:start,initialFen:run.initial_fen};
        const spent=m?.spent;
        const known=fresh && Number.isSafeInteger(spent) && spent>=0 && Number.isSafeInteger(m.budget);
        const running=fresh && m.status===active;
        const end=slot && at(day,slot.end);
        const overlap=rechecked && slot && run && start<run.end_ms && end>run.start_ms;
        // Moving the window or re-opening it must not grant a second allowance.
        // For an active plan with no start reading, count all known daily spend.
        const initial=same || overlap ? run.initial_fen : running ? 0 : spent;
        const shared=channel==='fast'?Infinity:remaining;
        const limit=known && slot?Math.min(config.fen,m.budget,initial+slot.fen,spent+shared):0;
        const safe=known && spent<limit && spent>=initial;
        const wasStopped=last?.target===paused && last.requested_ms>=start;
        const adjacent=wasStopped && last.actor==='scheduler' && last.state==='verified' &&
            run?.end_ms===start && last.requested_ms<start+ttl;
        const revised=rechecked && slot && last?.actor==='scheduler' && last.revision!==draft.revision &&
            last.state==='verified' && last.requested_ms<check.saved_ms;
        const recovery=same && slot && !check && safe && after && m.status===paused &&
            canResume({last,day,now,channel,run,slot,config,collector,snapshot,reads,device,revision:draft.revision});
        const veto=wasStopped && !revised && !adopted;
        const due=owned && (!slot || !safe || (!rechecked && (!same || now>=run.end_ms)));
        if(retryStop || (due && !(fresh && after && !running)) ||
           (running && after && (config || rechecked) && (!slot || (!same && !rechecked) || !safe || veto))){
            const reason=retryStop && last.pause_reason ? last.pause_reason :
                !fresh?'stale':!slot?'outside':!known || spent<initial || shared===0?'unconfirmed':
                spent>=m.budget?'platform':spent>=config.fen?'daily':spent>=initial+slot.fen?'slot':
                veto && last.actor!=='scheduler'?'manual':'boundary';
            const used=reason==='slot'?spent-initial:spent;
            const cap=reason==='platform'?m?.budget:reason==='daily'?config?.fen:slot?.fen;
            // The legacy 'stale' reason also covers blocked and future-dated
            // readings. Only a real 90-second expiry can authorize recovery.
            const expired=capture<=now && checked<=now+1000 &&
                (now-checked>=90000 || now-capture>=90000);
            // The first post-start collection may itself be the one that failed.
            const confirmedStart=!after && last?.target===active && last.state==='verified';
            actions.unshift({channel,target:paused,attempt:retryStop?last.attempt+1:1,
                reason,arm:!extra.includes(channel) && reason==='stale' && expired && owned && same && !check &&
                    (m?.status===active || (m?.status===paused && confirmedStart)) &&
                    Number.isSafeInteger(spent) && spent>=initial && spent<Math.min(config.fen,m.budget,initial+slot.fen),
                used:retryStop?last.used_fen:used,cap:retryStop?last.limit_fen:cap,
                slotEnd:retryStop?last.slot_end:slot?.end,
                end:retryStop && storageBeforeClick?nextStart:undefined});
        } else if(!device?.pending && slot &&
            (!plan.group || channel==='fast' || (multi && device?.page==='ready' &&
              collector?.request_id===snapshot.verification_id && !!snapshot.verification_id &&
              compatible(channel,flows,day,now))) &&
            (!extra.includes(channel) || (multi && plan.group && device[channel]===false)) && (!same || retryStart || revised || recovery) && safe && after && m.status===paused &&
            collector?.state==='verified' && now-collector.last_poll_ms<90000 && snapshot.captured_at<=now &&
            (!last || last.requested_ms<start || adjacent || retryStart || revised || recovery) && now+20000<end){
            actions.push({channel,target:active,start,attempt:retryStart?last.attempt+1:1,
                resume:recovery?last.request_id:null,
                previous:same?run.request_id:null,guard:(adjacent||retryStart||revised||recovery)?last.requested_ms+1:start,
                end,initial,spent,limit,platform:m.budget});
        } else if(rechecked && !device?.pending){
            if(running && safe && slot){
                // Track a matching active plan without sending a stop/start pair.
                const trackingId=overlap && owned ? run.request_id : 'observed:'+capture+':'+channel;
                if(overlap){
                    updates.push(db.prepare(`UPDATE promotion_schedule_runs SET start_ms=?,end_ms=?,request_id=?
                        WHERE request_id=? AND EXISTS (SELECT 1 FROM promotion_rechecks
                        WHERE business_date=? AND channel=? AND revision=?)
                        AND EXISTS (SELECT 1 FROM daily_operations_source WHERE id=1 AND captured_at=?)`)
                        .bind(start,end,trackingId,run.request_id,day,channel,draft.revision,capture));
                } else {
                    updates.push(db.prepare(`INSERT OR IGNORE INTO promotion_schedule_runs
                        SELECT ?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM promotion_rechecks
                        WHERE business_date=? AND channel=? AND revision=?)
                        AND EXISTS (SELECT 1 FROM daily_operations_source WHERE id=1 AND captured_at=?)`)
                        .bind(day,channel,start,end,initial,trackingId,day,channel,draft.revision,capture));
                }
            }
            updates.push(finish(channel));
        }
        if((owned && !after) || uncertain || device?.[channel])followUp=true;
    }
    if(updates.length)await db.batch(updates);
    if(!actions.length){
        const interval=monitorInterval(day,now,plan,flows,currentRuns,holds) ?? (followUp?45000:null);
        // Never race a valid lease or replay an old task. Back off on failures.
        const reading=snapshot?.day===day?snapshot.captured_at:0;
        if(interval && collector && (collector.state!=='verified' || now-reading>=interval) &&
            now-collector.requested_ms>=interval && (['failed','verified'].includes(collector.state) ||
                now-collector.requested_ms>=leaseMs)){
            await db.prepare(`UPDATE promotion_verification SET business_date=?,request_id=?,
                requested_ms=?,trigger_kind='scheduled',state='queued'
                WHERE id=1 AND requested_ms=? AND state=? AND
                ((state='verified' AND requested_ms<=?) OR (state='failed' AND requested_ms<=?)
                 OR requested_ms<=?)
                AND COALESCE((SELECT revision FROM daily_operations_drafts WHERE business_date=?),'new')=?`)
                .bind(day,crypto.randomUUID(),now,collector.requested_ms,collector.state,
                    now-interval,now-45000,now-leaseMs,day,draft?.revision??'new').run();
        }
        return null;
    }
    const {channel,target,start,end,initial,spent,limit,platform,guard,attempt,previous,reason,used,cap,slotEnd,arm,resume}=actions[0];
    const id=crypto.randomUUID(), revision=draft?.revision??'new';
    // A safety stop may be required even if a start used the last snapshot.
    // Reserve negative capture IDs for those stops (one per observation).
    // Recheck the exact pair inside the claim transaction. A concurrent failure,
    // replacement lease or another controller must not consume stale evidence.
    const resumeGuard=resume?`AND EXISTS (SELECT 1 FROM promotion_recovery_starts
            WHERE pause_id=? AND request_id IS NULL AND confirmed=1)
        AND EXISTS (SELECT 1 FROM promotion_verification WHERE id=1 AND state='verified' AND request_id=?)
        AND EXISTS (SELECT 1 FROM promotion_recovery_reads WHERE request_id=?)
        AND EXISTS (SELECT 1 FROM promotion_device WHERE page_state='ready' AND pending=0
            AND CASE WHEN ?='fast' THEN fast_locked ELSE standard_locked END=0)`:'';
    const claim=db.prepare(`INSERT INTO promotion_commands
        (request_id,business_date,channel,target,captured_ms,actor,revision,requested_ms,claimed_ms,state)
        SELECT ?,?,?,?,?,'scheduler',?,?,?,'running'
        WHERE COALESCE((SELECT revision FROM daily_operations_drafts WHERE business_date=?),'new')=?
        AND COALESCE((SELECT captured_at FROM daily_operations_source WHERE id=1),0)=?
        AND (? IS NULL OR EXISTS(SELECT 1 FROM promotion_schedule_runs
            WHERE business_date=? AND channel=? AND start_ms=? AND request_id=?))
        AND NOT EXISTS(SELECT 1 FROM promotion_commands WHERE business_date=?
            AND channel=? AND ((state IN ('queued','running') AND requested_ms>?) OR requested_ms>=?))
        ${resumeGuard}
        ON CONFLICT DO NOTHING`).bind(id,day,channel,target,target===active?capture:-capture,
            revision,now,now,day,revision,capture,previous??null,day,channel,start??null,previous??null,day,channel,now-ttl,guard??now,
            ...(resume?[resume,reads[1].request_id,reads[0].request_id,channel]:[]));
    const statements=[claim,db.prepare(`INSERT INTO promotion_execution(request_id,attempt,platform_fen)
        SELECT request_id,?,? FROM promotion_commands WHERE request_id=?`).bind(attempt,platform??null,id)];
    if(target===active)statements.push(db.prepare(`INSERT INTO promotion_schedule_runs
        SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM promotion_commands WHERE request_id=?)
        ON CONFLICT(business_date,channel,start_ms) DO UPDATE SET request_id=excluded.request_id,
            end_ms=excluded.end_ms,initial_fen=excluded.initial_fen WHERE promotion_schedule_runs.request_id=?`)
        .bind(day,channel,start,end,initial,id,id,previous??null));
    else statements.push(db.prepare(`INSERT INTO promotion_pause_reasons
        SELECT request_id,?,?,?,? FROM promotion_commands WHERE request_id=?`)
        .bind(reason,used??null,cap??null,slotEnd??null,id));
    if(arm)statements.push(db.prepare(`INSERT INTO promotion_recovery_starts(pause_id)
        SELECT request_id FROM promotion_commands WHERE request_id=?`).bind(id));
    if(resume)statements.push(db.prepare(`UPDATE promotion_recovery_starts
        SET request_id=?, first_read=?, second_read=? WHERE pause_id=? AND request_id IS NULL
        AND EXISTS(SELECT 1 FROM promotion_commands WHERE request_id=?)`)
        .bind(id,reads[0].request_id,reads[1].request_id,resume,id));
    if(target===active && initial!==spent){
        statements.push(db.prepare(`INSERT INTO promotion_restart_readings
            SELECT request_id,? FROM promotion_commands WHERE request_id=?`).bind(spent,id));
    }
    if(checks.results.some(r=>r.channel===channel)){
        statements.push(db.prepare(`DELETE FROM promotion_rechecks WHERE business_date=? AND channel=? AND revision=?
            AND EXISTS (SELECT 1 FROM promotion_commands WHERE request_id=?)`).bind(day,channel,revision,id));
    }
    const [result]=await db.batch(statements);
    if(!result.meta.changes)return null;
    return {id,day,channel,target,scheduled:true,...(plan?.group?{grouped:true}:{}),requestedAt:now,...(target===paused?{pauseAttempt:attempt}:{}),
        expiresAt:Math.min(now+ttl,end??Infinity),budget:limit??null,platformBudget:platform??null};
}
