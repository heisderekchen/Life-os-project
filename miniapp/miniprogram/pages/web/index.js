// Personal mini programs cannot embed web-view. Only offer fixed, public URLs.
const {find,address}=require('../../lib/catalog')
Page({
  data:{url:'',name:''},
  onLoad({id}){
    const item=find(id)
    this.setData({url:address(id,true),name:item?item.name:'工作台'})
    wx.setNavigationBarTitle({title:'网页版地址'})
  },
  onShow(){wx.hideShareMenu()},
  copy(){if(this.data.url) wx.setClipboardData({data:this.data.url})}
})
