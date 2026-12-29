import { routeMini } from './src/mini-workbench.mjs'
import { createTennisFeed } from './tennislab.mjs'
import { delivery } from './promotion/fcm-delivery.mjs'
import { widgetDevice } from './promotion/widget-device.mjs'
import { managedIdentity } from './promotion/fcm-identity.mjs'
import { fcmSender } from './promotion/fcm.mjs'
import { promotionModule } from './promotion/gateway.mjs'
import { createFashionRouter } from './fashion/router.mjs'
import { createServer, request as httpRequest } from 'node:http'
import { timingSafeEqual } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { spawn } from 'node:child_process'
import { createWorkspaceSubjectHeaders, mapAgentTarget } from './agent-bridge.mjs'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createD1Sqlite } from './d1-sqlite.mjs'
import { handlePersonalWorkbench, processLifeOsRecurringTasks } from './src/personal-workbench.mjs'
import { authenticatePersonalWorkbenchPassword, createPersonalWorkbenchOwnerCredential } from './src/personal-workbench-auth.mjs'
import { handleTaskCardApi, TASK_CARD_API_SUFFIX } from './src/task-cards.mjs'
import { handleResearchApi, RESEARCH_API_SUFFIX } from './src/research.mjs'
import { issueSessionToken, matchesEntryKey } from './session.mjs'
import {
  SESSION_COOKIE_NAME, buildClearSessionCookie, buildSessionCookie, ensurePlatformBootstrap,
  handlePlatformApi, isLegacyOwner, isPlatformAdmin, listGrantedWorkspaces, resolvePrincipal,
  pruneExpiredTokenRevocations, revokeSessionToken, syncConfiguredWorkspaces, workspacePageState,
} from './src/platform-auth.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const PORT = Number(process.env.GATEWAY_PORT || 3000)
const LISTEN_HOST = process.env.LIFEOS_LISTEN_HOST || '0.0.0.0'
const NEXT_PORT = Number(process.env.NEXT_PORT || 3001)
const NEXT_ROOT = process.env.NEXT_ROOT || '/app'
const BASE_PATH = process.env.LIFEOS_BASE_PATH || '/workbench'
const DB_PATH = (process.env.DATABASE_URL || 'file:/app/data/lifeos.db').replace(/^file:/, '')
const AUTH_SECRET = process.env.AUTH_SECRET || ''
const ENTRY_KEY = process.env.PERSONAL_WORKBENCH_ENTRY_KEY || ''
const MAX_BODY = 1024 * 1024
const PUBLIC_ORIGIN_INPUT = process.env.LIFEOS_PUBLIC_ORIGIN || ''
let PUBLIC_ORIGIN
try {
  const parsedOrigin = new URL(PUBLIC_ORIGIN_INPUT)
  if (parsedOrigin.protocol !== 'https:' || parsedOrigin.origin !== PUBLIC_ORIGIN_INPUT || parsedOrigin.pathname !== '/') throw new Error('invalid origin')
  PUBLIC_ORIGIN = parsedOrigin.origin
} catch {
  throw new Error('LIFEOS_PUBLIC_ORIGIN must be the configured HTTPS origin.')
}
const TRUSTED_PROXY_IP = process.env.TRUSTED_PROXY_IP || ''
if (!TRUSTED_PROXY_IP) throw new Error('TRUSTED_PROXY_IP must identify the private Caddy container address.')
const ENVIRONMENT = process.env.ENVIRONMENT || 'development'
const RECURRENCE_ENABLED = process.env.LIFEOS_RECURRENCE_ENABLED === 'true'
const HAPPYSPA_BENCH_OUTBOX_TOKEN = process.env.HAPPYSPA_BENCH_OUTBOX_TOKEN || ''

if (!AUTH_SECRET || !ENTRY_KEY) throw new Error('AUTH_SECRET and PERSONAL_WORKBENCH_ENTRY_KEY are required. Set them from the approved private-workbench secret source; no private endpoint starts without authentication.')

const sqlite = new DatabaseSync(DB_PATH)
sqlite.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;')
sqlite.exec(`CREATE TABLE IF NOT EXISTS lifeos_schema_migrations (
  name TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
)`)
const applied = sqlite.prepare('SELECT name FROM lifeos_schema_migrations')
const appliedNames = new Set(applied.all().map(row => row.name))
const markMigration = sqlite.prepare('INSERT INTO lifeos_schema_migrations(name) VALUES (?)')
for (const name of readdirSync(join(HERE, 'migrations')).filter(name => name.endsWith('.sql')).sort()) {
  if (appliedNames.has(name)) continue
  const sql = readFileSync(join(HERE, 'migrations', name), 'utf8')
  sqlite.exec('BEGIN IMMEDIATE')
  try { sqlite.exec(sql); markMigration.run(name); sqlite.exec('COMMIT') }
  catch (error) { sqlite.exec('ROLLBACK'); throw error }
}

const env = {
  DB: createD1Sqlite(sqlite),
  AUTH_SECRET,
  PERSONAL_WORKBENCH_ENTRY_KEY: ENTRY_KEY,
  PERSONAL_WORKBENCH_OWNER: process.env.PERSONAL_WORKBENCH_OWNER || 'heisderek',
  PERSONAL_WORKBENCH_OWNER_SETUP_ENABLED: process.env.PERSONAL_WORKBENCH_OWNER_SETUP_ENABLED || 'false',
  PERSONAL_WORKBENCH_OWNER_SETUP_GRANT: process.env.PERSONAL_WORKBENCH_OWNER_SETUP_GRANT || '',
  LIFEOS_RECURRENCE_ENABLED: RECURRENCE_ENABLED,
  PLATFORM_WORKSPACES_JSON: process.env.PLATFORM_WORKSPACES_JSON || '',
  // Model identifiers only. The task-card catalog reads these to label each
  // provider entry with the operator-configured model; provider credentials
  // stay in the agent service (AGENT_SERVICE_TOKEN) and are never copied here.
  DEEPSEEK_MODEL: process.env.DEEPSEEK_MODEL || '',
  OPENAI_MODEL: process.env.OPENAI_MODEL || '',
  ENVIRONMENT,
}

