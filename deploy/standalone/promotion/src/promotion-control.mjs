import {channels,extra,compatible,multiEnabled,groupRemaining} from './campaigns.mjs';
import { parseDevice, pulse, recordReceipt } from './promotion-execution.mjs';
import { schedulePoll, latestCommands, stopUnconfirmed } from './promotion-schedule.mjs';
import { json } from './app/response.mjs';

// A read-only verification token must never be sufficient to start a paid plan.
export const controlsEnabled = env => !!env.boundController || !!(env.PROMOTION_CONTROL_TOKEN?.length >= 32 &&
    env.PROMOTION_CONTROL_TOKEN !== env.DAILY_OPERATIONS_SYNC_TOKEN);
const TTL = 90000;
const ONLINE = 30000;
const stale = () => json({error:'状态或配置已变化，请重新核验后再操作'},409);
const unavailable = () => json({error:'启停服务未连接'},503);

export async function controlStatus(env,day,flows=[],capturedAt) {
    if (!controlsEnabled(env)) return {online:false};
    const [agent,latest,report]=await env.DB.batch([
        env.DB.prepare('SELECT seen_ms FROM promotion_control_agent WHERE id=1'),
        latestCommands(env.DB,new Date(Date.parse(day)-86400000).toISOString().slice(0,10)),
        env.DB.prepare('SELECT * FROM promotion_device WHERE id=1')
    ]);
    const now=Date.now(), holds={};
    const jobs=latest.results.filter(r=>r.business_date===day).map(r=>{
        let state=r.state;
        if(now-r.requested_ms>=TTL){
            if(state==='queued')state='expired';
            if(state==='running')state='unknown';
        }
        const pause=r.target==='已暂停' ? {
            reason:r.actor==='scheduler'?r.pause_reason:'manual',
            used:r.used_fen,limit:r.limit_fen,slotEnd:r.slot_end
        } : null;
        return {channel:r.channel,target:r.target,state,reason:r.reason,resolvedAt:r.resolved_ms,
            requestedAt:r.requested_ms,completedAt:r.completed_ms,...(pause?{pause}:{})};
    });
    for(const row of latest.results){
        if(!stopUnconfirmed(row,now,TTL))continue;
        const flow=flows.find(f=>f.id===row.channel);
        const checked=Date.parse(day+'T'+flow?.last+'+08:00');
        const end=row.completed_ms??row.requested_ms;
        const observed=capturedAt>end && capturedAt<=now && checked+999>=end &&
            now-checked>=-1000 && now-checked<90000 && now-capturedAt<90000 &&
            !['数据陈旧','来源未接入','阻塞'].includes(flow?.state);
        if(!observed || flow?.metrics?.status!=='已暂停'){
            holds[row.channel]=observed && flow?.metrics?.status==='推广中'?'active':'unconfirmed';
        }
    }
    const status={online:now-agent.results[0]?.seen_ms<ONLINE,scheduler:false,job:jobs[0],holds};
    const device=report.results[0];
    if(device){
        status.device={lastSeen:device.pulse_ms,online:now-device.pulse_ms<ONLINE,page:device.page_state,pending:device.pending,
            locked:{fast:!!device.fast_locked,standard:!!device.standard_locked}};
        for(const channel of ['fast','standard']){
            if(status.device.locked[channel] && !holds[channel])holds[channel]='locked';
        }
    }
    status.jobs=jobs;
    if(env.PROMOTION_SCHEDULE_ENABLED==='1'){
        const [pulse,runs,pending]=await env.DB.batch([
            env.DB.prepare('SELECT seen_ms FROM promotion_schedule_agent WHERE id=1'),
            env.DB.prepare(`SELECT channel,start_ms AS startMs,initial_fen AS initialFen
                FROM promotion_schedule_runs WHERE business_date=? AND start_ms<=? AND end_ms>?`)
                .bind(day,now,now),
            env.DB.prepare(`SELECT channel FROM promotion_rechecks JOIN daily_operations_drafts USING(business_date,revision)
                WHERE business_date=?`).bind(day)
        ]);
        status.rechecking=pending.results.map(row=>row.channel);
        status.scheduler=now-pulse.results[0]?.seen_ms<ONLINE;
        status.runs=Object.fromEntries(runs.results.map(({channel,...run})=>[channel,run]));
    }
    return status;
}

