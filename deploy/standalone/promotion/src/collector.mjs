import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { json } from './app/response.mjs'

function digest(token) {
  return createHash('sha256').update(token, 'ascii').digest()
}

function current(db, control) {
  return db.prepare(control
    ? 'SELECT fingerprint,revision FROM promotion_controller_binding WHERE id=1'
    : 'SELECT fingerprint,revision FROM promotion_collector_binding WHERE id=1').first()
}

export function controllerBound(env) {
  return !env.fixedController && !!current(env.DB,true)
}

export function multiGranted(env) {
  return !env.fixedController && !!env.DB.prepare(`SELECT 1 FROM promotion_multi_grant
    JOIN promotion_controller_binding USING(id,revision) WHERE id=1`).first()
}

// Only the sync endpoint can use a registered machine key. No raw secret is persisted.
export function matchesCollector(env, authorization, control=false) {
  const token = /^Bearer ([a-f0-9]{64})$/.exec(authorization)?.[1]
  if (!token || (control ? env.fixedController : env.fixedCollector) || env.reservedKeys?.includes(token)) return false
  const fingerprint = current(env.DB,control)?.fingerprint
  return !!fingerprint && timingSafeEqual(digest(token),Buffer.from(fingerprint,'hex'))
}

export async function collectorBinding(request, env, control=false, today) {
  const fixed = control ? env.fixedController : env.fixedCollector
  const status = () => {
    if (fixed) return json({mode:'managed'})
    const row = current(env.DB,control)
    if (!row) return json({mode:'empty'})
    const result={mode:'bound', suffix:row.fingerprint.slice(-10), revision:row.revision}
    if(control) result.multiEnabled=env.PROMOTION_MULTI_ENABLED==='1'
    return json(result)
  }
  if (request.method === 'GET') return status()
  if (request.method !== 'POST') return json({error:'Method not allowed'},405)
  if (fixed) return json({error:'凭据由服务器管理'},409)
  let body
  try { body = await request.json() } catch { return json({error:'请求格式错误'},400) }
  const db=env.DB
  const table=control ? 'promotion_controller_binding' : 'promotion_collector_binding'
  const other=control ? 'promotion_collector_binding' : 'promotion_controller_binding'
  let statement
  if (control && ['enableMulti','disableMulti'].includes(body?.action)) {
    if(typeof body.revision!=='string'||Object.keys(body).length!==2)
      return json({error:'请核对控制器绑定版本'},400)
    if(env.fixedMulti)return json({error:'多计划权限由服务器配置管理'},409)
    // A grant never creates a schedule, adopts a previous one or issues a recheck.
    // Check the binding, existing live plans and pending commands in the same write.
    const idle=`NOT EXISTS (SELECT 1 FROM daily_operations_drafts WHERE business_date>=?
        AND json_extract(plan,'$.automatic')=1 AND json_type(plan,'$.group')='object')
      AND NOT EXISTS (SELECT 1 FROM promotion_commands
        WHERE state IN ('queued','running') AND requested_ms>=?)`
    const now=Date.now()
    const sql=body.action==='enableMulti'
      ? `INSERT INTO promotion_multi_grant(id,revision,approved_ms)
          SELECT id,revision,? FROM promotion_controller_binding WHERE id=1 AND revision=? AND ${idle}
          ON CONFLICT(id) DO NOTHING`
      : `DELETE FROM promotion_multi_grant WHERE id=1 AND revision=? AND ${idle}`
    statement=db.prepare(sql).bind(...(body.action==='enableMulti'?[now]:[]),body.revision,today,now-90000)
  } else if (body?.action === 'bind' && typeof body.fingerprint === 'string' &&
      /^sha256:[a-f0-9]{64}$/.test(body.fingerprint)) {
    const value = body.fingerprint.slice(7)
    if (env.reservedKeys.some(key => key === value || digest(key).toString('hex') === value))
      return json({error:'请使用独立设备凭据'},400)
    // Never reactivate saved schedules or pending work when pairing a new controller.
    const guard=control ? `
      AND NOT EXISTS (SELECT 1 FROM daily_operations_drafts WHERE business_date>=? AND json_extract(plan,'$.automatic')=1)
      AND NOT EXISTS (SELECT 1 FROM promotion_commands WHERE state IN ('queued','running') AND requested_ms>=?)` : ''
    if(control && body.enableSchedule!==true) return json({error:'需确认接入启停及调度服务'},400)
    statement=db.prepare(`INSERT INTO ${table} (id,fingerprint,revision)
      SELECT 1,?,? WHERE NOT EXISTS (SELECT 1 FROM ${other} WHERE fingerprint=?)${guard}
      ON CONFLICT(id) DO NOTHING`).bind(value, randomUUID(), value, ...(control?[today,Date.now()-90000]:[]))
  } else if (body?.action === 'revoke' && typeof body.revision === 'string') {
    statement=db.prepare(`DELETE FROM ${table} WHERE id=1 AND revision=?`).bind(body.revision)
  } else return json({error:'请核对设备指纹和操作'},400)
  const result=statement.run()
  if (result.meta.changes!==1) return json({error:'请核对绑定版本、独立凭据和未结束的托管任务'},409)
  return status()
}