function cookie(req) {
  const match = String(req.headers.cookie || '').match(new RegExp(`(?:^|;\\s*)${SESSION_COOKIE_NAME}=([^;]+)`))
  return match?.[1] || ''
}
function forwardedSecure(req) {
  const remoteAddress = String(req.socket.remoteAddress || '').replace(/^::ffff:/, '')
  return remoteAddress === TRUSTED_PROXY_IP
    && req.headers['x-forwarded-proto'] === 'https'
    && String(req.headers.host || '').toLowerCase() === new URL(PUBLIC_ORIGIN).host.toLowerCase()
}
function sameOrigin(req) {
  return forwardedSecure(req) && req.headers.origin === PUBLIC_ORIGIN
}
function mutationRequestAllowed(req) {
  return forwardedSecure(req) && sameOrigin(req)
    && /^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')
}
function matchesHappySpaBenchOutboxToken(req) {
  const authorization = String(req.headers.authorization || '')
  const prefix = 'Bearer '
  if (!HAPPYSPA_BENCH_OUTBOX_TOKEN || !authorization.startsWith(prefix)) return false
  const supplied = Buffer.from(authorization.slice(prefix.length), 'utf8')
  const expected = Buffer.from(HAPPYSPA_BENCH_OUTBOX_TOKEN, 'utf8')
  return supplied.length === expected.length && timingSafeEqual(supplied, expected)
}
function isHappySpaBenchOutboxRequest(pathname) {
  return pathname === `${BASE_PATH}/api/happyspa-bench/outbox`
}
const HAPPYSPA_BENCH_WRITER = Object.freeze({
  role: 'happyspa-bench-writer', scope: 'happyspa_bench.outbox:write', username: 'neo-happyspa-readonly',
})
// The legacy Life OS module only understands the legacy principal shape. It is
// reachable solely for the legacy owner (account A), never for account B.
function moduleAuthForPrincipal(principal) {
  if (!principal || !isLegacyOwner(principal)) return null
  return { role: 'personal-workbench', scope: 'personal-workbench', username: principal.username }
}

