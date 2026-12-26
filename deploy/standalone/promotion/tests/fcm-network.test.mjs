import {test} from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {checkFCMNetwork} from '../fcm-network.mjs'

test('egress tests only fixed endpoints with no credentials or redirects; retain failure stage',async()=>{
    const calls=[]
    const report=await checkFCMNetwork((opts,done)=>{
        const req=new EventEmitter()
        calls.push(opts)
        req.end=()=>{
            const socket=new EventEmitter()
            req.emit('socket',socket)
            const fail=code=>req.emit('error',Object.assign(Error('do not echo'),{code}))
            if(calls.length===1)return fail('EAI_AGAIN')
            socket.emit('lookup',null,calls.length===2?'192.168.2.20':'203.0.113.24')
            if(calls.length===2)return fail('ABORT_ERR')
            socket.emit('connect')
            if(calls.length===3)return fail('ECONNRESET')
            socket.emit('secureConnect')
            done({resume(){},statusCode:302})
        }
        return req
    })
    assert.deepEqual(calls.map(o=>o.hostname),['oauth2.googleapis.com','fcm.googleapis.com','oauth2.googleapis.com','fcm.googleapis.com','api.github.com'])
    assert.ok(calls.every(o=>o.rejectUnauthorized && !o.headers && o.method==='HEAD' && o.port===443 && o.path==='/'))
    assert.deepEqual(report.checks.map(o=>o.stage),['dns','tcp','tls','http','http'])
    assert.equal(report.checks[1].prefix,undefined)
    assert.equal(report.checks[4].prefix,'203.0.113')
    assert.doesNotMatch(JSON.stringify(report),/do not echo|192\.168|203\.0\.113\.24/)
})
