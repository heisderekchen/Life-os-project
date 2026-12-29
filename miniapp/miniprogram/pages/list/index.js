const {find,web}=require('../../lib/catalog')
const api=require('../../lib/api')
const {progress,format,validId,statusLabel}=require('../../lib/task')
function fresh(){
  const [date,time]=format(Date.now()+3600000).split(' ')
  return {openNote:'',noteText:'',editing:false,title:'',content:'',date,time,warning:''}
}
Page({
  data:{...fresh(),items:[],loading:false,saving:false,filter:'all',error:'',truncated:false,connected:false},
  onLoad({id}){
    this.mod=find(id)
    if(!this.mod||!this.mod.native){this.mod=null;return}
    const timed=['reminders','calendar'].includes(id)
    this.setData({mod:this.mod,timed,canComplete:['tasks','reminders'].includes(id)})
    wx.setNavigationBarTitle({title:this.mod.name})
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
    this.pending=null
    this.version=(this.version||0)+1
    this.rows=[]
    this.setData({...fresh(),items:[],loading:false,error:'',saving:false,truncated:false})
  },
  async refresh(){
    const version=this.version=(this.version||0)+1
    if(!this.mod) return this.setData({error:'入口无效'})
    this.rows=[]
    if(!api.connected()) return this.setData({connected:false,items:[],error:'请连接工作台后查看'})
    this.setData({openNote:'',noteText:'',items:[],truncated:false,loading:true,error:'',warning:'',connected:true})
    try{
      const result=await api.call('list',{module:this.mod.id})
      if(version!==this.version||!this.visible) return
      this.rows=result.items.map(row=>({
        id:row.id,title:row.title||'未命名'+this.mod.name,detail:row.detail||'',
        when:format(row.startDate||row.date),done:!!row.completed||row.status==='done',
        previous:row.status||'',canChange:this.mod.id!=='tasks'||progress.some(option=>option.id===row.status),
        status:statusLabel(row.status)
      }))
      this.setData({truncated:!!result.truncated})
      this.showRows(this.data.filter)
    }catch(e){
      if(version===this.version){
        this.rows=[]
        this.setData({items:[],error:e.message,connected:api.connected()})
      }
    }finally{if(version===this.version) this.setData({loading:false})}
  },
  task(e){
    if(!this.visible||this.mod.id!=='tasks'||this.data.saving||this.data.loading)return
    const id=e.currentTarget.dataset.id
    if(validId(id) && this.data.items.some(row=>row.id===id))
      wx.navigateTo({url:'/pages/task/index?id='+id})
  },
  async note(e){
    const row=this.data.items[e.currentTarget.dataset.index]
    if(!row||this.mod.id!=='notes')return
    const version=this.version
    const open=this.data.openNote===row.id?'':row.id
    this.setData({openNote:open,noteText:open?'正在读取…':''})
    if(!open)return
    try{
      const result=await api.call('readNote',{id:open})
      if(this.visible&&version===this.version&&open===this.data.openNote){
        this.setData({noteText:(result.text||'暂无文字内容')+(result.truncated?'\n请在网页版查看剩余正文':'')})
      }
    }catch(e){
      if(this.visible&&version===this.version&&open===this.data.openNote){
        if(!api.connected()){this.rows=[];this.setData({...fresh(),items:[],connected:false,error:e.message})}
        else this.setData({noteText:e.message})
      }
    }
  },
  showRows(filter){
    const items=(this.rows||[]).filter(row=>filter==='all'||row.done===(filter==='done'))
    this.setData({items,filter})
  },
  filter(e){this.showRows(e.currentTarget.dataset.filter)},
  full(){web(this.mod?this.mod.id:'home')},
  connect(){wx.navigateTo({url:'/pages/connect/index'})},
  edit(){if(!this.data.saving) this.setData({...fresh(),editing:!this.data.editing})},
  change(e){
    const key=e.currentTarget.dataset.key
    if(['title','content','date','time'].includes(key))this.setData({[key]:e.detail.value,warning:''})
  },
  create(){
    const {title,content,timed,date,time}=this.data
    if(!this.mod.create||!title.trim())return this.setData({warning:'请填写名称'})
    const payload={title:title.trim()}
    if(this.mod.id==='notes') payload.content=content
    if(timed){
      const [y,m,d]=date.split('-').map(Number)
      const [h,i]=time.split(':').map(Number)
      const when=new Date(y,m-1,d,h,i)
      if(!Number.isFinite(+when))return this.setData({warning:'请选择日期和时间'})
      payload.startDate=when.toISOString()
    }
    return this.save('create',payload)
  },
  toggle(e){
    const row=this.data.items[e.currentTarget.dataset.index]
    if(!row||!row.canChange||this.data.saving||!this.data.canComplete)return
    const version=this.version
    this.setData({saving:true})
    wx.showModal({title:row.done?'重新打开这条记录？':'标记为已完成？',content:row.title,confirmColor:'#155946',
      success:r=>{
        if(version!==this.version)return
        this.setData({saving:false})
        if(!r.confirm)return
        const change={id:row.id,done:!row.done}
        if(this.mod.id==='tasks')change.previous=row.previous
        return this.save('complete',change)
      },fail:()=>{if(this.version===version)this.setData({saving:false})}})
  },
  async save(action,data){
    if(this.data.saving||!this.visible)return
    const version=this.version
    const pending={}
    this.pending=pending
    this.setData({saving:true,warning:''})
    try{
      const ack=await api.call(action,{module:this.mod.id,...data})
      if(ack.ok!==true)throw new Error('未确认保存，请刷新核对')
      if(!this.visible||version!==this.version)return
      this.setData({...fresh(),filter:action==='create'?'all':this.data.filter})
      wx.showToast({title:'已保存'})
      await this.refresh()
    }catch(e){
      if(this.visible&&version===this.version){
        if(!api.connected()){ this.rows=[];this.setData({...fresh(),items:[],connected:false}) }
        this.setData({warning:e.message})
      }
    }finally{if(this.visible&&this.pending===pending)this.setData({saving:false})}
  }
})