function readRequest(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    let settled = false
    req.on('data', chunk => {
      if (settled) return
      size += chunk.length
      if (size > MAX_BODY) {
        settled = true
        const error = new Error('BODY_TOO_LARGE')
        error.code = 'BODY_TOO_LARGE'
        reject(error)
        req.resume()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => { if (!settled) { settled = true; resolve(Buffer.concat(chunks)) } })
    req.on('error', error => { if (!settled) { settled = true; reject(error) } })
  })
}
async function toWebRequest(req, url) {
  const headers = new Headers()
  for (const [key, value] of Object.entries(req.headers)) {
    if (Array.isArray(value)) headers.set(key, value.join(', '))
    else if (value !== undefined) headers.set(key, value)
  }
  const body = ['GET', 'HEAD'].includes(req.method) ? undefined : await readRequest(req)
  return new Request(url, { method: req.method, headers, ...(body?.length ? { body, duplex: 'half' } : {}) })
}
async function sendWebResponse(res, response, extraHeaders = {}) {
  const headers = Object.fromEntries(response.headers.entries())
  res.writeHead(response.status, { ...headers, ...extraHeaders })
  res.end(Buffer.from(await response.arrayBuffer()))
}
function json(res, status, data, headers = {}) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers })
  res.end(JSON.stringify(data))
}
const OWNER_SETUP_PANEL = `<details><summary>首次设置 myOS 管理员密码（需一次性授权码）</summary><p>仅限服务器批准的一次性授权设置，不能创建其他账号。密码要求 14–128 个字符。</p><form id="owner-setup"><label for="owner-setup-key">一次性授权码</label><input id="owner-setup-key" type="password" autocomplete="off" required maxlength="256"><label for="owner-setup-password">新密码</label><input id="owner-setup-password" type="password" autocomplete="new-password" required minlength="14" maxlength="128"><label for="owner-setup-confirm">确认新密码</label><input id="owner-setup-confirm" type="password" autocomplete="new-password" required minlength="14" maxlength="128"><button>设置管理员密码</button><p id="owner-setup-status" role="status" aria-live="polite"></p></form></details>`
const OWNER_SETUP_SCRIPT = `document.querySelector('#owner-setup').addEventListener('submit',async e=>{e.preventDefault();const form=e.currentTarget;const status=document.querySelector('#owner-setup-status');const setupKey=document.querySelector('#owner-setup-key').value;const password=document.querySelector('#owner-setup-password').value;const confirmPassword=document.querySelector('#owner-setup-confirm').value;status.textContent='';if(password!==confirmPassword){status.textContent='两次输入的密码不一致。';document.querySelector('#owner-setup-key').value='';document.querySelector('#owner-setup-password').value='';document.querySelector('#owner-setup-confirm').value='';return}try{const r=await fetch('/api/personal-workbench/owner-credential',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({setupKey,password,confirmPassword})});const data=await r.json().catch(()=>({}));if(!r.ok)throw new Error(data.error||'首次设置失败。');status.textContent='管理员密码已设置，请返回上方使用账号密码登录。';form.reset()}catch(x){status.textContent=x.message;document.querySelector('#owner-setup-key').value='';document.querySelector('#owner-setup-password').value='';document.querySelector('#owner-setup-confirm').value=''}});`
const LOGIN_HTML = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>myOS · 统一登录</title><style>body{font:16px system-ui;background:#101216;color:#f5f5f5;display:grid;min-height:100vh;place-items:center;margin:0}.box{box-sizing:border-box;width:min(360px,calc(100% - 40px));padding:28px;border:1px solid #343842;border-radius:16px;background:#191c22}h1{font-size:22px;margin:0 0 6px}p{color:#c4c8d0;margin:6px 0}input,button{box-sizing:border-box;width:100%;padding:12px;margin-top:12px;border-radius:8px;border:1px solid #454a55;background:#101216;color:inherit}button{background:#b7f36b;color:#101216;border:0;font-weight:700;cursor:pointer}details{margin-top:16px;color:#c4c8d0}summary{cursor:pointer}label{display:block;margin-top:12px;color:#c4c8d0;font-size:14px}#error{color:#ff9393;min-height:1.4em}</style></head><body><main class="box"><h1>myOS</h1><p>HappySpa 工作台 · myOS</p><form id="login" method="post" action="/api/platform/login"><label for="username">账号</label><input id="username" name="username" autocomplete="username" required maxlength="64"><label for="password">密码</label><input id="password" name="password" type="password" autocomplete="current-password" required maxlength="128"><button>登录</button><p id="error" role="alert"></p></form>${OWNER_SETUP_PANEL}<details><summary>使用旧版入口密钥（仅限现有所有者）</summary><form id="entry"><label for="key">旧版入口密钥</label><input id="key" type="password" autocomplete="current-password" required maxlength="256"><button>进入</button></form></details></main><script>const err=document.querySelector('#error');document.querySelector('#login').addEventListener('submit',async e=>{e.preventDefault();err.textContent='';try{const rt=new URLSearchParams(location.search).get('returnTo');const r=await fetch('/api/platform/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username:document.querySelector('#username').value,password:document.querySelector('#password').value,returnTo:rt||undefined})});const data=await r.json().catch(()=>({}));if(!r.ok)throw new Error(data.error||'登录失败。');location.replace(data.returnTo||'/')}catch(x){err.textContent=x.message}});document.querySelector('#entry').addEventListener('submit',async e=>{e.preventDefault();err.textContent='';try{const r=await fetch('/api/personal-workbench/entry',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({key:document.querySelector('#key').value})});if(!r.ok)throw new Error('入口密钥无效或服务未配置。');location.replace('/workbench/')}catch(x){err.textContent=x.message}});${OWNER_SETUP_SCRIPT}</script></body></html>`

function mapPrivateApiPath(pathname) {
  const apiPrefix = `${BASE_PATH}/api/`
  if (!pathname.startsWith(apiPrefix)) return null
  const suffix = pathname.slice(`${BASE_PATH}/api`.length)
  const projectNamespace = suffix === '/projects' || suffix.startsWith('/projects/') ? '/compat' : ''
  const mapped = suffix === '/analytics' ? '/insights' : suffix
  return `/api/personal-workbench/lifeos${projectNamespace}${mapped}`
}

async function handlePublicAuth(req, res, pathname, requestUrl) {
  if (!['/api/personal-workbench/entry', '/api/personal-workbench/login', '/api/personal-workbench/owner-credential'].includes(pathname)) return false
  if (req.method !== 'POST' || !forwardedSecure(req) || !sameOrigin(req) || !/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) {
    json(res, 404, { error: 'Private workbench entry is unavailable.' })
    return true
  }
  const publicRequestUrl = new URL(`${requestUrl.pathname}${requestUrl.search}`, PUBLIC_ORIGIN)
  const request = await toWebRequest(req, publicRequestUrl)
  if (pathname.endsWith('/entry')) {
    let body
    try { body = await request.clone().json() } catch { body = null }
    if (!matchesEntryKey(body?.key, ENTRY_KEY)) { json(res, 401, { error: 'Private link is invalid or expired.' }); return true }
    res.writeHead(204, { 'set-cookie': buildSessionCookie(issueSessionToken(AUTH_SECRET, ENTRY_KEY, env.PERSONAL_WORKBENCH_OWNER)), 'cache-control': 'no-store' }); res.end(); return true
  }
  if (pathname.endsWith('/login')) {
    const result = await authenticatePersonalWorkbenchPassword(request, env)
    if (!result.username) { await sendWebResponse(res, result.response); return true }
    res.writeHead(204, { 'set-cookie': buildSessionCookie(issueSessionToken(AUTH_SECRET, ENTRY_KEY, result.username)), 'cache-control': 'no-store' }); res.end(); return true
  }
  const response = await createPersonalWorkbenchOwnerCredential(request, env)
  if (response.status !== 204) { await sendWebResponse(res, response); return true }
  res.writeHead(204, { 'set-cookie': buildSessionCookie(issueSessionToken(AUTH_SECRET, ENTRY_KEY, env.PERSONAL_WORKBENCH_OWNER)), 'cache-control': 'no-store' }); res.end(); return true
}


// Read-only readiness probe for the local AI service. It reads no provider key
// and makes no provider call; it only reports which provider profiles the
// service has configured, so the Worker catalog can label each entry.
let agentHealthCache = { at: 0, value: null }
async function readAgentServiceHealth() {
  if (Date.now() - agentHealthCache.at < 5000) return agentHealthCache.value
  const serviceUrl = process.env.AGENT_SERVICE_URL || ''
  if (!serviceUrl) {
    agentHealthCache = { at: Date.now(), value: null }
    return null
  }
  try {
    const response = await fetch(new URL('/v1/health', serviceUrl.endsWith('/') ? serviceUrl : serviceUrl + '/'), {
      method: 'GET', headers: { accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(3000),
    })
    if (!response.ok) throw new Error('AGENT_HEALTH_UNAVAILABLE')
    const health = await response.json()
    const value = health && typeof health === 'object' ? health : null
    agentHealthCache = { at: Date.now(), value }
    return value
  } catch {
    // A short negative cache keeps an unreachable service from adding its
    // timeout to every card request.
    agentHealthCache = { at: Date.now(), value: null }
    return null
  }
}

// Task-card + Worker-routing API (MVP). Scope is resolved per request inside
// the module against the exact ws_lifeos_legacy grant.
async function handleTaskCardRequest(req, res, requestUrl, principal) {
  const method = req.method || 'GET'
  if (method !== 'GET' && method !== 'HEAD') {
    // Card and routing mutations must never accept cross-origin requests.
    if (!forwardedSecure(req) || !sameOrigin(req)) return json(res, 404, { error: 'Not found' })
    if (method !== 'DELETE' && !/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) {
      return json(res, 415, { error: 'JSON required' })
    }
  }
  const publicRequestUrl = new URL(`${requestUrl.pathname}${requestUrl.search}`, PUBLIC_ORIGIN)
  const request = await toWebRequest(req, publicRequestUrl)
  const response = await handleTaskCardApi(request, env, requestUrl, principal, {
    basePath: BASE_PATH, agentHealth: await readAgentServiceHealth(),
  })
  if (!response) return json(res, 404, { error: 'Not found' })
  return sendWebResponse(res, response, { 'cache-control': 'no-store' })
}

// Research state-machine + disabled-by-default Obsidian outbox API. Scope is
// resolved per request inside the module against the exact ws_lifeos_legacy
// grant. No executor is injected: the module keeps every start at
// `waiting_executor` and never schedules or calls a provider. No vault path or
// filesystem write is configured here while vault permission is pending.
async function handleResearchRequest(req, res, requestUrl, principal) {
  const method = req.method || 'GET'
  if (method !== 'GET' && method !== 'HEAD') {
    // Session, round and outbox mutations must never accept cross-origin requests.
    if (!forwardedSecure(req) || !sameOrigin(req)) return json(res, 404, { error: 'Not found' })
    if (method !== 'DELETE' && !/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) {
      return json(res, 415, { error: 'JSON required' })
    }
  }
  const publicRequestUrl = new URL(`${requestUrl.pathname}${requestUrl.search}`, PUBLIC_ORIGIN)
  const request = await toWebRequest(req, publicRequestUrl)
  const response = await handleResearchApi(request, env, requestUrl, principal, {
    basePath: BASE_PATH,
  })
  if (!response) return json(res, 404, { error: 'Not found' })
  return sendWebResponse(res, response, { 'cache-control': 'no-store' })
}

async function handleAgentApi(req, res, requestUrl, auth) {
  const target = mapAgentTarget(requestUrl.pathname, requestUrl.search, BASE_PATH)
  if (!target) { json(res, 404, { error: 'Not found' }); return }
  if (target.startsWith('/v1/health')) {
    const serviceUrl = process.env.AGENT_SERVICE_URL || ''
    const token = process.env.AGENT_SERVICE_TOKEN || ''
    const signingSecret = process.env.WORKSPACE_SUBJECT_SIGNING_SECRET || ''
    if (!serviceUrl || !token || !signingSecret) {
      json(res, 200, {
        enabled: false,
        reason: 'service_not_configured',
        taskTrigger: 'not_configured',
        providers: { deepseek: false, openai: false },
      })
      return
    }
    try {
      const response = await fetch(new URL(target, serviceUrl.endsWith('/') ? serviceUrl : serviceUrl + '/'), {
        method: 'GET', headers: { accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(5000),
      })
      if (!response.ok) throw new Error('AGENT_HEALTH_UNAVAILABLE')
      const health = await response.json()
      json(res, 200, { enabled: true, ...health })
    } catch {
      json(res, 200, {
        enabled: false,
        reason: 'service_unavailable',
        taskTrigger: 'not_configured',
        providers: { deepseek: false, openai: false },
      })
    }
    return
  }

  if (!['GET', 'POST', 'PATCH'].includes(req.method || 'GET')) {
    json(res, 405, { error: 'Method not allowed' }); return
  }
  if (req.method !== 'GET' && (!forwardedSecure(req) || !sameOrigin(req))) {
    json(res, 404, { error: 'Not found' }); return
  }
  const serviceUrl = process.env.AGENT_SERVICE_URL || ''
  const token = process.env.AGENT_SERVICE_TOKEN || ''
  const signingSecret = process.env.WORKSPACE_SUBJECT_SIGNING_SECRET || ''
  if (!serviceUrl || !token || !signingSecret) {
    json(res, 503, { error: 'AI_SERVICE_NOT_CONFIGURED' }); return
  }
  try {
    const body = req.method === 'GET' ? Buffer.alloc(0) : await readRequest(req)
    if (body.length > 32_000) { json(res, 413, { error: 'Request body too large' }); return }
    if (body.length && !/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) {
      json(res, 415, { error: 'JSON required' }); return
    }
    const idempotencyKey = String(req.headers['idempotency-key'] || '')
    const headers = createWorkspaceSubjectHeaders({
      ownerId: auth.username,
      method: req.method || 'GET',
      requestTarget: target,
      body,
      idempotencyKey,
      serviceToken: token,
      signingSecret,
    })
    headers.accept = 'application/json'
    if (body.length) headers['content-type'] = 'application/json'
    const response = await fetch(new URL(target, serviceUrl.endsWith('/') ? serviceUrl : serviceUrl + '/'), {
      method: req.method,
      headers,
      ...(body.length ? { body } : {}),
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    })
    const payload = Buffer.from(await response.arrayBuffer())
    res.writeHead(response.status, {
      'content-type': response.headers.get('content-type') || 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    })
    res.end(payload)
  } catch (error) {
    if (error?.code === 'BODY_TOO_LARGE') { json(res, 413, { error: 'Request body too large' }); return }
    json(res, 502, { error: 'AI_SERVICE_UNAVAILABLE' })
  }
}

async function handlePrivateApi(req, res, mappedPath, requestUrl, auth) {
  const request = await toWebRequest(req, requestUrl)
  const url = new URL(request.url)
  url.pathname = mappedPath
  const response = await handlePersonalWorkbench(request, env, url, auth)
  await sendWebResponse(res, response, { 'cache-control': 'no-store' })
}

function proxyToNext(req, res, workbenchEntry) {
  const upstream = httpRequest({ hostname: '127.0.0.1', port: NEXT_PORT, path: workbenchEntry ?? req.url, method: req.method, headers: req.headers }, response => {
    if (workbenchEntry) response.headers['cache-control'] = 'private, no-store'
    res.writeHead(response.statusCode || 502, response.headers)
    response.pipe(res)
  })
  upstream.on('error', () => { if (!res.headersSent) json(res, 502, { error: 'Life OS frontend unavailable' }); else res.destroy() })
  req.pipe(upstream)
}

// Both domains reach the same upstream Host. Only select presentation and
// navigation here, never grant access based on a forwarded hostname.
function isHappySpaEntry(req) {
  const entryHost = String(req.headers['x-forwarded-host'] || req.headers.host || '')
    .split(',', 1)[0].trim().toLowerCase().replace(/:443$/, '')
  return PUBLIC_ORIGIN === 'https://happyspa.studio'
    && entryHost === 'happyspa.studio'
    && !req.headers['x-myos-entry-host']
}

function redirectEntry(req, res, location) {
  if (isHappySpaEntry(req)) res.writeHead(307, { location, 'cache-control': 'private, no-store' })
  else res.writeHead(308, { location })
  res.end()
}

// Guangdong displays the sponsor ICP number, without the individual website suffix.
const HAPPYSPA_FOOTER_STYLE = `
body{grid-template-rows:1fr auto;min-height:100dvh}
footer{padding:8px 0 max(12px,env(safe-area-inset-bottom))}
footer a{display:inline-flex;align-items:center;min-height:44px;font-size:13px;color:#aeb5c2;text-underline-offset:3px}
footer a:hover,footer a:focus-visible{color:#f5f5f5}
`
const HAPPYSPA_FOOTER = '<footer><a href="https://beian.miit.gov.cn/" target="_blank" rel="noopener noreferrer">粤ICP备2026100166号</a></footer>'
function sendLoginPage(req, res, status = 200, error = '') {
  const showFooter = isHappySpaEntry(req)
  res.writeHead(status, {
    'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store',
    'x-robots-tag': 'noindex, nofollow',
    'content-security-policy': "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  })
  const escapedError = escapeHtml(error)
  const errorMarkup = escapedError ? '<p id="error" role="alert">' + escapedError + '</p>' : '<p id="error" role="alert"></p>'
  const html = showFooter
    ? LOGIN_HTML.replace('</style>', HAPPYSPA_FOOTER_STYLE + '</style>').replace('</main>', '</main>' + HAPPYSPA_FOOTER)
    : LOGIN_HTML
  res.end(html.replace('<p id="error" role="alert"></p>', () => errorMarkup))
}

const WORKSPACE_PAGE_STYLE = 'body{font:16px system-ui;background:#101216;color:#f5f5f5;display:grid;min-height:100vh;place-items:center;margin:0}.box{box-sizing:border-box;width:min(480px,calc(100% - 40px));padding:28px;border:1px solid #343842;border-radius:16px;background:#191c22}a{color:#b7f36b}h1{font-size:22px;margin:0 0 8px}li{margin:8px 0}p{color:#c4c8d0}'
const escapeHtml = value => String(value).replace(/[&<>"']/g, character => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]))

function sendWorkspacePage(res, status, title, bodyHtml) {
  res.writeHead(status, {
    'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store',
    'x-robots-tag': 'noindex, nofollow',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  })
  res.end(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title><style>${WORKSPACE_PAGE_STYLE}</style></head><body><main class="box"><h1>${escapeHtml(title)}</h1>${bodyHtml}</main></body></html>`)
}

async function sendWorkspaceList(res, env, principal) {
  const workspaces = await listGrantedWorkspaces(env, principal.accountId)
  const items = workspaces.length
    ? `<ul>${workspaces.map(workspace => `<li><a href="/workspace/${escapeHtml(workspace.slug)}">${escapeHtml(workspace.displayName)}</a>${workspace.configured ? '' : ' · 未配置'}</li>`).join('')}</ul>`
    : '<p>尚未分配任何工作区，请联系平台管理员。</p>'
  sendWorkspacePage(res, 200, '我的工作区',
    items + (isPlatformAdmin(principal) ? '<p><a href="/admin/">平台管理</a></p>' : ''))
}

async function sendWorkspaceLanding(res, env, principal, slug) {
  const state = await workspacePageState(env, principal, slug)
  if (state.status === 'not_found') return json(res, 404, { error: 'Not found' })
  if (state.status === 'not_configured') {
    return sendWorkspacePage(res, 200, state.workspace.displayName,
      '<p>该工作区尚未配置应用入口，请联系平台管理员。</p>')
  }
  res.writeHead(302, { location: state.workspace.applicationTarget, 'cache-control': 'no-store' })
  res.end()
}

// Minimal platform-admin console. It only calls the admin endpoints over the
// same origin; authority is re-checked server-side on every call.
const ADMIN_PAGE_STYLE = WORKSPACE_PAGE_STYLE
  + 'table{width:100%;border-collapse:collapse}th,td{padding:6px 4px;border-bottom:1px solid #343842;font-size:14px;text-align:left}button{background:#b7f36b;color:#101216;border:0;border-radius:6px;padding:6px 10px;margin:2px;cursor:pointer;font-weight:600}input{box-sizing:border-box;padding:8px;border-radius:6px;border:1px solid #454a55;background:#101216;color:inherit;width:100%;margin-top:8px}form{margin-top:12px}#msg{color:#ff9393;min-height:1.4em}small{color:#9aa0aa}'
const ADMIN_SCRIPT = `const msg=document.querySelector('#msg');function esc(v){return String(v==null?'':v).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]})}async function req(path,opts){const r=await fetch(path,opts||{});const t=await r.text();let d={};try{d=t?JSON.parse(t):{}}catch(e){}if(!r.ok)throw new Error(d.error||('HTTP '+r.status));return d}async function load(){const a=await req('/api/platform/admin/accounts');const w=await req('/api/platform/admin/workspaces');render(a.accounts||[],w.workspaces||[])}function render(accounts,workspaces){document.querySelector('#who').textContent=ACCOUNT.principal.username;document.querySelector('#accounts').innerHTML='<tr><th>账号</th><th>角色</th><th>状态</th><th>工作区</th><th>操作</th></tr>'+accounts.map(function(a){const role=a.legacyOwner||a.role==='platform_admin'?'平台管理员':'普通成员';const grants=(a.workspaces||[]).map(function(id){const w=workspaces.filter(function(x){return x.workspaceId===id})[0];return w?w.displayName:id}).join('、')||'—';const actions=(a.legacyOwner||a.role==='platform_admin')?'—':'<button data-act="toggle" data-id="'+esc(a.accountId)+'" data-enabled="'+(a.enabled?1:0)+'">'+(a.enabled?'停用':'启用')+'</button><button data-act="password" data-id="'+esc(a.accountId)+'">设置密码</button><button data-act="grant" data-id="'+esc(a.accountId)+'">授权工作区</button>';return '<tr><td>'+esc(a.username)+'</td><td>'+esc(role)+'</td><td>'+(a.enabled?'启用':'停用')+'</td><td>'+esc(grants)+'</td><td>'+actions+'</td></tr>'}).join('');document.querySelector('#workspaces').innerHTML=workspaces.map(function(w){return '<li>'+esc(w.displayName)+' <small>'+esc(w.slug)+' · '+(w.configured?'已配置 '+esc(w.applicationTarget):'未配置')+'</small></li>'}).join('')}document.querySelector('#accounts').addEventListener('click',async function(e){const b=e.target.closest('button');if(!b)return;try{if(b.dataset.act==='toggle'){await req('/api/platform/admin/accounts/'+b.dataset.id+'/enabled',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({enabled:b.dataset.enabled!=='1'})})}else if(b.dataset.act==='password'){const p=prompt('输入新密码（14-128 位）');if(!p)return;await req('/api/platform/admin/accounts/'+b.dataset.id+'/password',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({password:p})})}else if(b.dataset.act==='grant'){const w=prompt('输入工作区 ID，例如 ws_ops_meta');if(!w)return;const g=prompt('输入 grant 授权，或 revoke 撤销','grant');if(!g)return;await req('/api/platform/admin/accounts/'+b.dataset.id+'/workspaces',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({workspaceId:w.trim(),granted:g.trim().toLowerCase()==='grant'})})}msg.textContent='已更新'}catch(x){msg.textContent=x.message}load()});document.querySelector('#create').addEventListener('submit',async function(e){e.preventDefault();try{await req('/api/platform/admin/accounts',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username:document.querySelector('#newuser').value.trim()})});document.querySelector('#newuser').value='';msg.textContent='账号已创建，请为其设置密码'}catch(x){msg.textContent=x.message}load()});load();`

function sendAdminPage(res, principal) {
  res.writeHead(200, {
    'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store',
    'x-robots-tag': 'noindex, nofollow',
    'content-security-policy': "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  })
  res.end(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>平台管理</title><style>${ADMIN_PAGE_STYLE}</style></head><body><main class="box"><h1>平台管理</h1><p>当前账号：<span id="who"></span></p><h2>账号</h2><table id="accounts"></table><form id="create"><input id="newuser" placeholder="新账号用户名（3-64 位小写字母/数字/._-）" required maxlength="64" autocomplete="off"><button>创建普通账号</button></form><h2>工作区目录</h2><ul id="workspaces"></ul><p id="msg" role="alert"></p></main><script>const ACCOUNT=${JSON.stringify({ principal: { username: principal.username } })};${ADMIN_SCRIPT}</script></body></html>`)
}

