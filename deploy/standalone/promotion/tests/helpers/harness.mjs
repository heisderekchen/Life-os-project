import {openStore,businessDay as shopDate} from '../../gateway.mjs'
import {adapt} from '../../src/adapter.mjs'
import {dailyOperations,syncOperations} from '../../src/daily-operations.mjs'
export {shopDate}
export function addDays(day,delta){return new Date(Date.parse(day)+86400000*delta).toISOString().slice(0,10)}
export function createApp(opts={}) {
    const sqlite=openStore(':memory:'),DB=adapt(sqlite),prepare=DB.prepare
    DB.reset=()=>{DB.statements=[]}
    DB.reset()
    DB.prepare=sql=>{DB.statements.push(sql);return prepare(sql)}
    const env={DB,...opts.env}
    async function call(method,path,body,{as='admin',bearer,headers={}}={}) {
        const url=new URL(path,'https://fixture.invalid')
        const req=new Request(url,{method,headers:{...headers,...bearer?{authorization:'Bearer '+bearer}:{}},body:JSON.stringify(body)})
        const res=url.pathname.endsWith('/sync') ? await syncOperations(req,env,shopDate()) :
            as==='admin' ? await dailyOperations(req,env,url,shopDate(),'admin') : Response.json({},{status:as==='user'?403:401})
        const text=await res.text()
        return {text,body:JSON.parse(text),status:res.status}
    }
    return {env,get:(path,o)=>call('GET',path,undefined,o),post:(p,b,o)=>call('POST',p,b,o),
        exec:(q,...args)=>sqlite.prepare(q).run(...args),row:(q,...args)=>sqlite.prepare(q).get(...args),
        rows:(q,...args)=>sqlite.prepare(q).all(...args)}
}