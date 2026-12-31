import {standardSummary} from './standard-summary.mjs';
import {extra,channels,compileGroup,groupView,publicRows,multiEnabled} from './campaigns.mjs';
import { archiveEntries, archiveInsert, backfill, readArchive, withArchive } from './ad-history.mjs';
import { matchesCollector } from './collector.mjs';
import { resolveStops } from './promotion-execution.mjs';
import { monitorInterval,leaseMs as LEASE_MS } from './promotion-schedule.mjs';
import { timingSafeEqual } from 'node:crypto';
import { json } from './app/response.mjs';
import { validateDraft } from './daily-operations-draft.mjs';

import { controlsEnabled, controlStatus, requestControl, runControl } from './promotion-control.mjs';

const FRESH_MS = 300_000;
const STEPS = { fast: 7, standard: 6 };
const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/;
// Optional device records are reference data only. Never accept arbitrary device fields.
function bidCatalog(source) {
    const catalog={}
    for(const key of ['standard',...extra]){
        const entry=source?.[key]
        if(!entry)continue
        const {bids,premium,squares}=entry
        if(!count(premium)||premium>100000||!count(squares)||squares>100||
            !Array.isArray(bids)||!bids.length||bids.length>20||!bids.every(row=>
                Array.isArray(row)&&row.length===3&&typeof row[0]==='string'&&
                /^[一-鿿A-Za-z ]{1,32}$/u.test(row[0])&&row.slice(1).every(n=>count(n)&&n<=100000)))continue
        catalog[key]={bids,premium,squares}
    }
    return catalog
}
const count = n => Number.isSafeInteger(n) && n >= 0;
const text = value => typeof value === 'string' && value.length <= 512;
const dayKey = d => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d)
    && Number.isFinite(Date.parse(d)) && new Date(d).toISOString().startsWith(d);
function check(ok) { if (!ok) throw new Error('Invalid projection'); }

function flowSummary(f, id, day, capturedAt) {
    const step = i => count(i) && i < STEPS[id];
    check(f.id === id && step(f.step) && Array.isArray(f.passed) && f.passed.every(step)
        && new Set(f.passed).size === f.passed.length && [f.issue, f.action, f.source].every(text)
        && (f.last === '暂无' || TIME.test(f.last)) && f.evidence.every(text)
        && ['来源未接入','数据陈旧','阻塞','待执行','进行中','尝试但未验收','已验收'].includes(f.state));
    const metrics = {};
    const m = f.metrics || {};
    for (const key of ['spent','budget','clicks','views','address','calls','deals','favorites','dealOrders']) {
        if (m[key] != null) {
            check(count(m[key]));
            metrics[key] = m[key];
        }
    }
    if (m.status) {
        check(['推广中','已暂停','已结束'].includes(m.status));
        metrics.status = m.status;
    }
    if (f.last !== '暂无') {
        check(Date.parse(day + 'T' + f.last + '+08:00') <= capturedAt + 30000);
    }
    if (m.history?.length) {
        check(TIME.test(f.last));
        metrics.history = m.history.map(({time,on},i) => {
            check(TIME.test(time) && time <= f.last && typeof on === 'boolean'
                && (!i || time >= m.history[i-1].time));
            return {time,on};
        });
    }
    if (m.parts) {
        check(m.parts.length === 2);
        metrics.parts = m.parts.map(({spent, clicks}) => {
            check(count(spent) && count(clicks));
            return {spent, clicks};
        });
        for (const k of ['spent', 'clicks']) check(metrics.parts[0][k] + metrics.parts[1][k] === m[k]);
    }
    const prior = (f.prior || []).map(({day:previous, issue}) => {
        check(dayKey(previous) && previous < day && text(issue));
        return {day:previous, issue};
    });
    const {state, issue, action, source, last, passed, evidence} = f;
    check(state !== '已验收' || (!f.partial && last !== '暂无' && passed.length > 0));
    return {id, state, step:f.step, issue, action, source, last, passed, evidence, metrics, prior};
}

