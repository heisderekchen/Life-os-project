// Fixed, unauthenticated HEAD requests. No incoming URLs, request headers,
// cookies, message payloads, redirects or response bodies are forwarded.
import {request} from 'node:https'
import {isIPv4} from 'node:net'

function network(hostname,family,open) {
    return new Promise(resolve=>{
        const start=Date.now()
        const report={hostname,family,stage:'dns'}
        const elapsed=()=>Date.now()-start
        const finish=code=>resolve({...report,code,ms:elapsed()})
        const req=open({hostname,family,port:443,method:'HEAD',path:'/',agent:false,
            rejectUnauthorized:true,signal:AbortSignal.timeout(6000)},res=>{
            res.resume()
            finish(res.statusCode)
        })
        req.once('socket',socket=>{
            socket.once('lookup',(err,address)=>{
                if(err)return
                report.dnsMs=elapsed()
                report.stage='tcp'
                // Public IPv4 routing prefix only. No server IP or local network details.
                if(isIPv4(address)&&!/^(0|10|127|169\.254|192\.168|172\.(1[6-9]|2[0-9]|3[01])|100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7]))\./.test(address))
                    report.prefix=address.split('.').slice(0,3).join('.')
            })
            socket.once('connect',()=>{report.tcpMs=elapsed();report.stage='tls'})
            socket.once('secureConnect',()=>{report.tlsMs=elapsed();report.stage='http'})
        })
        req.once('error',err=>finish(/^[A-Z0-9_]{1,48}$/.test(err.code||'')?err.code:'FAILED'))
        req.end()
    })
}

export async function checkFCMNetwork(open=request) {
    const checks=await Promise.all([
        network('oauth2.googleapis.com',4,open),network('fcm.googleapis.com',4,open),
        network('oauth2.googleapis.com',6,open),network('fcm.googleapis.com',6,open),
        network('api.github.com',4,open)
    ])
    return {checks,proxyEnv:!!(process.env.HTTPS_PROXY||process.env.https_proxy),
        useEnvProxy:process.env.NODE_USE_ENV_PROXY==='1'||process.execArgv.includes('--use-env-proxy')}
}
