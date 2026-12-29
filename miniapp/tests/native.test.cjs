const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const path=require('node:path')
const {items,address,origin}=require('../miniprogram/lib/catalog')
const api=require('../miniprogram/lib/api')
const loadPage = name=>{
  let page
  global.Page=options=>{page={...options,setData(o){Object.assign(this.data,o)}}}
  const filename=require.resolve('../miniprogram/pages/'+name+'/index.js')
  delete require.cache[filename]
  require(filename)
  return page
}
const click=(data)=>({currentTarget:{dataset:data}})
test('all website modules are mapped and external links are rejected',()=>{
  const shell=path.join(__dirname,'../../src/components/lifeos/app-shell.tsx')
  const modules=items.filter(row=>!['fashion','workspaces','happyspa-bench'].includes(row.id)).map(row=>row.id)
  assert.equal(new Set(modules).size,16)
  assert.equal(findBench(),true)
  function findBench(){return items.some(x=>x.id==='happyspa-bench'&&x.native)&&address('happyspa-bench',true)===''}
  if(fs.existsSync(shell)){
    const registry=fs.readFileSync(shell,'utf8').split('const moduleComponents:')[1].split('}')[0]
    const keys=Array.from(registry.matchAll(/^\s+'?([a-z-]+)'?: /gm),m=>m[1])
    assert.deepEqual(keys.sort(),modules.sort())
  }
  assert.equal(items.filter(row=>row.native).length,14)
  assert.equal(items.filter(row=>row.create).length,5)
  for(const id of modules) assert.equal(address(id,true),origin+'/workbench/open/'+id)
  for(const key of ['constructor','https://outside.invalid/','../home','javascript:','__proto__'])
    assert.equal(address(key,true),'')
  assert.equal(address('connect',false),'')
})
test('search, pairing, quick create, filter, complete, clear and reauthenticate',async()=>{
  let target='',calls=[],expired=false
  global.wx={hideShareMenu(){},setNavigationBarTitle(){},navigateTo(o){target=o.url},navigateBack(){},showToast(){},
    showModal(o){o.success({confirm:true})},
    request(o){
      assert.ok(o.url.startsWith(origin+'/workbench/mini-api/'))
      assert.ok(!o.url.includes('123456789012'))
      calls.push(o)
      const operation=o.url.split('/').pop()
      if(expired)return o.success({statusCode:401})
      if(operation==='capabilities')return o.success({statusCode:200,data:{version:1}})
      if(operation!=='pair')assert.equal(o.header.Authorization,'Bearer '+'f'.repeat(64))
      o.success({statusCode:200,data:operation==='pair'?{token:'f'.repeat(64)}:
        operation==='list'?{items:[{id:'1',title:'测试',status:'todo'},{id:'2',title:'完成',status:'done'}]}:{ok:true}})
    }}
  const home=loadPage('home')
  home.onShow()
  home.search({detail:{value:'笔记'}})
  assert.equal(home.data.groups[0].items[0].id,'notes')
  home.open(click({id:'tasks'}))
  assert.equal(target,'/pages/list/index?id=tasks')
  const pair=loadPage('connect')
  await pair.onShow()
  pair.input({detail:{value:'1234 5678 9012'}})
  assert.equal(pair.data.code,'123456789012')
  await pair.pair()
  assert.equal(pair.data.code,'')
  assert.equal(api.connected(),true)
  home.open(click({id:'tasks'}))
  assert.equal(target,'/pages/list/index?id=tasks')
  const list=loadPage('list')
  list.onLoad({id:'tasks'})
  list.visible=true
  await list.refresh()
  list.filter(click({filter:'open'}))
  assert.equal(list.data.items.length,1)
  list.toggle(click({index:0}))
  await new Promise(r=>setImmediate(r))
  assert.equal(calls.find(o=>o.url.endsWith('/complete')).data.done,true)
  for(const mod of items.filter(row=>row.create)){
    list.onLoad({id:mod.id})
    list.edit()
    list.change({...click({key:'title'}),detail:{value:'测试'}})
    list.create()
    await new Promise(r=>setImmediate(r))
    const write=calls.filter(o=>o.url.endsWith('/create')).pop().data
    assert.equal(write.module,mod.id)
    if(list.data.timed)assert.ok(Number.isFinite(Date.parse(write.startDate)))
    assert.equal(list.data.title,'')
  }
  list.onHide()
  assert.deepEqual(list.data.items,[])
  expired=true
  await assert.rejects(api.call('list',{module:'tasks'}),/失效/)
  assert.equal(api.connected(),false)
})
test('native entry points, fixed pairing URL and no embedded web renderer',async()=>{
  let copied=''
  global.wx={hideShareMenu(){},setNavigationBarTitle(){},setClipboardData({data}){copied=data},
    request(o){o.success({statusCode:200,data:{version:1}})}}
  const connect=loadPage('connect')
  await connect.onShow()
  connect.issue()
  assert.equal(copied,origin+'/workbench/mini-connect')
  const web=loadPage('web')
  web.onLoad({id:'//outside.invalid'})
  assert.equal(web.data.url,'')
  web.copy()
  assert.equal(copied,origin+'/workbench/mini-connect')
  web.onLoad({id:'settings'})
  web.copy()
  assert.equal(copied,origin+'/workbench/open/settings')
  const pages=require('../miniprogram/app.json').pages
  assert.ok(pages.includes('pages/task/index'))
  for(const page of pages){
    const markup=fs.readFileSync(path.join(__dirname,'../miniprogram',page+'.wxml'),'utf8')
    assert.doesNotMatch(markup,/<web-view\b/)
    const source=loadPage(page.split('/')[1])
    for(const [,handler] of markup.matchAll(/bind\w+="(\w+)"/g))assert.equal(typeof source[handler],'function',page+' '+handler)
  }
})
test('detail rejects bad ids, ignores late reads and prevents duplicate writes',async()=>{
  let reads=0,writes=0,confirm,late,finishWrite
  const row={id:'tag-2',title:'临时验收',description:'只在当前页面',status:'todo',priority:'medium'}
  global.wx={hideShareMenu(){},setNavigationBarTitle(){},showToast(){},showModal(o){confirm=o.success},
    request(o){
      const action=o.url.split('/').pop()
      if(action==='pair')return o.success({statusCode:200,data:{token:'a'.repeat(64)}})
      if(action==='readTask'){
        reads++
        if(reads===1){late=o.success;return}
        if(reads===4)return o.success({statusCode:401})
        return o.success({statusCode:200,data:row})
      }
      assert.equal(action,'setTaskStatus')
      writes++
      finishWrite=()=>{row.status=o.data.status;o.success({statusCode:200,data:{ok:true}})}
    }}
  await api.call('pair',{code:'111111111111'})
  const bad=loadPage('task')
  bad.onLoad({id:'../../notes'})
  await bad.onShow()
  assert.equal(reads,0)
  const page=loadPage('task')
  page.onLoad({id:row.id})
  const pending=page.onShow()
  page.onHide()
  late({statusCode:200,data:row})
  await pending
  assert.equal(page.data.task,null)
  await page.onShow()
  assert.equal(page.data.task.label,'待处理')
  page.changeStatus(click({status:'in-progress'}))
  confirm({confirm:false})
  assert.equal(writes,0)
  page.changeStatus(click({status:'in-progress'}))
  const update=confirm({confirm:true})
  page.changeStatus(click({status:'done'}))
  assert.equal(writes,1)
  finishWrite()
  await update
  assert.equal(page.data.task.label,'进行中')
  await page.refresh()
  assert.equal(page.data.task,null)
  assert.equal(page.data.connected,false)
  assert.match(page.data.error,/登录已失效/)
})
test('failed or conflicting writes never claim completion',async()=>{
  let response=409,toasts=0
  global.wx={hideShareMenu(){},setNavigationBarTitle(){},showToast(){toasts++},
    request(o){
      const action=o.url.split('/').pop()
      if(action==='pair')return o.success({statusCode:200,data:{token:'b'.repeat(64)}})
      if(action==='readTask')return o.success({statusCode:200,data:{id:'abc',title:'演示任务',status:'todo'}})
      if(!response)return o.fail()
      o.success({statusCode:response,data:{ok:true}})
    }}
  await api.call('pair',{code:'222222222222'})
  const page=loadPage('task')
  page.onLoad({id:'abc'})
  for(const [status,expected] of [[409,/状态已变化/],[0,/核对是否保存/],[200,/最新结果/]]){
    response=status
    await page.onShow()
    await page.update(page.data.task,'done',page.version)
    assert.match(page.data.error,expected)
    assert.equal(toasts,0)
  }
  page.onUnload()
  assert.equal(page.data.task,null)
})
test('disconnected trial blocks pairing while unavailable, then recovers on recheck',async()=>{
  await api.disconnect().catch(()=>{})
  const responses=[{statusCode:404,data:{error:'Not found'}},{statusCode:200,data:{version:1,extra:true}},null,{statusCode:200,data:{version:1}}]
  let copies=0,checks=0,other=0
  global.wx={hideShareMenu(){},setClipboardData(){copies++},request(o){
    if(o.url!==origin+'/workbench/mini-api/capabilities'||o.data||o.header){other++;return o.fail()}
    const r=responses[checks++]
    if(r)o.success(r);else o.fail()
  }}
  const c=loadPage('connect')
  for(let i=0;i<3;i++){
    await c.onShow()
    assert.equal(c.data.ready,false)
    assert.equal(c.data.checking,false)
    c.issue()
    c.input({detail:{value:'123456789012'}})
    await c.pair()
  }
  assert.equal(copies,0)
  assert.equal(other,0)
  await c.check()
  assert.equal(c.data.ready,true)
  assert.equal(c.data.code,'')
  assert.equal(checks,4)
  c.issue()
  assert.equal(copies,1)
})

test('pairing settles while hidden and disconnect restores a usable form',async()=>{
  let request,modal,renderedBusy=false
  global.wx={hideShareMenu(){},navigateBack(){assert.fail('hidden page navigated')},
    showModal(o){modal=o},request(o){
      if(o.url.endsWith('/pair'))request=o
      else o.success({statusCode:200,data:{version:1}})
    }}
  await api.disconnect()
  const c=loadPage('connect')
  c.setData=function(o){Object.assign(this.data,o);if('busy' in o)renderedBusy=o.busy}
  await c.onShow()
  c.input({detail:{value:'1234 5678 9012'}})
  const operation=c.pair()
  assert.equal(renderedBusy,true)
  c.onHide()
  request.success({statusCode:200,data:{token:'c'.repeat(64)}})
  await operation
  await c.onShow()
  assert.equal(c.data.connected,true)
  assert.equal(renderedBusy,false)
  c.disconnect()
  await modal.success({confirm:true})
  assert.equal(c.data.connected,false)
  assert.equal(c.data.ready,true)
  assert.equal(renderedBusy,false)
})