function startBudget(saved,flow) {
    const budget=saved?.fen, cost=flow?.metrics?.spent;
    return Number.isSafeInteger(budget) && Number.isSafeInteger(cost) && budget>cost ? budget : null;
}

export async function requestControl(request,env,day,actor) {
    if (!controlsEnabled(env)) return unavailable();
    const input=await request.json().catch(()=>null);
    if (!input || input.day!==day || !['fast','standard'].includes(input.channel)
        || !['推广中','已暂停'].includes(input.target) || !Number.isSafeInteger(input.capturedAt)
        || typeof input.version!=='string') return json({error:'请检查计划、操作和日期'},400);
    const {channel,target,capturedAt,version}=input;
    const now=Date.now(), db=env.DB;
    const source=await db.prepare('SELECT payload FROM daily_operations_source WHERE id=1 AND captured_at=?')
        .bind(capturedAt).first();
    if (!source) return stale();
    const data=JSON.parse(source.payload), flow=data.flows.find(f=>f.id===channel);
    const checked=Date.parse(day+'T'+flow?.last+'+08:00');
    if (data.day!==day || !(now-checked<300000) || now-capturedAt>=300000 ||
        ['来源未接入','数据陈旧'].includes(flow?.state) ||
        flow?.metrics?.status!==(target==='推广中'?'已暂停':'推广中')) return stale();
    if (target==='推广中') {
        const device=await db.prepare('SELECT * FROM promotion_device WHERE id=1').first();
        if(device && (device[channel+'_locked'] || device.pending || device.page_state!=='ready' || now-device.pulse_ms>=ONLINE))
            return unavailable();
        const row=await db.prepare('SELECT plan FROM daily_operations_drafts WHERE business_date=? AND revision=?')
            .bind(day,version).first();
        if(row && JSON.parse(row.plan).automatic)
            return json({error:'托管模式下如需自行启动，请先切换为人工模式'},409);
        if (!row || !startBudget(JSON.parse(row.plan)[channel],flow) || !(flow.metrics.budget>flow.metrics.spent))
            return json({error:'请核对当天已保存预算和剩余额度'},409);
    }
    // Check the displayed revision, agent heartbeat and outstanding work in the same insert.
    const result=await db.prepare(`INSERT INTO promotion_commands
        (request_id,business_date,channel,target,captured_ms,actor,revision,requested_ms,state)
        SELECT ?,?,?,?,?,?,?,?,'queued'
        WHERE EXISTS(SELECT 1 FROM promotion_control_agent WHERE id=1 AND seen_ms>?)
        AND EXISTS(SELECT 1 FROM daily_operations_source WHERE id=1 AND captured_at=?)
        AND COALESCE((SELECT revision FROM daily_operations_drafts WHERE business_date=?),'new')=?
        AND NOT EXISTS(SELECT 1 FROM promotion_commands WHERE business_date=?
            AND ((state IN ('queued','running') AND requested_ms>? AND (channel=? OR ?='推广中' OR state='queued'))
                OR (channel=? AND COALESCE(completed_ms,requested_ms)>=?)))
        ON CONFLICT DO NOTHING`).bind(crypto.randomUUID(),day,channel,target,capturedAt,actor,version,now,
            now-ONLINE,capturedAt,day,version,day,now-TTL,channel,target,channel,capturedAt).run();
    return result.meta.changes ? json({state:'queued'}) : stale();
}

