// Invoked inside the existing temporary-database, loopback-only gateway suite.
const assert=require('node:assert/strict')
const click=dataset=>({currentTarget:{dataset}})
function page(name){
  let instance
  globalThis.Page=spec=>{instance={...spec,setData(patch){Object.assign(this.data,patch)}}}
  const modulePath=require.resolve('../miniprogram/pages/'+name+'/index.js')
  delete require.cache[modulePath]
  try {require(modulePath)} finally {delete globalThis.Page}
  return instance
}
module.exports=async function taskFlow({base,ownerMiniHeaders,client,code}){
  assert.match(base,/^http:\/\/127\.0\.0\.1:\d+$/)
  const web=async (suffix='',method='GET',body)=>{
    const r=await fetch(base+'/workbench/api/tasks'+suffix,{headers:ownerMiniHeaders,method,body:JSON.stringify(body),redirect:'error'})
    assert.ok(r.ok,'web fixture '+method+' status '+r.status)
    return r.json()
  }
  let url='',pending
  Object.assign(globalThis.wx,{
    hideShareMenu(){},setNavigationBarTitle(){},showToast(){},navigateBack(){},
    navigateTo(o){url=o.url},showModal(o){pending=o.success({confirm:true})}
  })
  const created=await web('','POST',{title:'原生流程验收',description:'验收说明\n第二行',priority:'high',dueDate:'2030-01-01T06:00:00.000Z'})
  const id=created.id
  assert.ok(id)
  const list=page('list'),home=page('home'),connect=page('connect')
  home.onShow()
  home.open(click({id:'tasks'}))
  assert.equal(url,'/pages/list/index?id=tasks')
  list.onLoad({id:'tasks'})
  await list.onShow()
  assert.equal(list.data.connected,false)
  list.connect()
  assert.equal(url,'/pages/connect/index')
  list.onHide()
  await connect.onShow()
  assert.equal(connect.data.ready,true)
  connect.input({detail:{value:code}})
  await connect.pair()
  assert.equal(connect.data.connected,true)
  await list.onShow()
  const found=list.data.items.find(t=>t.id===id)
  assert.equal(found.title,created.title)
  assert.equal(found.status,'待处理')
  assert.equal(found.description,undefined)
  list.task(click({id}))
  assert.equal(url,'/pages/task/index?id='+id)
  list.onHide()
  const detail=page('task')
  detail.onLoad({id})
  await detail.onShow()
  assert.equal(detail.data.task.description,created.description)
  assert.equal(detail.data.task.priority,'高')
  assert.ok(detail.data.task.due)
  for(const status of ['in-progress','done','todo']){
    pending=null
    detail.changeStatus(click({status}))
    assert.ok(pending)
    await pending
    assert.equal(detail.data.task?.status,status,detail.data.error)
    assert.equal(!!detail.data.task.completed,status==='done')
    const current=await web('/'+id)
    assert.equal(current.id,id)
    assert.equal(current.status,status)
    assert.equal(current.description,created.description)
  }
  await web('/'+id,'PATCH',{status:'done'})
  detail.changeStatus(click({status:'in-progress'}))
  await pending
  assert.match(detail.data.error,/状态已变化/)
  assert.equal((await web('/'+id)).status,'done')
  await detail.refresh()
  assert.equal(detail.data.task.status,'done')
  detail.onHide()
  assert.equal(detail.data.task,null)
  await list.onShow()
  assert.ok(list.data.items.some(t=>t.id===id&&t.done))
  const index=list.data.items.findIndex(t=>t.id===id)
  await web('/'+id,'PATCH',{status:'in-progress'})
  list.toggle(click({index}))
  await pending
  assert.match(list.data.warning,/状态已变化/)
  assert.equal((await web('/'+id)).status,'in-progress')
  await list.refresh()
  list.toggle(click({index:list.data.items.findIndex(t=>t.id===id)}))
  await pending
  assert.equal((await web('/'+id)).status,'done')
  await web('/'+id,'PATCH',{archived:true})
  await assert.rejects(client.call('readTask',{module:'tasks',id}),/不可用/)
  await assert.rejects(client.call('setTaskStatus',{module:'tasks',id,status:'todo',previous:'done'}),/不可用/)
  await assert.rejects(client.call('complete',{module:'tasks',id,done:false}))
  assert.equal((await web('/'+id)).status,'done')
  console.log('Native pages: pairing, list, detail, same-id bidirectional status, conflict and archive checks OK')
}