function traffic(h, today) {
    check(h.asOf === today);
    const series = a => Array.isArray(a) && a.length === 24 && a.every(count);
    const days = (list, valid) => {
        check(list.length <= 90 && new Set(list.map(x => x.day)).size === list.length);
        return list.map(({day, visit, buy}) => {
            check(dayKey(day) && day < today && valid(visit) && valid(buy));
            return {day, visit, buy};
        });
    };
    const profiles = h.profiles.map(({first,last,size,visit,buy}) => {
        check(dayKey(first) && dayKey(last) && last < today && [7,30].includes(size)
            && Date.parse(last)-Date.parse(first) === (size-1)*86400000 && series(visit) && series(buy));
        return {first,last,size,visit,buy};
    });
    const hourly = {asOf:today, daily:days(h.daily,count), samples:days(h.samples,series), profiles};
    // Single-plan observations must never turn into zeroes in a legacy client.
    const seen = new Set();
    for (const field of ['ads','partialAds']) {
        if (h[field] == null) continue;
        check(Array.isArray(h[field]) && seen.size + h[field].length <= 90);
        hourly[field] = h[field].map(row => {
            check(dayKey(row.day) && row.day < today && !seen.has(row.day));
            seen.add(row.day);
            const result = {day:row.day};
            if (field === 'partialAds') check((row.fast === null) !== (row.standard === null) ||
                (row.fast===null && row.standard===null && extra.some(id=>row[id])));
            for (const key of channels) {
                if(extra.includes(key)&&row[key]==null)continue;
                if (field === 'partialAds' && row[key] === null) {
                    result[key] = null;
                    continue;
                }
                const {clicks,spent} = row[key];
                check(series(clicks) && series(spent) && clicks.every((n,i) =>
                    n <= 99999999 && spent[i] <= 99999999 && (n || !spent[i])));
                result[key] = {clicks,spent};
                const orders = row[key].dealOrders;
                if (orders !== undefined) {
                    check(series(orders) && orders.every(n => n <= 99999999));
                    result[key].dealOrders = orders;
                }
            }
            return result;
        });
    }
    return hourly;
}


const COOLDOWN_MS = 45_000;
const INTERVAL_MS = 240_000;
const HEARTBEAT_MS = 30_000;
function verification(row) {
    if (!row) return null;
    const {state,requested_ms:requestedAt} = row;
    const pending = state === 'queued' || state === 'running';
    const age = Date.now()-requestedAt;
    const timedOut = pending && age >= LEASE_MS;
    // A single-threaded collector stops polling while it reads the merchant.
    const background = row.last_poll_ms != null && (Date.now()-row.last_poll_ms < 3*HEARTBEAT_MS
        || (state==='running' && !timedOut && row.last_poll_ms >= requestedAt));
    return {state:timedOut ? 'timeout' : state, trigger:row.trigger_kind, background,
        requestedAt,retryAt:requestedAt+COOLDOWN_MS,intervalSeconds:INTERVAL_MS/1000,
        nextAt:background ? requestedAt+INTERVAL_MS : null};
}

async function enqueue(db, today, afterControl=false) {
    const now = Date.now();
    const [,result] = await db.batch([
        db.prepare(`INSERT INTO promotion_verification VALUES(1,?,?,?,'manual',NULL,'queued')
            ON CONFLICT(id) DO UPDATE SET business_date=excluded.business_date,
                request_id=excluded.request_id,requested_ms=excluded.requested_ms,trigger_kind='manual',state='queued'
            WHERE business_date!=? OR requested_ms<=?
                OR (state IN ('failed','verified') AND requested_ms<=?)`)
            .bind(today,crypto.randomUUID(),now,today,now-LEASE_MS,afterControl?now:now-COOLDOWN_MS),
        db.prepare('SELECT state,requested_ms,trigger_kind,last_poll_ms FROM promotion_verification WHERE id=1')
    ]);
    return json(verification(result.results[0]));
}

