const {origin} = require('./catalog')
let token = '', expiry = 0
function connected() {
  if (Date.now()>=expiry) token=''
  return !!token
}
const root = origin+'/workbench/mini-api/'
function available() {
  return new Promise(resolve=>wx.request({
    url:root+'capabilities', timeout:4500,
    success:r=>resolve(!!(r.statusCode===200 && r.data && r.data.version===1 && Object.keys(r.data).length===1)),
    fail:()=>resolve(false)
  }))
}
function call(action,data={}) {
  const pair=action==='pair'
  if (!pair && !connected()) return Promise.reject(new Error('请重新连接工作台'))
  const credential=token
  const header={'content-type':'application/json'}
  if (!pair) header.Authorization='Bearer '+credential
  return new Promise((resolve,reject)=>wx.request({
    url:root+action,method:'POST',header,data,timeout:12000,
    fail:()=>reject(new Error(['create','complete','setTaskStatus'].includes(action)?'网络异常，先刷新核对是否保存':'连接失败，请检查网络与域名配置')),
    success({statusCode,data:result}) {
      if (credential!==token) return reject(new Error('连接已变更，请重新打开'))
      if (statusCode===401) {
        token=''
        return reject(new Error(pair?'连接码无效或已过期':'登录已失效，请重新连接'))
      }
      if (statusCode===409) return reject(new Error('任务状态已变化，请刷新后再操作'))
      if (statusCode===404 && ['readTask','setTaskStatus'].includes(action)) return reject(new Error('任务不可用，请刷新列表或检查服务版本'))
      if (statusCode===429) return reject(new Error('操作频繁，请稍后再试'))
      if (statusCode!==200 || !result || typeof result!=='object') return reject(new Error('服务暂不可用，请稍后重试'))
      if (pair) {
        if (!/^[a-f0-9]{64}$/.test(result.token||'')) return reject(new Error('无法连接'))
        token=result.token
        expiry=Date.now()+7200000
      }
      resolve(pair?true:result)
    }
  }))
}
async function disconnect() {
  try { if (connected()) await call('disconnect') }
  finally { token=''; expiry=0 }
}
module.exports={available,connected,call,disconnect}
