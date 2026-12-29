const {groups,find,web}=require('../../lib/catalog')
const api=require('../../lib/api')
Page({
  data:{groups,query:'',connected:false,date:''},
  onShow(){
    wx.hideShareMenu()
    const d=new Date()
    this.setData({connected:api.connected(),date:(d.getMonth()+1)+' 月 '+d.getDate()+' 日   星期'+'日一二三四五六'[d.getDay()]})
  },
  search(e){
    const query=e.detail.value.trim().toLowerCase()
    this.setData({query,groups:groups.map(g=>({title:g.title,items:g.items.filter(x=>
      (x.name+x.detail+x.id).toLowerCase().includes(query))})).filter(g=>g.items.length)})
  },
  open(e){
    const id=e.currentTarget.dataset.id
    if (find(id) && find(id).native) return wx.navigateTo({url:'/pages/list/index?id='+id})
    web(id)
  },
  connect(){ wx.navigateTo({url:'/pages/connect/index'}) }
})