async function handlePlatformRequest(req, res, requestUrl, principal) {
  const method = req.method || 'GET'
  const isLogin = requestUrl.pathname === '/api/platform/login'
  const formLogin = isLogin && /^application\/x-www-form-urlencoded(?:\s*;|$)/i.test(req.headers['content-type'] || '')
  if (method !== 'GET' && method !== 'HEAD') {
    if (!forwardedSecure(req) || !sameOrigin(req)) return json(res, 404, { error: 'Not found' })
    const needsJson = isLogin || requestUrl.pathname.startsWith('/api/platform/admin/')
    if (needsJson && !/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '') && !formLogin) {
      return json(res, 415, { error: 'JSON required' })
    }
  }
  const publicRequestUrl = new URL(requestUrl.pathname + requestUrl.search, PUBLIC_ORIGIN)
  let request = await toWebRequest(req, publicRequestUrl)
  if (formLogin) {
    const form = await request.formData()
    request = new Request(request.url, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: form.get('username'), password: form.get('password') }),
    })
  }
  const response = await handlePlatformApi(request, env, requestUrl, principal)
  if (!response) return json(res, 404, { error: 'Not found' })
  if (formLogin) {
    if (response.ok) {
      const result = await response.json()
      res.writeHead(303, {
        location: result.returnTo || '/',
        'set-cookie': response.headers.get('set-cookie') || '',
        'cache-control': 'no-store',
      })
      res.end()
      return
    }
    const result = await response.json().catch(() => ({}))
    return sendLoginPage(req, res, response.status, result.error || '登录失败，请检查账号和密码后重试。')
  }
  return sendWebResponse(res, response, { 'cache-control': 'no-store' })
}