// Grant the next pause attempt once, while the original command still owns
// this plan. A previous slot's failure cannot interrupt a new slot.
async function approvePauseRetry(db,day,now,{id,channel,attempt}) {
    if(![2,3].includes(attempt)||!channels.includes(channel))return stale();
    const row=await db.prepare(`SELECT c.revision,c.requested_ms,d.plan,c.actor
        FROM promotion_commands c LEFT JOIN daily_operations_drafts d ON d.business_date=c.business_date
        WHERE c.request_id=? AND c.channel=? AND c.business_date=? AND c.target='已暂停'
        AND c.state='running' AND c.requested_ms>? AND COALESCE(d.revision,'new')=c.revision`)
        .bind(id,channel,day,now-TTL+15000).first();
    if(!row)return stale();
    const draft=JSON.parse(row.plan||'null');
    if(row.actor==='scheduler'&&!draft?.automatic)return stale();
    const starts=draft?.automatic ? (draft[channel]?.windows??[]).map(w=>Date.parse(day+'T'+w.start+':00+08:00')) : [];
    const deadline=Math.min(row.requested_ms+TTL, ...starts.filter(t=>t>row.requested_ms));
    if(now+15000>=deadline)return stale();
    const result=await db.prepare(`INSERT INTO promotion_execution(request_id,attempt)
        SELECT request_id,? FROM promotion_commands WHERE request_id=? AND state='running'
        AND revision=COALESCE((SELECT revision FROM daily_operations_drafts WHERE business_date=?),'new')
        AND NOT EXISTS(SELECT 1 FROM promotion_commands WHERE channel=? AND requested_ms>? AND business_date=?)
        AND COALESCE((SELECT attempt FROM promotion_execution WHERE request_id=?),1)=?
        ON CONFLICT(request_id) DO UPDATE SET attempt=excluded.attempt
            WHERE promotion_execution.outcome IS NULL AND promotion_execution.resolved_ms IS NULL`)
        .bind(attempt,id,day,channel,row.requested_ms,day,id,attempt-1).run();
    return result.meta.changes?json({valid:true,deadline}):stale();
}

