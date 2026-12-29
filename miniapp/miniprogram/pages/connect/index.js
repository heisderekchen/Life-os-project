const {address}=require('../../lib/catalog')
const api=require('../../lib/api')
Page({
  data:{url:address('connect',true),connected:false,checking:false,ready:false,code:'',busy:false,error:''},
  onShow(){this.visible=true;wx.hideShareMenu();return this.check()},
  onHide(){this.visible=false;this.version=(this.version||0)+1;this.setData({code:'',checking:false,ready:false})},
  onUnload(){this.unloaded=true;this.visible=false;this.version=(this.version||0)+1},
  async check(){
    if(this.data.busy||this.data.checking)return
    const version=this.version=(this.version||0)+1
    const connected=api.connected()
    this.setData({connected,ready:false,checking:!connected,code:'',error:''})
    if(connected)return
    const ready=await api.available().catch(()=>false)
    if(version===this.version)this.setData({checking:false,ready})
  },
  issue(){if(this.data.ready&&!this.data.busy) wx.setClipboardData({data:address('connect',true)})},
  input(e){this.setData({code:e.detail.value.replace(/\D/g,'').slice(0,12),error:''})},
  async pair(){
    if(!this.data.ready||this.data.busy||this.data.code.length!==12) return
    const version=this.version, code=this.data.code
    this.setData({busy:true,code:'',error:''})
    try{
      await api.call('pair',{code})
      if(version!==this.version)return
      this.setData({connected:true})
      wx.navigateBack()
    }catch(e){if(version===this.version)this.setData({error:e.message})}
    finally{this.finish(version)}
  },
  finish(version){
    if(this.unloaded)return
    this.setData({busy:false})
    if(this.visible&&version!==this.version)return this.check()
  },
  disconnect(){
    if(this.data.busy) return
    const version=this.version
    wx.showModal({title:'断开快捷功能？',content:'本机将清除连接，网页版仍保持原登录状态。',confirmText:'断开',success:async r=>{
      if(version!==this.version||!r.confirm||this.data.busy) return
      this.setData({busy:true,error:''})
      let failed=false
      try{await api.disconnect()}catch{failed=true}
      this.finish(version)
      if(version!==this.version)return
      await this.check()
      if(failed&&this.visible)this.setData({error:'本机已断开，服务器未确认。可在网页版退出账号。'})
    }})
  }
})
