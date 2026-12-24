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
    return json(row ? {mode:'bound', suffix:row.fingerprint.slice(-10), revision:row.revision} : {mode:'empty'})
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
  if (body?.action === 'bind' && typeof body.fingerprint === 'string' &&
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
