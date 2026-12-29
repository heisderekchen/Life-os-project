import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:net'
import { request } from 'node:http'
import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { serve } from './worker.mjs'

const site = 'https://heisderek.com'
const source = 'https://happyspa.studio'
test('route limits, HTTPS, same-origin, cookie filtering and redirect', async () => {
  for (const path of ['/fashion-other/', '/internal/health', '/tennislab/', '//other.test/', '/foo']) {
    assert.equal((await serve(new Request(site+path), null)).status, 404)
  }
  assert.equal((await serve(new Request('http://heisderek.com/workbench/?p=2'))).headers.get('location'),site+'/workbench/?p=2')
  for (const origin of [source,'null','https://other.test',undefined]) {
    assert.equal((await serve(new Request(site+'/api/platform/login',{method:'POST',headers:origin?{origin}:{}}), null)).status,403)
  }
  const req = new Request(site+'/workbench/?p=2',{headers:{cookie:'other=1; happyspa_personal_workbench=fixture', 'x-forwarded-host':'other.test','x-myos-entry-host':'happyspa.studio'}})
  let observed
  const res = await serve(req,async (url,init)=>{
    observed={url,init}
    return new Response(null,{status:303,headers:{location:source+'/workspaces/?x=1','cache-control':'public'}})
  })
  assert.equal(observed.url,source+'/workbench/?p=2')
  assert.equal(observed.init.headers.get('cookie'),'happyspa_personal_workbench=fixture')
  assert.equal(observed.init.headers.has('x-forwarded-host'),false)
  assert.equal(observed.init.headers.get('x-myos-entry-host'),'heisderek.com')
  assert.equal(observed.init.redirect,'manual')
  assert.equal(res.headers.get('location'),site+'/workspaces/?x=1')
  assert.match(res.headers.get('cache-control'),/no-store/)
})

async function freePort(){
  const s=createServer()
  await new Promise(resolve=>s.listen(0,'127.0.0.1',resolve))
  const port=s.address().port
  await new Promise(resolve=>s.close(resolve))
  return String(port)
}
async function startGateway(t,publicOrigin){
  const dir=mkdtempSync(join(tmpdir(),'myos-domain-'))
  const port=await freePort()
  const base='http://127.0.0.1:'+port
  const setupKey=Buffer.alloc(32,9).toString('base64url')
  const password='fixture-only-password'
  writeFileSync(join(dir,'server.js'),"require('node:http').createServer((req,res)=>res.end('test Next '+req.url)).listen(+process.env.PORT,'127.0.0.1')")
  const child=spawn(process.execPath,[join(import.meta.dirname,'../standalone/server.mjs')],{
    stdio:'inherit',cwd:dir,env:{PATH:process.env.PATH,HOME:dir,ENVIRONMENT:'production',
      DATABASE_URL:'file:'+join(dir,'local.db'),AUTH_SECRET:'test-only-auth-secret',
      PERSONAL_WORKBENCH_ENTRY_KEY:'test-only-entry-key',PERSONAL_WORKBENCH_OWNER_SETUP_ENABLED:'true',
      PERSONAL_WORKBENCH_OWNER_SETUP_GRANT:'v2.production.'+(Math.floor(Date.now()/1000)+1200)+'.'+setupKey,
      GATEWAY_PORT:port,NEXT_PORT:await freePort(),NEXT_ROOT:dir,LIFEOS_LISTEN_HOST:'127.0.0.1',
      LIFEOS_PUBLIC_ORIGIN:publicOrigin ?? base.replace('http:','https:'),TRUSTED_PROXY_IP:'127.0.0.1',LIFEOS_RECURRENCE_ENABLED:'false'}
  })
  t.after(async()=>{child.kill();await delay(200);rmSync(dir,{recursive:true,force:true})})
  for(let n=0;n<80;n++){
    if(child.exitCode!==null) throw Error('myOS startup failed')
    try{if((await fetch(base+'/internal/health')).ok)break}catch{}
    await delay(100)
  }
  return {base,setupKey,password}
}

test('only the HappySpa login page links its sponsor ICP number to MIIT', async t=>{
  const {base}=await startGateway(t,source)
  const proxyHeaders={'x-forwarded-host':'happyspa.studio'}
  for(const path of ['/','/workbench/']){
    const direct=await fetch(base+path,{headers:proxyHeaders})
    assert.equal(direct.status,200)
    const html=await direct.text()
    assert.equal(html.match(/粤ICP备/g)?.length,1)
    assert.ok(html.includes('<footer><a href="https://beian.miit.gov.cn/" target="_blank" rel="noopener noreferrer">粤ICP备2026100166号</a></footer>'))
    const parallel=await serve(new Request(site+path),(_url,{headers})=>{
      headers.set('x-forwarded-host','happyspa.studio')
      return fetch(base+path,{headers})
    })
    assert.equal(parallel.status,200)
    assert.doesNotMatch(await parallel.text(),/粤ICP备|beian[.]miit[.]gov[.]cn/)
  }
  const explicitPort=await fetch(base+'/',{headers:{'x-forwarded-host':'HappySpa.studio:443, proxy.local'}})
  assert.match(await explicitPort.text(),/粤ICP备2026100166号/)
  const alternate=await fetch(base+'/',{headers:{'x-forwarded-host':'heisderek.com'}})
  assert.doesNotMatch(await alternate.text(),/粤ICP备/)
})

