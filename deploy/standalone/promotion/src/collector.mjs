import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { json } from './app/response.mjs'

function digest(token) {
  return createHash('sha256').update(token, 'ascii').digest()
}

function current(db) {
  return db.prepare('SELECT fingerprint,revision FROM promotion_collector_binding WHERE id=1').first()
}

// Only the sync endpoint can use a registered machine key. No raw secret is persisted.
export function matchesCollector(env, authorization) {
  const token = /^Bearer ([a-f0-9]{64})$/.exec(authorization)?.[1]
  if (!token || env.fixedCollector || env.reservedKeys?.includes(token)) return false
  const fingerprint = current(env.DB)?.fingerprint
  return !!fingerprint && timingSafeEqual(digest(token),Buffer.from(fingerprint,'hex'))
}

export async function collectorBinding(request, env) {
  const status = () => {
    if (env.fixedCollector) return json({mode:'managed'})
    const row = current(env.DB)
    return json(row ? {mode:'bound', suffix:row.fingerprint.slice(-10), revision:row.revision} : {mode:'empty'})
  }
  if (request.method === 'GET') return status()
  if (request.method !== 'POST') return json({error:'Method not allowed'},405)
  if (env.fixedCollector) return json({error:'采集凭据由服务器管理'},409)
  let body
  try { body = await request.json() } catch { return json({error:'请求格式错误'},400) }
  let result
  if (body?.action === 'bind' && typeof body.fingerprint === 'string' &&
      /^sha256:[a-f0-9]{64}$/.test(body.fingerprint)) {
    const value = body.fingerprint.slice(7)
    if (env.reservedKeys.some(key => key === value || digest(key).toString('hex') === value))
      return json({error:'请使用独立采集凭据'},400)
    result = env.DB.prepare('INSERT INTO promotion_collector_binding (id,fingerprint,revision) VALUES (1,?,?) ON CONFLICT(id) DO NOTHING')
      .bind(value,randomUUID()).run()
  } else if (body?.action === 'revoke' && typeof body.revision === 'string') {
    result = env.DB.prepare('DELETE FROM promotion_collector_binding WHERE id=1 AND revision=?').bind(body.revision).run()
  } else return json({error:'请核对采集机指纹和操作'},400)
  if (result.meta.changes!==1) return json({error:'绑定状态已变化，请关闭后重新打开'},409)
  return status()
}
