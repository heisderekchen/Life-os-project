import {channels} from './campaigns.mjs';
// Only the dedicated control token may submit these fixed diagnostic categories.
const reasons=new Set(['precheck','expired','guard','storage','prompt','alert','readback','interaction','blocked']);
export function parseDevice(input){
    if(!input || !['ready','unavailable','storage','busy'].includes(input.page) ||
        typeof input.fast!=='boolean' || typeof input.standard!=='boolean' ||
        !Number.isSafeInteger(input.pending) || input.pending<0 || input.pending>1000)return null;
    return input;
}
export async function pulse(db,now,device){
    await db.prepare(`INSERT INTO promotion_device VALUES(1,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
        pulse_ms=excluded.pulse_ms,page_state=excluded.page_state,fast_locked=excluded.fast_locked,
        standard_locked=excluded.standard_locked,pending=excluded.pending
        WHERE pulse_ms<=? OR (pulse_ms<=? AND (page_state<>excluded.page_state OR fast_locked<>excluded.fast_locked
        OR standard_locked<>excluded.standard_locked OR pending<>excluded.pending))`)
        .bind(now,device.page,+device.fast,+device.standard,device.pending,now-10000,now).run();
}

// The first terminal receipt wins, including when the HTTP response was lost.
// A late receipt is archived only; it must never revive an expired business action.
export async function recordReceipt(db,day,now,ttl,body){
    const {id,channel,state,status,reason=null}=body;
    if(reason!==null && (!reasons.has(reason) || state==='verified' ||
        (reason==='precheck' && state!=='failed')))return null;
    // Record physical confirmation only on the first, in-time result.
    // Older clients and no-op readbacks may verify a stop but cannot re-arm it.
    const proof=body.pauseConfirmed===true && state==='verified' && status==='已暂停';
    const results=await db.batch([
        db.prepare(`INSERT INTO promotion_execution(request_id,outcome,reason,received_ms)
            SELECT request_id,?,?,? FROM promotion_commands WHERE request_id=? AND channel=?
            AND state='running' AND (?!='verified' OR target=?)
            ON CONFLICT(request_id) DO UPDATE SET outcome=excluded.outcome,reason=excluded.reason,
                received_ms=excluded.received_ms WHERE promotion_execution.outcome IS NULL`)
            .bind(state,reason,now,id,channel,state,status??null),
        db.prepare(`UPDATE promotion_commands SET state=?,completed_ms=?
            WHERE business_date=? AND request_id=? AND channel=? AND state='running' AND requested_ms>?
            AND EXISTS(SELECT 1 FROM promotion_execution WHERE request_id=? AND outcome=? AND received_ms=?
                AND reason IS ?)`).bind(state,now,day,id,channel,now-ttl,id,state,now,reason),
        ...(proof?[db.prepare(`UPDATE promotion_recovery_starts SET confirmed=1
            WHERE pause_id=? AND changes()=1 AND EXISTS (
                SELECT 1 FROM promotion_commands WHERE request_id=? AND channel=? AND state='verified'
                AND target='已暂停' AND actor='scheduler' AND completed_ms=?)`).bind(id,id,channel,now)]:[]),
        db.prepare(`SELECT c.state,c.target,e.outcome,e.reason FROM promotion_commands c JOIN promotion_execution e
            ON c.request_id=e.request_id WHERE c.request_id=? AND c.channel=?`).bind(id,channel)
    ]);
    const result=results.at(-1).results[0];
    if(!result || result.outcome!==state || result.reason!==reason ||
        (state==='verified' && result.target!==status))return null;
    return {state,duplicate:!results[0].meta.changes,late:result.state==='running'};
}

// Persist confirmation separately from the command so expired samples cannot
// resurrect an old alert. Only an accepted, post-command merchant observation counts.
export function resolveStops(db,day,payload,now){
    const statements=[];
    for(const flow of payload.flows){
        if(!channels.includes(flow.id)||flow.metrics?.status!=='已暂停'||
            ['数据陈旧','来源未接入','阻塞'].includes(flow.state))continue;
        const checked=Date.parse(day+'T'+flow.last+'+08:00');
        if(!(checked<=now+1000 && now-checked<90000 && payload.capturedAt<=now && now-payload.capturedAt<90000))continue;
        statements.push(db.prepare(`INSERT INTO promotion_execution(request_id,resolved_ms)
            SELECT request_id,? FROM promotion_commands WHERE rowid=(
                SELECT rowid FROM promotion_commands WHERE channel=? AND business_date>=date(?,'-1 day')
                ORDER BY business_date DESC,requested_ms DESC LIMIT 1)
            AND target='已暂停' AND (state IN ('failed','unknown') OR (state='running' AND requested_ms<=?))
            AND COALESCE(completed_ms,requested_ms)<? AND COALESCE(completed_ms,requested_ms)<=?
            AND EXISTS(SELECT 1 FROM daily_operations_source WHERE id=1 AND captured_at=?
                AND json_extract(payload,'$.verificationId')=?)
            ON CONFLICT(request_id) DO UPDATE SET resolved_ms=excluded.resolved_ms WHERE resolved_ms IS NULL`)
            .bind(payload.capturedAt,flow.id,day,now-90000,payload.capturedAt,checked+999,payload.capturedAt,payload.verificationId));
    }
    return statements;
}