test('HappySpa workbench aliases never redirect to each other across login changes', async t=>{
  const {base}=await startGateway(t,source)
  const headers={'x-forwarded-host':'happyspa.studio'}
  const get=(path,extra={})=>fetch(base+path,{headers:{...headers,...extra},redirect:'manual'})
  for(const path of ['/workbench','/workbench/']){
    const login=await get(path)
    assert.equal(login.status,200)
    assert.match(login.headers.get('cache-control'),/no-store/)
    assert.match(await login.text(),/粤ICP备2026100166号/)
  }
  for(const path of ['/admin/','/workspace/demo/','/workspaces/']){
    const redirect=await get(path)
    assert.equal(redirect.status,307)
    assert.equal(redirect.headers.get('location'),'/')
    assert.match(redirect.headers.get('cache-control'),/no-store/)
  }
  // Use a loopback HTTP request so the gateway sees its configured Host.
  const cookie=await new Promise((resolve,reject)=>{
    const req=request(base+'/api/personal-workbench/entry',{method:'POST',headers:{
      host:'happyspa.studio',origin:source,'x-forwarded-proto':'https','content-type':'application/json',
    }},res=>{
      res.resume()
      if(res.statusCode!==204) return reject(new Error('Fixture login failed: '+res.statusCode))
      resolve(res.headers['set-cookie']?.[0].split(';')[0])
    })
    req.on('error',reject)
    req.end(JSON.stringify({key:'test-only-entry-key'}))
  })
  assert.ok(cookie)
  const home=await get('/',{cookie})
  assert.equal(home.status,307)
  assert.equal(home.headers.get('location'),'/workbench')
  assert.match(home.headers.get('cache-control'),/no-store/)
  for(const path of ['/workbench','/workbench/']){
    const page=await get(path+'?view=tasks&filter=a%2Fb',{cookie})
    assert.equal(page.status,200)
    assert.match(page.headers.get('cache-control'),/no-store/)
    assert.equal(await page.text(),'test Next /workbench?view=tasks&filter=a%2Fb')
    assert.equal((await get(path,{cookie:'happyspa_personal_workbench=expired'})).status,200)
  }
  const parallel=(path,init)=>serve(new Request(site+path,init),(_url,opts)=>
    get(path,Object.fromEntries(opts.headers)))
  for(const [path,init] of [['/workbench',{}],['/',{headers:{cookie}}]]){
    const redirect=await parallel(path,init)
    assert.equal(redirect.status,307)
    assert.equal(redirect.headers.get('location'),site+'/workbench/')
    assert.equal(redirect.headers.get('cache-control'),'private, no-store')
  }
  assert.equal(await (await parallel('/workbench/',{headers:{cookie}})).text(),'test Next /workbench/')
})

test('standalone myOS SQLite login, private state and session revocation',async t=>{
  const {base,setupKey,password}=await startGateway(t)
  const call=(path,init)=>serve(new Request(site+path,init), (url,opts)=>{
    if(new URL(url).origin!==source) throw Error('wrong upstream')
    opts.headers.set('x-forwarded-proto','https')
    if(opts.headers.get('origin')===source)opts.headers.set('origin',base.replace('http:','https:'))
    return fetch(base+url.slice(source.length),{...opts,duplex:'half'})
  })
  const json={origin:site,'content-type':'application/json'}
  assert.equal((await call('/api/personal-workbench/owner-credential',{method:'POST',headers:json,body:JSON.stringify({setupKey,password,confirmPassword:password})})).status,204)
  const login=await call('/api/platform/login',{method:'POST',headers:{origin:site},body:new URLSearchParams({username:'heisderek',password})})
  assert.equal(login.status,303)
  assert.equal(login.headers.get('location'),site+'/')
  const session=login.headers.get('set-cookie')
  assert.match(session,/HttpOnly; Secure; SameSite=Strict/)
  assert.doesNotMatch(session,/Domain=/i)
  const headers={cookie:session.split(';')[0]}
  assert.equal((await call('/',{headers})).headers.get('location'),site+'/workbench/')
  for(const path of ['/workbench/','/workbench/api/app-state','/api/platform/session','/workspaces/','/admin/'])assert.equal((await call(path,{headers})).status,200,path)
  const widget='/workbench/api/promotion/widget/'
  const link=await call(widget+'link',{method:'POST',headers:{...headers,...json},body:'{}'})
  assert.equal(link.status,200)
  const {token}=await link.json()
  const mobile=action=>call(widget+action,{method:'POST',headers:{authorization:'Widget '+token,'content-type':'application/json'},body:'{}'})
  assert.equal((await mobile('snapshot')).status,200)
  assert.equal((await mobile('revoke')).status,200)
  assert.equal((await mobile('snapshot')).status,403)
  assert.equal((await call('/api/platform/logout',{method:'POST',headers:{...headers,...json}})).status,204)
  assert.equal((await call('/api/platform/session',{headers})).status,401)
})