const promotions = promotionModule(join(dirname(DB_PATH), 'promotion.db'), BASE_PATH, process.env)
const productionHost = ['https://happyspa.studio', 'https://heisderek.com'].includes(PUBLIC_ORIGIN)
const deliveryChannel = productionHost && !process.env.MYOS_FCM_FILE
  ? delivery('b0a8c09be3714748760796d1b499d84160afbce2d4b13357927d183766600809') : null
const managedFCM = deliveryChannel ? managedIdentity(dirname(DB_PATH),undefined,fetch,deliveryChannel) : null
const widget = widgetDevice(sqlite, BASE_PATH, username => promotions.handle(
  new Request(PUBLIC_ORIGIN + BASE_PATH + '/api/promotion?widget=1'), { username }, true, false
), managedFCM?.sender ?? fcmSender(process.env.MYOS_FCM_FILE))
const handleFashion = createFashionRouter({
  dataDir: join(dirname(DB_PATH), 'fashion-workbench'),
  deepseekRelay: process.env.FASHION_DEEPSEEK_RELAY || 'https://happyspa.dev/fashion-source/deepseek',
  authorizeAdmin: async req => {
    if (!forwardedSecure(req) || (req.headers.origin && req.headers.origin !== PUBLIC_ORIGIN)) return false
    const principal = await resolvePrincipal(env, cookie(req)).catch(() => null)
    return Boolean(principal && isPlatformAdmin(principal))
  },
})

