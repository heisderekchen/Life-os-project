import { createHash, randomBytes, randomInt } from 'node:crypto'
import { resolvePrincipal, isLegacyOwner, isPlatformAdmin, LEGACY_WORKSPACE_ID, listGrantedWorkspaces } from './platform-auth.mjs'
import { handlePersonalWorkbench } from './personal-workbench.mjs'

const modules = new Set(['dashboard','reminders','myos','tasks','projects','notes','habits','fitness',
  'journal','finance','goals','learning','calendar','time','settings','accounts'])
const reads = {
  tasks:'tasks?archived=false', projects:'compat/projects?archived=false',
  notes:'notes?archived=false',
  habits:'habits', goals:'goals', learning:'courses', time:'time-entries', journal:'journal',
  fitness:'fitness/plans', finance:'finance/accounts', dashboard:'notifications', 'happyspa-bench':'happyspa-bench/snapshot'
}
const digest = x => createHash('sha256').update(x).digest('hex')
const tickets = new Map(), devices = new Map(), limits = new Map()
function allow(key, max) {
  if (!limits.has(key) && limits.size >= 1024) return false
  const row = limits.get(key) || { expires:Date.now()+60000, count:0 }
  limits.set(key,row)
  return ++row.count <= max
}
async function authorized(env,p) {
  return isLegacyOwner(p) && (await listGrantedWorkspaces(env,p.accountId)).some(x=>x.workspaceId===LEGACY_WORKSPACE_ID)
}
function mutation(action,d) {
  const title = typeof d.title==='string' ? d.title.trim().slice(0,180) : ''
  if (action==='create' && title) {
    if (d.module==='tasks') return ['tasks','POST',{title}]
    if (d.module==='projects') return ['compat/projects','POST',{name:title}]
    if (d.module==='notes') {
      // The web editor consumes HTML. Preserve literal input and line breaks.
      const lines=String(d.content||'').slice(0,3000).replaceAll('&','&amp;')
        .replaceAll('<','&lt;').replaceAll('>','&gt;').split(/\r?\n/)
      return ['notes','POST',{title,content:lines.map(line=>'<p>'+line+'</p>').join('')}]
    }
    if (['calendar','reminders'].includes(d.module) && typeof d.startDate==='string' && Number.isFinite(Date.parse(d.startDate))) {
      return ['events','POST',{title,startDate:new Date(d.startDate).toISOString(),allDay:false,
        completed:false,eventType:d.module==='reminders'?'reminder':'event'}]
    }
  }
  if (action==='complete' && typeof d.id==='string' && /^[a-zA-Z0-9-]{1,80}$/.test(d.id) && typeof d.done==='boolean') {
    if (d.module==='tasks') return ['tasks/'+d.id,'PATCH',{status:d.done?'done':'todo'}]
    if (d.module==='reminders') return ['events/'+d.id,'PATCH',{completed:d.done}]
  }
  return null
}
const page = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>连接爱轻松工作台</title><style>body{background:#f5f6f1;color:#133b33;font:16px/1.7 system-ui;padding:28px 20px;max-width:440px;margin:auto}h1{font-size:26px}button{background:#144f40;color:white;padding:14px 18px;border:0;border-radius:14px;font:inherit;width:100%}output{display:block;font:600 22px monospace;text-align:center;padding:20px 0;letter-spacing:1px}p{color:#445950}</style>
<h1>连接原生快捷功能</h1><p>本机将能查看工作台列表、阅读笔记正文、新建项目、任务、笔记和日程，更新任务与提醒状态。连接最多保留两小时，原账号退出或权限失效后不可继续使用。</p>
<p>只在自己打开的「爱轻松工作台」小程序输入连接码。不要分享或转发。无需快捷功能时可直接返回。</p>
<button id="issue">生成一次性连接码</button><output id="result" aria-live="polite"></output><p id="tip"></p>
<script>const b=document.getElementById('issue'),r=document.getElementById('result'),t=document.getElementById('tip');
b.onclick=async()=>{b.disabled=true;r.textContent='';try{const res=await fetch(location.pathname,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});if(!res.ok)throw Error();const data=await res.json();r.textContent=data.code.match(/.{4}/g).join(' ');t.textContent='请在 90 秒内点左上角返回，输入这 12 位数字。';setTimeout(()=>{r.textContent='';t.textContent='连接码已过期。';b.disabled=false},90000)}catch{t.textContent='暂时无法生成，请核对工作台权限或稍后重试。';b.disabled=false}};
addEventListener('pagehide',()=>{r.textContent='';b.disabled=false})</script></html>`

// No cookie or password ever travels to the mini client. Access is shorter-lived
// than the browser session and rechecks that session and grants on every call.
export async function routeMini(req,res,url,{env,base,secure,sameOrigin,cookie,principal,readRequest,origin,json}) {
  const suffix=url.pathname.slice(base.length)
  const reject=(status=404)=>json(res,status,{error:'不可用或未授权'})
  const redirect=location=>{res.writeHead(302,{location,'cache-control':'no-store'});res.end()}
  if (!secure) return reject()
  if (suffix==='/mini-api/capabilities' && req.method==='GET') return json(res,200,{version:1})
  const id=suffix.match(/^\/open\/([a-z-]+)$/)?.[1]
  if (suffix.startsWith('/open/') || suffix==='/mini-connect') {
    if (suffix!=='/mini-connect' && (!modules.has(id) || req.method!=='GET')) return reject()
    if (!principal && req.method==='GET') return redirect(base+'/?returnTo='+encodeURIComponent(url.pathname))
    if (!await authorized(env,principal)) return reject()
    if (id==='accounts' && !isPlatformAdmin(principal)) return reject()
    if (id) return redirect(base+'/?mini='+id)
  }
  for (const map of [tickets,devices,limits]) {
    for (const [key,row] of map) if (row.expires<=Date.now()) map.delete(key)
  }
  if (suffix==='/mini-connect') {
    if (req.method==='GET') {
      res.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-store',
        'x-robots-tag':'noindex, nofollow','referrer-policy':'no-referrer',
        'content-security-policy':"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'"})
      res.end(page)
      return
    }
    if (req.method!=='POST' || !sameOrigin || !/^application\/json\b/.test(req.headers['content-type']||'')) return reject()
    const session=cookie(req)
    if (!allow('issue:'+digest(session),5)) return reject(429)
    for (const [key,item] of tickets) if (item.session===session) tickets.delete(key)
    const code=String(randomInt(1e12)).padStart(12,'0')
    tickets.set(digest(code),{session,expires:Date.now()+90000})
    return json(res,200,{code})
  }
  if (req.method!=='POST' || req.headers.origin || !/^application\/json\b/.test(req.headers['content-type']||'')) return reject()
  if (Number(req.headers['content-length'])>16384) return reject(413)
  const action=suffix.slice('/mini-api/'.length)
  const raw=await readRequest(req)
  if (raw.length>16384) return reject(413)
  let data
  try {data=JSON.parse(raw.toString())} catch {return reject(400)}
  if (!data || typeof data!=='object' || Array.isArray(data)) return reject(400)
  if (action==='pair') {
    const source=String(req.headers['x-forwarded-for']||req.socket.remoteAddress).split(',').pop().trim()
    if (!allow('pair-all',100) || !allow('pair:'+digest(source),6)) return reject(429)
    if (typeof data.code!=='string' || !/^\d{12}$/.test(data.code)) return reject(401)
    const key=digest(data.code)
    const ticket=tickets.get(key)
    tickets.delete(key)
    if (!ticket || !await authorized(env,await resolvePrincipal(env,ticket.session))) return reject(401)
    const token=randomBytes(32).toString('hex')
    for (const [id,entry] of devices) if (entry.session===ticket.session) devices.delete(id)
    if (devices.size>=64) return reject(429)
    devices.set(digest(token),{session:ticket.session,expires:Date.now()+7200000})
    return json(res,200,{token})
  }
  const bearer=/^Bearer ([a-f0-9]{64})$/.exec(req.headers.authorization||'')?.[1]
  const key=digest(bearer||'')
  const device=devices.get(key)
  if (!device) return reject(401)
  if (action==='disconnect') {devices.delete(key);return json(res,200,{ok:true})}
  const owner=await resolvePrincipal(env,device.session)
  if (!await authorized(env,owner)) {devices.delete(key);return reject(401)}
  if (action==='readNote' && typeof data.id==='string' && /^[a-zA-Z0-9-]{1,80}$/.test(data.id)) {
    const row=await env.DB.prepare('SELECT content FROM lifeos_notes WHERE id=? AND archived=0').bind(data.id).first()
    if (!row) return reject()
    const content=String(row.content||'').replace(/<br\s*\/?>|<\/(?:p|li|div|h[1-6])>/gi,'\n')
      .replace(/<[^>]*>/g,'').replaceAll('&lt;','<').replaceAll('&gt;','>').replaceAll('&quot;','"')
      .replaceAll('&#39;',"'").replaceAll('&nbsp;',' ').replaceAll('&amp;','&').trim()
    return json(res,200,{text:content.slice(0,10000),truncated:content.length>10000})
  }
  if (action==='complete' && data.module==='reminders' && typeof data.id==='string') {
    const row=await env.DB.prepare("SELECT event_type FROM lifeos_calendar_events WHERE id=?").bind(data.id).first()
    if (row?.event_type!=='reminder') return reject(400)
  }
  if (action==='list' && ['reminders','calendar'].includes(data.module)) {
    const type=data.module==='reminders'?'reminder':'event'
    const now=new Date().toISOString()
    const rows=await env.DB.prepare(`SELECT id,title,start_date AS startDate,completed FROM lifeos_calendar_events
      WHERE COALESCE(event_type,'event')=?
      ORDER BY completed ASC, CASE WHEN start_date>=? THEN start_date END ASC NULLS LAST,start_date DESC LIMIT 101`)
      .bind(type,now).all()
    return json(res,200,{items:rows.results.slice(0,100),truncated:rows.results.length>100})
  }
  // Only the existing owner's active tasks. All writes still use the audited task handler.
  let taskOp
  if (action==='readTask' || action==='setTaskStatus' || (action==='complete' && data.module==='tasks')) {
    if (data.module!=='tasks' || typeof data.id!=='string' || !/^[a-zA-Z0-9-]{1,80}$/.test(data.id)) return reject(400)
    const current=await env.DB.prepare('SELECT status FROM personal_workbench_lifeos_tasks WHERE id=? AND archived=0').bind(data.id).first()
    if (!current) return reject()
    if (action==='readTask') taskOp=['tasks/'+data.id,'GET']
    else {
      const allowed=['todo','in-progress','done']
      if (!allowed.includes(current.status)) return reject(409)
      if (action==='complete' && data.previous!==undefined && data.previous!==current.status) return reject(409)
      if (action==='setTaskStatus') {
        if (!allowed.includes(data.status) || !allowed.includes(data.previous)) return reject(400)
        if (data.previous!==current.status) return reject(409)
        taskOp=['tasks/'+data.id,'PATCH',{status:data.status}]
      }
    }
  }
  const op=taskOp || (action==='list' && typeof data.module==='string' && Object.hasOwn(reads,data.module)
    ? [reads[data.module],'GET'] : mutation(action,data))
  if (!op) return reject(400)
  const [target,method,body]=op
  const internal=new URL('/api/personal-workbench/lifeos/'+target,origin)
  const request=new Request(internal,{method,headers:{'content-type':'application/json'},body:JSON.stringify(body)})
  const result=await handlePersonalWorkbench(request,env,internal,{role:'personal-workbench',scope:'personal-workbench',username:owner.username})
  if (!result?.ok) return reject(result?.status||404)
  if (method!=='GET') return json(res,200,{ok:true})
  const payload=await result.json()
  if (action==='readTask') {
    if (payload.archived || payload.id!==data.id) return reject()
    const description=String(payload.description||'')
    return json(res,200,{
      id:payload.id,title:payload.title,status:payload.status,priority:payload.priority,
      description:description.slice(0,10000),truncated:description.length>10000,
      project:payload.project?.name||'',dueDate:payload.dueDate,completedAt:payload.completedAt
    })
  }
  if (data.module==='happyspa-bench') {
    const plan=payload?.plan||{}
    const localDay=value=>new Date(Date.parse(value)+8*3600000).toISOString().slice(0,10)
    const today=localDay(new Date().toISOString())
    const official=payload?.live?.official||{}
    const source=official.sourceAsOf || official.observedAt
    const fresh=official.state==='fresh' && Number.isFinite(Date.parse(source)) && localDay(source)===today
    const spend=fresh && Number.isInteger(official.todaySpendFen)?official.todaySpendFen:null
    const budget=plan.date===today && Number.isInteger(plan.accountDailyBudgetFen)?plan.accountDailyBudgetFen:null
    const money=fen=>fen==null?'待确认':'¥'+(fen/100).toFixed(2)
    return json(res,200,{items:[
      {id:'budget',title:'计划额度 · '+money(budget),detail:budget===null?'请核对今日额度':'计划日期 '+plan.date},
      {id:'spend',title:'今日花费 · '+money(spend),date:source,detail:spend!==null?'来自官方快照':official.state==='stale'?'上次采集已过期':'暂无有效的当日快照'},
      {id:'left',title:'计划剩余 · '+money(budget!==null&&spend!==null?budget-spend:null),detail:'仅在当日计划和花费均已确认时计算'}
    ],truncated:false})
  }
  const rows=Array.isArray(payload)?payload:payload.entries
  if (!Array.isArray(rows)) return reject(503)
  const items=rows.slice(0,100).map(row=>({
    id:row.id,title:String(row.title||row.name||(['time','dashboard'].includes(data.module)?row.description:'')||'').slice(0,180),
    status:row.status,date:data.module==='tasks'?row.dueDate:row.dueDate||row.startTime||row.date||row.updatedAt||row.createdAt,
    detail:data.module==='dashboard'?String(row.description||'').slice(0,180):undefined
  }))
  return json(res,200,{items,truncated:Math.max(rows.length,payload.total||0)>items.length})
}