async function collectorTask(db, today, action, id) {
    const now = Date.now();
    const cutoff = now-LEASE_MS;
    if (action === 'poll') {
        // Only a background collector drives the clock. Bundle scheduling and
        // claiming in one transaction so concurrent pollers never collect twice.
        const [,claim] = await db.batch([
            db.prepare(`INSERT INTO promotion_verification VALUES(1,?,?,?,'scheduled',?,'queued')
                ON CONFLICT(id) DO UPDATE SET business_date=excluded.business_date,
                    request_id=excluded.request_id,requested_ms=excluded.requested_ms,
                    trigger_kind='scheduled',last_poll_ms=excluded.last_poll_ms,state='queued'
                WHERE business_date!=? OR requested_ms<=?
                    OR (state IN ('verified','failed') AND EXISTS (
                        SELECT 1 FROM promotion_rechecks q JOIN daily_operations_drafts d USING(business_date,revision)
                        WHERE q.business_date=? AND q.prior_lease=promotion_verification.request_id))`)
                .bind(today,crypto.randomUUID(),now,now,today,now-INTERVAL_MS,today),
            db.prepare(`UPDATE promotion_verification SET state='running',last_poll_ms=?
                WHERE id=1 AND business_date=? AND state='queued' AND requested_ms>?
                RETURNING request_id,trigger_kind`).bind(now,today,cutoff),
            db.prepare(`UPDATE promotion_verification SET last_poll_ms=?
                WHERE id=1 AND (last_poll_ms IS NULL OR last_poll_ms<=?)`).bind(now,now-HEARTBEAT_MS)
        ]);
        const job = claim.results[0];
        return json({requestId:job?.request_id ?? null,trigger:job?.trigger_kind ?? null});
    }
    if (action === 'claim') {
        const row = await db.prepare(`UPDATE promotion_verification SET state='running'
            WHERE id=1 AND business_date=? AND state='queued' AND requested_ms>?
            RETURNING request_id`).bind(today,cutoff).first();
        return json({requestId:row?.request_id ?? null});
    }
    if (action === 'failed' && id) {
        const result = await db.prepare(`UPDATE promotion_verification SET state='failed',
                last_poll_ms=CASE WHEN last_poll_ms>=requested_ms THEN ? ELSE last_poll_ms END
            WHERE id=1 AND business_date=? AND state='running' AND request_id=? AND requested_ms>?`)
            .bind(now,today,id,cutoff).run();
        return result.meta.changes ? json({state:'failed'}) : json({error:'核验请求已失效'},409);
    }
    return json({error:'无效操作'},400);
}