const tennisFeed = productionHost
  ? createTennisFeed(join(dirname(DB_PATH), 'tennislab-updates')) : null

const server = createServer((req, res) => {
  void handleHttpRequest(req, res).catch(error => {
    if (res.destroyed) return
    if (res.headersSent) { res.destroy(); return }
    const code = error?.code === 'BODY_TOO_LARGE' ? 'BODY_TOO_LARGE' : 'REQUEST_FAILED'
    const status = error?.code === 'BODY_TOO_LARGE' ? 413 : 500
    console.error('Life OS request failed', req.method || 'UNKNOWN', code)
    json(res, status, { error: code === 'BODY_TOO_LARGE' ? 'Request body too large' : 'Internal server error' })
  })
})

async function handleHttpRequest(req, res) {
  res.setHeader('x-content-type-options', 'nosniff')
  res.setHeader('x-frame-options', 'DENY')
  res.setHeader('referrer-policy', 'strict-origin-when-cross-origin')
  res.setHeader('permissions-policy', 'camera=(), microphone=(), geolocation=()')
  const requestUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`)
  const pathname = requestUrl.pathname
  if (pathname.startsWith('/tennislab/')) {
    if (!tennisFeed || !forwardedSecure(req)) return json(res, 404, { error: 'Not found' })
    return tennisFeed(req, res)
  }
  if (await handleFashion(req, res)) return
  if (pathname === '/internal/health') return json(res, 200, { ok: true, recurrenceEnabled: RECURRENCE_ENABLED })

  if (deliveryChannel && pathname === BASE_PATH + '/api/promotion/widget/delivery') {
    const abort = new AbortController()
    const cancel = () => abort.abort()
    res.once('close', cancel)
    try {
      const result = await deliveryChannel.handle(await toWebRequest(req, requestUrl), forwardedSecure(req), abort.signal)
      if (!res.destroyed) return sendWebResponse(res, result)
      return
    } finally { res.off('close', cancel) }
  }

  // Authority is always re-resolved from SQLite so disable, grant revocation
  // and password change (session_version) invalidate immediately.
  let principal = null
  try { principal = await resolvePrincipal(env, cookie(req)) } catch { principal = null }
  const moduleAuth = moduleAuthForPrincipal(principal)

  if (managedFCM && pathname === BASE_PATH + '/api/promotion/widget/configure') {
    const result = await managedFCM.configure(await toWebRequest(req, requestUrl), forwardedSecure(req), widget.status)
    if (result.ok) widget.attachSender(managedFCM.sender)
    return sendWebResponse(res, result)
  }
  if (widget.matches(pathname)) {
    const watch = pathname === BASE_PATH + '/api/promotion/widget/watch' ? new AbortController() : null
    const cancel = () => watch.abort()
    if (watch) res.once('close', cancel)
    try {
      const result = await widget.handle(await toWebRequest(req, requestUrl), principal,
        forwardedSecure(req), mutationRequestAllowed(req), watch?.signal)
      if (!res.destroyed) return sendWebResponse(res, result)
      return
    } finally {
      if (watch) res.off('close', cancel)
    }
  }

  if (promotions.matches(pathname)) {
    const request = await toWebRequest(req, requestUrl)
    const watch = req.method === 'GET' && requestUrl.searchParams.has('watchAfter') ? new AbortController() : null
    const cancel = () => watch.abort()
    if (watch) res.once('close', cancel)
    try {
      const response = await promotions.handle(watch ? new Request(request,{signal:watch.signal}) : request, moduleAuth,
        forwardedSecure(req), mutationRequestAllowed(req), principal?.type === 'account')
      if (response.ok && pathname === BASE_PATH + '/api/promotion/sync' &&
          req.method === 'POST' && !requestUrl.searchParams.get('task')) widget.signal()
      if (!res.destroyed) return sendWebResponse(res, response, { 'cache-control': 'no-store' })
      return
    } finally {
      if (watch) res.off('close', cancel)
    }
  }

  if (pathname.startsWith(BASE_PATH + '/open/') || pathname === BASE_PATH + '/mini-connect' ||
      pathname.startsWith(BASE_PATH + '/mini-api/')) {
    try {
      return await routeMini(req, res, requestUrl, {
        env, base: BASE_PATH, secure: forwardedSecure(req), sameOrigin: sameOrigin(req),
        cookie, principal, readRequest, origin: PUBLIC_ORIGIN, json
      })
    } catch { return json(res, 503, { error: '工作台暂时不可用' }) }
  }

  const directAuthPath = pathname.startsWith('/api/personal-workbench/') ? pathname : null
  if (directAuthPath && await handlePublicAuth(req, res, directAuthPath, requestUrl)) return

  if (pathname === '/api/platform' || pathname.startsWith('/api/platform/')) {
    return handlePlatformRequest(req, res, requestUrl, principal)
  }

  const agentPrefix = BASE_PATH + '/api/agent'
  if (pathname === agentPrefix || pathname.startsWith(agentPrefix + '/')) {
    if (!moduleAuth) return json(res, 404, { error: 'Not found' })
    return handleAgentApi(req, res, requestUrl, moduleAuth)
  }

  const taskCardPrefix = BASE_PATH + TASK_CARD_API_SUFFIX
  if (pathname === taskCardPrefix || pathname.startsWith(taskCardPrefix + '/')) {
    return handleTaskCardRequest(req, res, requestUrl, principal)
  }

  const researchPrefix = BASE_PATH + RESEARCH_API_SUFFIX
  if (pathname === researchPrefix || pathname.startsWith(researchPrefix + '/')) {
    return handleResearchRequest(req, res, requestUrl, principal)
  }

  // This is the only non-browser writer: it is a single POST path, requires
  // the trusted HTTPS proxy and an explicitly provisioned, fail-closed token.
  // It cannot reach any other private-workbench or advertising endpoint.
  if (isHappySpaBenchOutboxRequest(pathname)) {
    if (req.method !== 'POST' || !forwardedSecure(req)
      || !/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')
      || !matchesHappySpaBenchOutboxToken(req)) return json(res, 404, { error: 'Not found' })
    try { return await handlePrivateApi(req, res, '/api/personal-workbench/lifeos/happyspa-bench/outbox', requestUrl, HAPPYSPA_BENCH_WRITER) }
    catch (error) {
      if (error?.code === 'BODY_TOO_LARGE') return json(res, 413, { error: 'Request body too large' })
      console.error('HappyspaBench outbox request failed', error?.message || 'unknown')
      return json(res, 500, { error: 'Internal server error' })
    }
  }

  const apiTarget = mapPrivateApiPath(pathname) || directAuthPath
  if (apiTarget) {
    if (!moduleAuth) return json(res, 404, { error: 'Not found' })
    if (pathname === '/api/personal-workbench/session' || pathname === `${BASE_PATH}/api/personal-workbench/session`) {
      if (req.method !== 'DELETE') return json(res, 404, { error: 'Not found' })
      // This bodyless logout is still a mutation action: require the trusted
      // HTTPS proxy and the exact same Origin before clearing the session. No
      // Content-Type is required because the request carries no body.
      if (!forwardedSecure(req) || !sameOrigin(req)) return json(res, 404, { error: 'Not found' })
      // Revoke the exact presented legacy token durably before clearing the
      // cookie; a persistent-revocation failure must fail closed.
      const revocation = await revokeSessionToken(env, cookie(req))
      if (revocation.failed) return json(res, 503, { error: '退出登录失败，请稍后重试。' })
      res.writeHead(204, { 'set-cookie': buildClearSessionCookie(), 'cache-control': 'no-store' }); res.end(); return
    }
    if (!['GET', 'HEAD'].includes(req.method || 'GET') && !mutationRequestAllowed(req)) {
      return json(res, 404, { error: 'Not found' })
    }
    try { return await handlePrivateApi(req, res, apiTarget, requestUrl, moduleAuth) }
    catch (error) {
      if (error?.code === 'BODY_TOO_LARGE') return json(res, 413, { error: 'Request body too large' })
      console.error('Life OS API request failed', req.method, pathname, error?.message || 'unknown')
      return json(res, 500, { error: 'Internal server error' })
    }
  }

  if (pathname === '/workspaces' || pathname === '/workspaces/') {
    if (!principal) return redirectEntry(req, res, '/')
    return sendWorkspaceList(res, env, principal)
  }
  if (pathname === '/admin' || pathname === '/admin/') {
    if (!principal) return redirectEntry(req, res, '/')
    if (!isPlatformAdmin(principal)) return json(res, 404, { error: 'Not found' })
    return sendAdminPage(res, principal)
  }
  const workspacePage = pathname.match(/^\/workspace\/([a-z0-9-]{1,64})\/?$/)
  if (workspacePage) {
    if (!principal) return redirectEntry(req, res, '/')
    return sendWorkspaceLanding(res, env, principal, workspacePage[1])
  }

  if (pathname === BASE_PATH || pathname === `${BASE_PATH}/`) {
    const happySpa = isHappySpaEntry(req)
    if (!principal) {
      if (!happySpa && pathname === BASE_PATH) return redirectEntry(req, res, `${BASE_PATH}/`)
      return sendLoginPage(req, res)
    }
    if (!moduleAuth) return json(res, 404, { error: 'Not found' })
    // Next strips the trailing slash with a permanent redirect. Resolve both
    // HappySpa aliases internally so no cached redirect can outlive a session.
    return proxyToNext(req, res, happySpa ? BASE_PATH + requestUrl.search : undefined)
  }
  if (pathname === '/') {
    if (!principal) return sendLoginPage(req, res)
    if (!moduleAuth) return redirectEntry(req, res, '/workspaces/')
    return redirectEntry(req, res, isHappySpaEntry(req) ? BASE_PATH : `${BASE_PATH}/`)
  }
  if (!principal) return json(res, 404, { error: 'Not found' })
  if (moduleAuth && pathname.startsWith(`${BASE_PATH}/`)) return proxyToNext(req, res)
  return json(res, 404, { error: 'Not found' })
}

// Deterministic, password-free bootstrap of the legacy owner account and any
// operator-declared workspace metadata. Never creates account B or a password.
await ensurePlatformBootstrap(env)
await syncConfiguredWorkspaces(env)
// Best-effort cleanup of already-expired revocation rows on startup.
await pruneExpiredTokenRevocations(env)

const next = spawn(process.execPath, ['server.js'], {
  cwd: NEXT_ROOT,
  env: { ...process.env, HOSTNAME: '127.0.0.1', PORT: String(NEXT_PORT) },
  stdio: 'inherit',
})
next.on('exit', code => process.exit(code ?? 1))
server.listen(PORT, LISTEN_HOST)
if (RECURRENCE_ENABLED) {
  setInterval(() => { processLifeOsRecurringTasks(env).catch(error => console.error('Life OS recurrence runner failed', error?.message || 'unknown')) }, 60_000).unref()
}
process.on('SIGTERM', () => { server.close(); next.kill('SIGTERM'); widget.close(); deliveryChannel?.close(); promotions.close(); sqlite.close() })
process.on('SIGINT', () => { server.close(); next.kill('SIGINT'); widget.close(); deliveryChannel?.close(); promotions.close(); sqlite.close() })