export async function runControl(request,env,day,task) {
    const now=Date.now(), db=env.DB;
    if(task==='control-pulse'){
        const report=parseDevice(await request.json().catch(()=>null));
        if(!report)return stale();
        await pulse(db,now,report);
        return json({ok:true});
    }
    if (task==='control-check') {
        const body=await request.json().catch(()=>null);
        if(env.PROMOTION_SCHEDULE_ENABLED!=='1' || typeof body?.id!=='string')return stale();
        if(body.target==='已暂停')return approvePauseRetry(db,day,now,body);
        // A newer *verified* read is safe only if the protected values are unchanged.
        const row=await db.prepare(`SELECT c.channel,c.captured_ms,json_extract(d.plan,'$.group') AS grouped,COALESCE(a.spent_fen,r.initial_fen) AS expected_spent,e.platform_fen,
            s.captured_at,json_extract(s.payload,'$.day') AS day,json_extract(s.payload,'$.flows') AS flows,
            v.state AS verification,v.request_id=json_extract(s.payload,'$.verificationId') AS matched,
            recovery.second_read AS recovery_read, v.request_id AS read_id,
            prior.captured_ms AS prior_ms,json_extract(prior.facts,'$.'||c.channel||'.last') AS prior_checked,
            device.pending,device.page_state,device.pulse_ms,
            CASE WHEN c.channel='fast' THEN device.fast_locked ELSE device.standard_locked END AS locked
            FROM promotion_commands c
            JOIN promotion_schedule_runs r ON r.request_id=c.request_id
            JOIN daily_operations_drafts d ON d.business_date=c.business_date AND d.revision=c.revision
            JOIN daily_operations_source s ON s.id=1
            JOIN promotion_verification v ON v.id=1
            LEFT JOIN promotion_execution e ON e.request_id=c.request_id
            LEFT JOIN promotion_restart_readings a ON a.request_id=c.request_id
            LEFT JOIN promotion_recovery_starts recovery ON recovery.request_id=c.request_id
            LEFT JOIN promotion_recovery_reads prior ON prior.request_id=recovery.first_read
            LEFT JOIN promotion_device device ON device.id=1
            WHERE c.request_id=? AND c.business_date=? AND c.state='running' AND c.requested_ms>?
            AND c.target='推广中' AND r.end_ms>? AND json_extract(d.plan,'$.automatic')=1`)
            .bind(body.id,day,now-TTL,now+5000).first();
        if(!row || row.day!==day || row.captured_at>now || now-row.captured_at>=TTL)return stale();
        if(extra.includes(row.channel)&&!row.grouped)return stale();
        if(row.grouped&&row.channel!=='fast'&&(!multiEnabled(env)||row.verification!=='verified'||!row.matched||
            groupRemaining(JSON.parse(row.grouped),JSON.parse(row.flows),day,now)<=0||
            !compatible(row.channel,JSON.parse(row.flows),day,now)))return stale();
        const flow=JSON.parse(row.flows).find(f=>f.id===row.channel);
        const checked=Date.parse(day+'T'+flow?.last+'+08:00');
        // Automatic recovery is tied to this exact confirmed pair. A failed or
        // replaced lease, a new lock or an unacknowledged result cancels it.
        if(row.recovery_read && (row.verification!=='verified' || !row.matched ||
            row.read_id!==row.recovery_read || row.captured_at!==row.captured_ms ||
            !row.prior_ms || now-row.prior_ms>=TTL || !(now-Date.parse(day+'T'+row.prior_checked+'+08:00')<TTL) ||
            row.locked!==0 || row.pending!==0 || now-row.pulse_ms>=ONLINE ||
            !['ready','busy'].includes(row.page_state)))return stale();
        const valid=now-checked>=-1000 && now-checked<TTL &&
            !['数据陈旧','阻塞','来源未接入'].includes(flow?.state) && flow?.metrics?.status==='已暂停' &&
            (row.captured_at===row.captured_ms ||
             (row.captured_at>row.captured_ms && row.verification==='verified' && row.matched &&
              flow.metrics.spent===row.expected_spent && flow.metrics.budget===row.platform_fen));
        return valid?json({valid:true}):stale();
    }
    if (task==='control-poll') {
        const data=await request.json().catch(()=>null);
        const device=parseDevice(data?.device);
        if(data?.device!==undefined && !device)return stale();
        if(device){
            await pulse(db,now,device);
            if(device.page!=='ready')return json({job:null});
        }
        // Claim once. Never requeue uncertain writes, even after a process crash.
        const [,claim]=await db.batch([
            db.prepare(`INSERT INTO promotion_control_agent VALUES(1,?) ON CONFLICT(id)
                DO UPDATE SET seen_ms=excluded.seen_ms WHERE seen_ms<=?`).bind(now,now-10000),
            db.prepare(`UPDATE promotion_commands SET state='running',claimed_ms=? WHERE business_date=?
                AND state='queued' AND requested_ms>? RETURNING *`).bind(now,day,now-TTL)
        ]);
        const row=claim.results[0];
        if (!row) {
            const enabled=env.PROMOTION_SCHEDULE_ENABLED==='1' && request.headers.get('X-Promotion-Scheduler')==='1';
            return json({job:enabled?await schedulePoll(db,day,now,TTL,device,multiEnabled(env)):null});
        }
        const snapshot=await db.prepare('SELECT captured_at,payload FROM daily_operations_source WHERE id=1').first();
        const flow=snapshot && JSON.parse(snapshot.payload).flows.find(f=>f.id===row.channel);
        const draft=await db.prepare('SELECT revision,plan FROM daily_operations_drafts WHERE business_date=?').bind(day).first();
        const budget=draft ? JSON.parse(draft.plan)[row.channel].fen : null;
        if (!flow || snapshot.captured_at!==row.captured_ms || (row.target==='推广中' && (device?.[row.channel] || device?.pending)) ||
            (row.target==='推广中' && (!budget || draft.revision!==row.revision))) {
            await db.prepare("UPDATE promotion_commands SET state='failed',completed_ms=? WHERE request_id=?")
                .bind(now,row.request_id).run();
            return json({job:null});
        }
        return json({job:{id:row.request_id,day,channel:row.channel,target:row.target,
            ...(row.target==='已暂停'?{pauseAttempt:1}:{}),
            expiresAt:row.requested_ms+TTL,budget,platformBudget:flow.metrics.budget??null}});
    }
    if (task!=='control-result') return json({error:'无效操作'},400);
    const body=await request.json().catch(()=>null);
    if (!body || typeof body.id!=='string' || !channels.includes(body.channel) ||
        !['verified','failed','unknown'].includes(body.state)) return json({error:'回执格式无效'},400);
    const status=body.status;
    if ((status!=null || body.state==='verified') && !['推广中','已暂停'].includes(status)) return stale();
    const receipt=await recordReceipt(db,day,now,TTL,body);
    if(!receipt)return stale();
    if((receipt.late || receipt.duplicate) && request.headers.get('X-Promotion-Receipt')!=='2')return stale();
    return json(receipt);
}