// Only the dedicated collector can replace the projection. Console tokens cannot mark steps.
export async function syncOperations(request, env, today) {
    if (request.method !== 'POST') return json({error:'Method not allowed'},405);
    const task = new URL(request.url).searchParams.get('task');
    const control = task==='control-poll' || task==='control-result' || task==='control-check' || task==='control-pulse';
    const secret = control ? env.PROMOTION_CONTROL_TOKEN : env.DAILY_OPERATIONS_SYNC_TOKEN;
    const auth = request.headers.get('Authorization') || '';
    const bytes = new TextEncoder();
    const expected = bytes.encode('Bearer ' + secret);
    const supplied = bytes.encode(auth);
    const configured = secret && secret.length >= 32 && expected.length === supplied.length &&
        timingSafeEqual(expected, supplied) && (!control || controlsEnabled(env));
    if (!configured && (!env.reservedKeys || !matchesCollector(env,auth,control)))
        return json({error:'Forbidden'},403);
    if (control) {
        const receipt=await runControl(request,env,today,task);
        if (task==='control-result' && receipt.ok) {
            const {duplicate,late}=await receipt.clone().json();
            if(!duplicate && !late)await enqueue(env.DB,today,true);
        }
        return receipt;
    }
    const id = request.headers.get('X-Verification-Id');
    if (task === 'ad-history') {
        let entries;
        try {
            const raw = await request.text();
            check(!id && bytes.encode(raw).length <= 512000);
            const body = JSON.parse(raw);
            check(Object.keys(body).every(k => k === 'ads' || k === 'partialAds'));
            entries = archiveEntries(traffic({asOf:today,daily:[],samples:[],profiles:[],...body},today));
            check(entries.length > 0);
        } catch {
            return json({error:'请核对广告分时历史，单批最多 90 天'},400);
        }
        return json(await backfill(env.DB,entries));
    }
    if (task) return collectorTask(env.DB,today,task,id);
    let payload;
    try {
        const raw = await request.text();
        check(bytes.encode(raw).length <= 512000);
        const {day, capturedAt, flows, hourly, template, campaigns, catalog} = JSON.parse(raw);
        check(day === today && count(capturedAt) && capturedAt <= Date.now() + 30000
            && Date.now() - capturedAt <= FRESH_MS && flows.length === 2
            && new Date(capturedAt + 28800000).toISOString().startsWith(day));
        payload = {day, capturedAt, catalog:bidCatalog(catalog), flows:Object.keys(STEPS).map((id,i) => flowSummary(flows[i],id,day,capturedAt)),
            hourly:traffic(hourly,today), template:template == null ? null : validateDraft(template)};
        for(const key of extra){
            const m=campaigns?.[key];
            if(!m)continue;
            // Optional rows cannot invalidate either legacy reading. Never inherit missing data.
            try{
                const seen=Date.parse(m.observed);
                check(seen<=capturedAt+1000 && capturedAt-seen<90000 && count(m.spent) && m.status);
                const local=new Date(seen+28800000).toISOString();
                check(local.startsWith(day));
                const f=flowSummary({id:'standard',last:local.slice(11,19),step:0,passed:[],state:'进行中',
                    evidence:[],issue:'',action:'',source:'经营宝',metrics:m},'standard',day,capturedAt);
                payload.flows.push({...f,id:key});
            }catch{/* leave unverified */}
        }
    } catch {
        return json({error:'运营记录无效或不属于今天'},400);
    }
    // Never replace the last good snapshot with an incomplete or expired response.
    const cutoff = Date.now()-LEASE_MS;
    let observed;
    if (id) {
        const readings = payload.flows.slice(0,2);
        const start=await env.DB.prepare('SELECT requested_ms FROM promotion_verification WHERE request_id=?').bind(id).first('requested_ms');
        payload.flows=payload.flows.filter((f,i)=>i<2||(Number.isSafeInteger(start)&&Date.parse(today+'T'+f.last+'+08:00')+999>=start));
        if (readings.some(f=>!f.metrics.status || !count(f.metrics.spent) || !TIME.test(f.last)
            || ['来源未接入','数据陈旧'].includes(f.state))) return json({error:'未取得两个计划的新记录'},400);
        payload.verificationId = id;
        observed = Math.min(...readings.map(f=>Date.parse(today+'T'+f.last+'+08:00')));
    }
    const guard = `SELECT 1 FROM promotion_verification WHERE id=1 AND business_date=?
        AND state='running' AND request_id=? AND requested_ms>? AND requested_ms<=?`;
    const args = id ? [today,id,cutoff,Math.min(payload.capturedAt,observed+999)] : [];
    // Merge by day in memory. A correlated json_each inside the upsert scanned
    // incoming dates once for every retained day, on every verification.
    const prior=await env.DB.prepare(`SELECT captured_at,
        json_extract(payload,'$.hourly.samples') AS samples,
        json_extract(payload,'$.hourly.daily') AS daily
        FROM daily_operations_source WHERE id=1`).first();
    if (prior) {
        const oldest=new Date(Date.parse(today)-90*86400000).toISOString().slice(0,10);
        for (const key of ['samples','daily']) {
            const incoming=payload.hourly[key];
            const days=new Set(incoming.map(row=>row.day));
            const retained=JSON.parse(prior[key] || '[]').filter(row=>row.day>=oldest && !days.has(row.day));
            payload.hourly[key]=incoming.concat(retained).slice(0,90);
        }
    }
    // Never replace an intervening import with a merge based on an older snapshot.
    // The lease, write and acknowledgements still share one SQLite transaction.
    const upsert = env.DB.prepare(`
        INSERT INTO daily_operations_source(id,captured_at,payload) SELECT 1,?,?
        WHERE ${id ? 'EXISTS ('+guard+')' : '1'}
          AND (SELECT captured_at FROM daily_operations_source WHERE id=1) IS ?
        ON CONFLICT(id) DO UPDATE SET captured_at=excluded.captured_at,
            payload=json_set(excluded.payload,
                '$.previous',CASE WHEN json_extract(excluded.payload,'$.day')=json_extract(daily_operations_source.payload,'$.day')
                    AND json_extract(daily_operations_source.payload,'$.verificationId') IS NOT NULL THEN
                    json_object('at',daily_operations_source.captured_at,
                        'fast',json_extract(daily_operations_source.payload,'$.flows[0].metrics.spent'),
                        'standard',json_extract(daily_operations_source.payload,'$.flows[1].metrics.spent')) END)
        WHERE excluded.captured_at > daily_operations_source.captured_at
    `).bind(payload.capturedAt, JSON.stringify(payload), ...args, prior?.captured_at??null);
    const entries = archiveEntries(payload.hourly);
    const writes = [upsert];
    if (entries.length) writes.push(archiveInsert(env.DB,entries,true));
    if (id) writes.push(
        env.DB.prepare(`UPDATE promotion_verification SET state='verified',
            last_poll_ms=CASE WHEN last_poll_ms>=requested_ms THEN ? ELSE last_poll_ms END
            WHERE id=1
            AND EXISTS (${guard}) AND EXISTS (SELECT 1 FROM daily_operations_source
                WHERE id=1 AND json_extract(payload,'$.verificationId')=?)`).bind(Date.now(),...args,id),
        ...resolveStops(env.DB,today,payload,Date.now())
    );
    const [saved] = await env.DB.batch(writes);
    return saved.meta.changes ? json({day:today}) : json({error:'已收到相同或更新的记录'},409);
}

