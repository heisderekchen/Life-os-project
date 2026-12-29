const api=require('../../lib/api')
const {progress,validId,format,statusLabel}=require('../../lib/task')
const priority={urgent:'紧急',high:'高',medium:'中',low:'低'}
Page({
  data:{task:null,error:'',loading:false,saving:false,connected:false,progress},
  onLoad({id}){
    this.id=validId(id)?id:''
    this.version=0
    wx.setNavigationBarTitle({title:'任务详情'})
  },
  onShow(){
    wx.hideShareMenu()
    this.visible=true
    return this.refresh()
  },
  onHide(){this.clear()},
  onUnload(){this.clear()},
  clear(){
    this.visible=false
    this.version++
    this.setData({task:null,error:'',loading:false,saving:false})
  },
  connect(){wx.navigateTo({url:'/pages/connect/index'})},
  async refresh(){
    if(!this.visible || this.data.saving)return
    const version=++this.version
    this.setData({task:null,connected:api.connected(),error:'',loading:true})
    try{
      if(!this.id) throw new Error('任务编号无效')
      const row=await api.call('readTask',{module:'tasks',id:this.id})
      if(version!==this.version)return
      if(row.id!==this.id || !row.title || !row.status)throw new Error('任务信息不完整，请刷新')
      this.setData({task:{
        id:this.id,title:row.title,description:row.description||'',truncated:!!row.truncated,
        project:row.project||'',due:format(row.dueDate),completed:format(row.completedAt),
        priority:Object.prototype.hasOwnProperty.call(priority,row.priority)?priority[row.priority]:'未设置',
        status:row.status,label:statusLabel(row.status),
        writable:progress.some(option=>option.id===row.status)
      }})
      return row.status
    }catch(e){
      if(version===this.version)this.setData({task:null,error:e.message,connected:api.connected()})
    }finally{
      if(version===this.version)this.setData({loading:false})
    }
  },
  changeStatus(e){
    const task=this.data.task
    const target=progress.find(option=>option.id===e.currentTarget.dataset.status)
    if(!this.visible||this.data.saving||!task||!task.writable||!target||target.id===task.status)return
    const version=this.version
    this.setData({saving:true,error:''})
    wx.showModal({
      title:'改为「'+target.label+'」？',content:task.title,confirmColor:'#155946',
      success:r=>{
        if(version!==this.version)return
        if(!r.confirm)return this.setData({saving:false})
        return this.update(task,target.id,version)
      },
      fail:()=>{if(version===this.version)this.setData({saving:false})}
    })
  },
  async update(task,status,version){
    try{
      const ack=await api.call('setTaskStatus',{module:'tasks',id:task.id,previous:task.status,status})
      if(version!==this.version)return
      if(ack.ok!==true) throw new Error('未确认保存，请刷新核对')
    }catch(e){
      if(version===this.version)this.setData({task:null,error:e.message,connected:api.connected(),saving:false})
      return
    }
    this.setData({saving:false})
    const actual=await this.refresh()
    if(version+1!==this.version)return
    if(actual===status)wx.showToast({title:'状态已更新'})
    else if(actual)this.setData({error:'状态已变化，已显示工作台最新结果'})
    else if(this.data.connected)this.setData({error:'状态已提交，暂时无法核对，请刷新'})
  }
})
