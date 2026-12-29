// Both domains use the same gateway, database and delivery queue.
const site = 'https://heisderek.com'
const source = 'https://happyspa.studio'
const session = 'happyspa_personal_workbench'
const routes = /^\/(?:$|(?:fashion|fashion-admin|workbench|workspaces|workspace|admin|api\/(?:platform|personal-workbench))(?:\/|$))/
const privateHeaders = {
  'cache-control': 'private, no-store',
  'x-robots-tag': 'noindex, nofollow',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'same-origin',
}
const deny = status => new Response(null, { status, headers: privateHeaders })

// Reuse only versioned Next assets on the same device. Never cache the HTML shell or API.
function browserAsset(request, url, response) {
  const h = response.headers
  if (request.method !== 'GET' || url.search || response.status !== 200 ||
      h.has('set-cookie') || h.has('content-range') || h.has('location')) return false
  const policy = h.get('cache-control') || ''
  if (!/\bimmutable\b/i.test(policy) || /\b(?:private|no-store|no-cache)\b/i.test(policy)) return false
  const type = h.get('content-type')?.split(';')[0].trim().toLowerCase()
  const chunk = /^\/workbench\/_next\/static\/chunks\/(?:turbopack-)?[a-z0-9_-]{10,}\.(js|css)$/i.exec(url.pathname)
  if (chunk?.[1] === 'js') return type === 'application/javascript' || type === 'text/javascript'
  if (chunk?.[1] === 'css') return type === 'text/css'
  return /^\/workbench\/_next\/static\/media\/[0-9a-f]{12,}[a-z0-9._-]*\.woff2$/i.test(url.pathname)
    && type === 'font/woff2'
}

// Only the gateway can authenticate a device. Never mix device and browser credentials.
function devicePost(request, url) {
  const h = request.headers
  if (request.method !== 'POST' || h.has('origin') || h.has('cookie')) return false
  const auth = h.get('authorization') || ''
  const path = url.pathname
  if (path === '/tennislab/release') return !url.search && /^Ed25519 [\w-]{86}$/.test(auth) && h.has('x-release-chunk')
  if (!/^application\/json(?:;|$)/i.test(h.get('content-type') || '')) return false
  if (path === '/workbench/api/promotion/sync' || path === '/workbench/api/happyspa-bench/outbox')
    return /^Bearer [!-~]{32,512}$/.test(auth)
  if (url.search) return false
  if (/^\/workbench\/api\/promotion\/widget\/(snapshot|watch|revoke)$/.test(path)) return /^Widget [\w-]{43}$/.test(auth)
  if (path === '/workbench/api/promotion/widget/delivery') return /^Delivery [a-f0-9]{64}$/.test(auth)
  if (path === '/workbench/mini-api/pair') return !h.has('authorization')
  return /^\/workbench\/mini-api\/(list|readNote|readTask|setTaskStatus|create|complete|disconnect)$/.test(path)
    && /^Bearer [a-f0-9]{64}$/.test(auth)
}

export async function serve(request, upstream = fetch) {
  const url = new URL(request.url)
  if (url.hostname !== 'heisderek.com' || url.port) return deny(404)
  const read = ['GET', 'HEAD'].includes(request.method)
  if (url.protocol !== 'https:') {
    if (!read) return deny(403)
    url.protocol = 'https:'
    return Response.redirect(url.href, 308)
  }
  const tennis = url.pathname.startsWith('/tennislab/')
  const native = !read && devicePost(request, url)
  const feed = read && !url.search && /^\/tennislab\/[\w-]{43}\/(latest\.json|TennisLAB-Fold8\.apk)$/.test(url.pathname)
  if (!(routes.test(url.pathname) || feed || native) || /%2f|%5c/i.test(url.pathname)) return deny(404)

  // Validate the browser's original origin BEFORE translating for the single-origin server.
  const origin = request.headers.get('origin')
  if (!native && (origin !== null || !read) && origin !== site) return deny(403)
  const headers = new Headers(request.headers)
  for (const key of [...headers.keys()]) {
    if (/^(host|forwarded|x-forwarded-.*|x-real-ip|cf-.*|x-original-url|x-rewrite-url|referer|cookie|connection|transfer-encoding)$/i.test(key)) headers.delete(key)
  }
  // Preserve the public hostname for the login footer only. Never use it for authentication.
  headers.set('x-myos-entry-host', url.hostname)
  if (origin === site) headers.set('origin', source)
  const cookieName = /^\/fashion(?:\/|$)/.test(url.pathname) ? 'shoe_session' : session
  const cookie = request.headers.get('cookie')?.split(';').map(s => s.trim()).find(s => s.startsWith(cookieName + '='))
  if (cookie && !tennis) headers.set('cookie', cookie)
  const target = new URL(source)
  target.pathname = url.pathname
  target.search = url.search
  const send = () => upstream(target.href, {
    method: request.method, headers, body: request.body,
    redirect: 'manual', cache: 'no-store',
  })
  // Retry only ordinary reads after transport/gateway failures. Never replay writes or watches.
  const retry = read && !url.search && !request.headers.has('range')
    && !request.headers.get('accept')?.includes('text/event-stream')
  let response
  try {
    response = await send()
  } catch {
    if (!retry) return deny(502)
  }
  if (retry && (!response || [502, 504, 520, 522, 524, 525].includes(response.status))) {
    if (response?.body) await response.body.cancel().catch(() => {})
    try { response = await send() } catch { return deny(502) }
  }
  const out = new Headers(response.headers)
  for (const key of ['alt-svc', 'server', 'via', 'cdn-cache-control', 'cloudflare-cdn-cache-control']) out.delete(key)
  for (const [key, value] of Object.entries(privateHeaders)) out.set(key, value)
  if (browserAsset(request, url, response)) {
    out.set('cache-control', 'private, max-age=31536000, immutable')
  }
  const location = out.get('location')
  if (location) {
    const dest = new URL(location, target)
    if (dest.origin === source) out.set('location', site + dest.pathname + dest.search + dest.hash)
  }
  // The target of these redirects depends on the current login session.
  const status = location && response.status === 308 ? 307 : response.status
  return new Response(response.body, { status, headers: out })
}
export default { fetch(request) { return serve(request) } }