async function saveDraft(request, env, today) {
    const db=env.DB;
    let automatic;
    let day, version, rows, stageVersion;
    const multi=new URL(request.url).searchParams.get('multi')==='1';
    try {
        const raw = await request.text();
        check(raw.length <= 200000);
        const body = JSON.parse(raw);
        ({day, version} = body);
        automatic=body.automatic;
        check((automatic===undefined || typeof automatic==='boolean') &&
            Object.keys(body).length === (multi?6:automatic===undefined?3:4) && dayKey(day) && day >= today && text(version) && version);
        if(multi){
            stageVersion=body.stageVersion;
            check(text(stageVersion)&&stageVersion&&typeof automatic==='boolean');
            rows=compileGroup(day,body.rows,body.group);
        }else rows = validateDraft(body.rows);
    } catch {
        return json({error:'请检查投放日期、预算、出价和时段，时段不能重叠'},400);
    }
    const revision = crypto.randomUUID();
    if(multi&&!automatic){
        const saved=await db.prepare(`INSERT INTO promotion_group_drafts(business_date,revision,plan)
            SELECT ?,?,? WHERE COALESCE((SELECT revision FROM promotion_group_drafts WHERE business_date=?),'new')=?
            AND COALESCE((SELECT revision FROM daily_operations_drafts WHERE business_date=?),'new')=?
            ON CONFLICT(business_date) DO UPDATE SET revision=excluded.revision,plan=excluded.plan`)
            .bind(day,revision,JSON.stringify(rows),day,stageVersion,day,version).run();
        return saved.meta.changes?json({day,stageVersion:revision}):json({error:'配置已变化，请重新打开'},409);
    }
    if(multi&&!multiEnabled(env))return json({error:'多计划尚未授权托管，请保存草稿'},409);
    if(!multi&&version!=='new'&&await db.prepare(`SELECT 1 FROM daily_operations_drafts
            WHERE business_date=? AND revision=? AND json_type(plan,'$.group')='object'`).bind(day,version).first())
        return json({error:'当前已使用多计划，请在多计划配置中调整'},409);
    if (automatic) {
        if (!controlsEnabled(env) || env.PROMOTION_SCHEDULE_ENABLED!=='1')
            return json({error:'自动启停尚未开通'},409);
        const slots=channels.flatMap(k=>rows[k]?.windows??[]);
        if ((!slots.length && !rows.group?.windows.length) || slots.some(w=>!(w.fen>0)))
            return json({error:'自动启停需设置时段，并为每段填写大于零的预算'},400);
    }
    const plan = JSON.stringify(automatic===undefined?rows:{...rows,automatic});
    // Don't hand control to an operator while a merchant click is in flight.
    const handover=!automatic && version!=='new' && day===today && controlsEnabled(env);
    const stageGate=multi?` AND COALESCE((SELECT revision FROM promotion_group_drafts WHERE business_date=?),'new')=?
        AND NOT EXISTS(SELECT 1 FROM promotion_commands WHERE business_date=? AND state IN ('running','queued') AND requested_ms>?)`:'';
    const stageArgs=multi?[day,stageVersion,day,Date.now()-90000]:[];
    const statement = version === 'new'
        ? db.prepare(`INSERT INTO daily_operations_drafts(business_date,revision,plan)
            SELECT ?,?,? WHERE 1${stageGate} ON CONFLICT(business_date) DO NOTHING`).bind(day,revision,plan,...stageArgs)
        : db.prepare(`UPDATE daily_operations_drafts SET revision=?,plan=?,updated_at=CURRENT_TIMESTAMP
            WHERE business_date=? AND revision=?${stageGate}${handover?` AND NOT EXISTS (
                SELECT 1 FROM promotion_commands WHERE business_date=? AND actor='scheduler'
                AND state='running' AND requested_ms>?)`:''}`)
            .bind(revision,plan,day,version,...stageArgs,...(handover?[day,Date.now()-90000]:[]));
    const writes=[statement];
    if(multi)writes.push(db.prepare(`DELETE FROM promotion_group_drafts WHERE business_date=? AND revision=?
        AND EXISTS(SELECT 1 FROM daily_operations_drafts WHERE business_date=? AND revision=?)`).bind(day,stageVersion,day,revision));
    if(automatic && day===today){
        const now=Date.now();
        const prior=version==='new'?null:JSON.parse(await db.prepare(
            'SELECT plan FROM daily_operations_drafts WHERE business_date=? AND revision=?'
        ).bind(day,version).first('plan') || 'null');
        // Only an accepted draft can create work. Preserve a running collector's lease,
        // then ask for a second read even if the normal cooldown has not elapsed.
        for(const channel of channels){
            // No automatic takeover of a channel that was never configured.
            if(!rows[channel]?.windows.length && !(prior?.automatic && prior[channel]?.windows.length))continue;
            writes.push(db.prepare(`INSERT OR REPLACE INTO promotion_rechecks
                SELECT business_date,?,revision,?,(SELECT request_id FROM promotion_verification WHERE id=1)
                FROM daily_operations_drafts WHERE business_date=? AND revision=?`)
                .bind(channel,now,day,revision));
        }
        writes.push(db.prepare(`INSERT INTO promotion_verification
            SELECT 1,?,?,?,'scheduled',NULL,'queued' WHERE EXISTS (
                SELECT 1 FROM daily_operations_drafts WHERE business_date=? AND revision=?)
            ON CONFLICT(id) DO UPDATE SET business_date=excluded.business_date,
                request_id=excluded.request_id,requested_ms=excluded.requested_ms,
                trigger_kind='scheduled',state='queued'
            WHERE business_date<>excluded.business_date OR state<>'running' OR requested_ms<=?`)
            .bind(day,crypto.randomUUID(),now,day,revision,now-LEASE_MS));
    }
    const [result]=await db.batch(writes);
    if(!result.meta.changes && handover)
        return json({error:'启停正在执行或配置已变化，请刷新后再切换为人工模式'},409);
    return result.meta.changes ? json({day,version:revision}) : json({error:'已有新版本，请重新打开投放配置'},409);
}