test('a gateway failure can retry once for a read, never a write or stream',async()=>{
  for(const [path, init, expected] of [
    ['/',{},2],['/workbench/api/app-state',{},2],
    ['/workbench/api/promotion?watchAfter=12',{},1],
    ['/workbench/',{headers:{accept:'text/event-stream'}},1],
    ['/api/platform/login',{method:'POST',headers:{origin:site},body:'fixture'},1]
  ]){
    let count=0
    const r=await serve(new Request(site+path,init),async()=>new Response('',{status:++count===1?520:200}))
    assert.equal(count,expected)
    assert.equal(r.status,expected===1?520:200)
  }
  const r=await serve(new Request(site),async()=>Response.redirect(source+'/workbench/',308))
  assert.equal(r.status,307)
  assert.equal(r.headers.get('location'),site+'/workbench/')
})

test('only immutable, versioned Next static assets may be reused by this browser', async () => {
  const root = '/workbench/_next/static/'
  const js = root + 'chunks/269lutlui0fno.js'
  const scriptType = 'application/javascript; charset=UTF-8'
  async function policy(path, type = scriptType, extra = {}, status = 200, method = 'GET') {
    const res = await serve(new Request(site+path, { method }), async (url, options) => {
      assert.equal(options.cache, 'no-store')
      return new Response(null, {status, headers: {
        'content-type': type, 'cache-control': 'public, max-age=31536000, immutable', ...extra,
      }})
    })
    return res.headers.get('cache-control')
  }
  for (const args of [
    [js], [root+'chunks/turbopack-440dz7s23lvmi.js','text/javascript'],
    [root+'chunks/44jwi2xe8lp33.css','text/css'],
    [root+'media/caa3a2e1cccd8315-s.p.0wgildi0cnwt9.woff2','font/woff2'],
  ]) assert.equal(await policy(...args), 'private, max-age=31536000, immutable')
  for (const args of [
    ['/'], ['/workbench'], ['/workbench/api/app-state'], ['/api/platform/session'],
    ['/api/platform/login'], ['/workbench/api/269lutlui0fno.js'], [js+'?user=abc'],
    [root+'chunks/app.js'], [js,'text/html'], [js,'application/json'], [js,'text/css'],
    [js,scriptType,{'set-cookie':'session=fixture'}], [js,scriptType,{'cache-control':'private, immutable'}],
    [js,scriptType,{'cache-control':'no-store'}], [js,scriptType,{'cache-control':'public'}],
    [js,scriptType,{},404], [js,scriptType,{},206], [js,scriptType,{},200,'HEAD'],
  ]) assert.equal(await policy(...args), 'private, no-store', args[0])
})

test('narrow native exceptions and isolated cookie paths',async()=>{
  const post=(path,authorization,extra={})=>serve(new Request(site+path,{method:'POST',headers:{
    'content-type':'application/json',...(authorization?{authorization}:{}),...extra},body:'{}'}),()=>new Response('ok'))
  const bearer='Bearer '+'b'.repeat(64)
  for(const [path,auth] of [
    ['/workbench/mini-api/pair',''],['/workbench/mini-api/setTaskStatus',bearer],
    ['/workbench/api/promotion/widget/watch','Widget '+'d'.repeat(43)],
    ['/workbench/api/promotion/widget/delivery','Delivery '+'c'.repeat(64)],
    ['/workbench/api/promotion/sync?task=control-pulse',bearer],['/workbench/api/happyspa-bench/outbox',bearer]
  ]){
    assert.equal((await post(path,auth)).status,200)
    for(const extra of [{origin:'https://other.test'},{cookie:'abc=1'},{'content-type':'text/plain'}])
      assert.equal((await post(path,auth,extra)).status,403)
  }
  for(const path of ['/workbench/api/promotion/widget/link','/workbench/api/promotion/widget/configure','/workbench/mini-connect','/admin/'])
    assert.equal((await post(path,bearer)).status,403)
  const feed='/tennislab/'+'x'.repeat(43)+'/latest.json'
  for(const [path,expected] of [['/fashion/','shoe_session=1'],['/fashion-admin/','happyspa_personal_workbench=2'],[feed,null]]){
    const res=await serve(new Request(site+path,{headers:{cookie:'shoe_session=1; happyspa_personal_workbench=2'}}),(_,opts)=>{
      assert.equal(opts.headers.get('cookie'),expected)
      return new Response('ok')
    })
    assert.equal(res.status,200)
    assert.match(res.headers.get('cache-control'),/no-store/)
  }
  assert.equal((await serve(new Request(site+feed+'?a'),null)).status,404)
})

test('transient TLS failures retry only safe reads with full certificate validation', async()=>{
  let attempts=0
  const tls=async()=>new Response(null,{status:++attempts===1?525:200})
  assert.equal((await serve(new Request(site+'/fashion/'),tls)).status,200)
  assert.equal(attempts,2)
  attempts=0
  const login=new Request(site+'/api/platform/login',{method:'POST',headers:{origin:site},body:'fixture'})
  assert.equal((await serve(login,tls)).status,525)
  assert.equal(attempts,1)
})
