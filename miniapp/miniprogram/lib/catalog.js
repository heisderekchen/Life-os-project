const groups = [
  ['日常工作', [
    ['tasks','任务','待办与进度','任务'], ['projects','项目','项目清单','项目'],
    ['reminders','提醒','按时处理','提醒'], ['calendar','日历','日程安排','日程'],
    ['notes','笔记','随手记录','笔记'], ['dashboard','总览','消息通知']
  ]],
  ['经营与管理', [
    ['happyspa-bench','乐轻松经营','经营快照'], ['finance','财务','账户列表'],
    ['time','时间','时间记录'], ['accounts','账号管理','账号与权限']
  ]],
  ['个人成长', [
    ['goals','目标','目标进度'], ['habits','习惯','日常习惯'], ['fitness','健身','训练计划'],
    ['learning','学习','课程列表'], ['journal','日记','日记索引'], ['myos','我的空间','myOS']
  ]],
  ['平台', [['settings','设置','工作台偏好'],['workspaces','工作空间','切换空间'],['fashion','时尚','时尚工作台']]]
].map(([title, rows])=>({title,items:rows.map(([id,name,detail,create])=>({
  id,name,detail,create:create||'',native:!['settings','accounts','myos','workspaces','fashion'].includes(id)
}))}))
const items = [].concat(...groups.map(g=>g.items))
const find = id => items.find(x=>x.id===id)
const origin = 'https://heisderek.com'
function address(id, ready) {
  if (id==='home') return origin+'/workbench/'
  if (id==='workspaces'||id==='fashion') return origin+'/'+id+'/'
  if (id==='connect') return ready ? origin+'/workbench/mini-connect' : ''
  if (id==='happyspa-bench'||!find(id)) return ''
  return origin+'/workbench/'+(ready?'open/'+id:'')
}
function web(id) {
  if (address(id,true)) wx.navigateTo({url:'/pages/web/index?id='+id})
}
module.exports={groups,items,find,origin,address,web}