export async function dailyOperations(request, env, url, today, actor) {
    const db = env.DB;
    if (request.method === 'POST' && url.searchParams.has('control')) return requestControl(request,env,today,actor);
    if (request.method === 'POST' && url.searchParams.has('verify')) return enqueue(db,today);
    if (request.method === 'POST') return saveDraft(request, env, today);
    if (request.method !== 'GET') return json({error:'Method not allowed'},405);
    if (url.searchParams.get('adHistory') === 'all') {
        const records = await readArchive(db,'',today).all();
        return json(withArchive({asOf:today},records.results));
    }
    const day = url.searchParams.get('day') ?? today;
    if (!dayKey(day) || day < today) return json({error:'请选择今天或未来日期'},400);
    const oldest = new Date(Date.parse(today)-90*86400000).toISOString().slice(0,10);
    const [source, draft, task, trafficSnapshot, archive, staged] = await db.batch([
        db.prepare('SELECT payload FROM daily_operations_source WHERE id=1'),
        db.prepare('SELECT revision,plan FROM daily_operations_drafts WHERE business_date=?').bind(day),
        db.prepare('SELECT state,requested_ms,trigger_kind,last_poll_ms FROM promotion_verification WHERE business_date=?').bind(today),
        db.prepare('SELECT payload FROM promotion_redemptions WHERE id=1'),
        readArchive(db,oldest,today),
        db.prepare('SELECT revision,plan FROM promotion_group_drafts WHERE business_date=?').bind(day)
    ]);
    const latest = JSON.parse(source.results[0]?.payload || 'null');
    const current = latest?.day === today ? latest : null;
    const saved = draft.results[0];
    const template = day === today && current?.template;
    const rows = saved ? JSON.parse(saved.plan) : template || {
        fast:{fen:null,windows:[]}, standard:{fen:null,windows:[],bids:{meituan:null,dianping:null}}
    };
    const automatic=rows.automatic;
    delete rows.automatic;
    const canSchedule=controlsEnabled(env) && env.PROMOTION_SCHEDULE_ENABLED==='1';
    const pending=staged.results[0];
    const plan = {day, rows:publicRows(rows), automatic, canSchedule, version:saved?.revision || 'new', mode:saved?'manual':template?'auto':'preview',
        source:saved?'工作台 已保存':template?'来自 Get2Work 今日配置':'待设置',
        hourly:current?.hourly || {asOf:today,daily:[],samples:[],profiles:[]}};
    const metrics=Object.fromEntries((current?.flows||[]).filter(f=>f.id!=='fast').map(f=>[f.id,{...f.metrics,last:f.last}]));
    plan.multi={catalog:bidCatalog(current?.catalog),allowed:canSchedule&&multiEnabled(env),stageVersion:pending?.revision??'new',
        staged:pending?groupView(JSON.parse(pending.plan)):null,live:groupView(rows),metrics};
    plan.hourly = withArchive(plan.hourly,archive.results);
    plan.hourly.redemptions = JSON.parse(trafficSnapshot.results[0]?.payload || '[]');
    if (url.searchParams.has('day')) return json(plan);
    const flows = current?.flows || [];
    for (const f of flows) {
        const checked = Date.parse(today + 'T' + f.last + '+08:00');
        if (!['来源未接入','数据陈旧'].includes(f.state) && (Date.now() - current.capturedAt > FRESH_MS ||
            (Number.isFinite(checked) && Date.now() - checked > FRESH_MS))) {
            f.state = '数据陈旧';
            f.issue = '上次核验已超过 5 分钟 · ' + f.issue;
            f.action = '等待经营宝和 工作台 的最新核验记录';
        }
    }
    const capturedAt=current?.capturedAt ?? null;
    const control=await controlStatus(env,today,flows,capturedAt);
    const check=verification(task.results[0]);
    // Only surface an estimate. Never use projected cost as a posted spend or a new limit.
    const previous=current?.previous;
    const elapsed=capturedAt-previous?.at;
    if(automatic && control.runs && check?.state==='verified' && current?.verificationId &&
       elapsed>=5000 && elapsed<=90000 && Date.now()-capturedAt<90000){
        for(const [id,run] of Object.entries(control.runs)){
            const m=flows.find(f=>f.id===id)?.metrics;
            if(m?.status!=='推广中' || !count(previous[id]) || !count(m.spent) ||
               previous.at<run.startMs || m.spent<=previous[id])continue;
            run.sampleSeconds=Math.round(elapsed/1000);
            run.projectedFen=m.spent-previous[id];
        }
    }
    if(check?.background && control.scheduler && control.online && saved){
        const interval=monitorInterval(today,Date.now(),{...rows,automatic},flows,control.runs,control.holds);
        if(interval){
            const failed=check.state==='failed';
            check.intervalSeconds=failed?45:interval/1000;
            check.nextAt=check.state==='verified'?Math.max(capturedAt,check.requestedAt)+interval:
                failed?check.requestedAt+45000:null;
        }
    }
    if(plan.multi.live)plan.multi.summary=standardSummary(plan,control);
    return json({day:today,flows:flows.slice(0,2),plan,control,verification:check,capturedAt});
}
