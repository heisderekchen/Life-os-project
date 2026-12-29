const progress = [
  {id:'todo', label:'待处理'},
  {id:'in-progress', label:'进行中'},
  {id:'done', label:'已完成'}
]
const validId = id => typeof id==='string' && /^[a-zA-Z0-9-]{1,80}$/.test(id)
const pad = n => String(n).padStart(2,'0')
function format(value){
  const d=new Date(value)
  return !value||Number.isNaN(+d)?'':d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate())+' '+pad(d.getHours())+':'+pad(d.getMinutes())
}
const labels={in_progress:'进行中',active:'进行中',completed:'已完成',paused:'暂停',cancelled:'已取消',archived:'已归档'}
for(const option of progress) labels[option.id]=option.label
const statusLabel = id => Object.prototype.hasOwnProperty.call(labels,id)?labels[id]:id||''
module.exports={progress,validId,format,statusLabel}
