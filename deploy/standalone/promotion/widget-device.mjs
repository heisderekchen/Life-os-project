import { createHash, randomBytes } from 'node:crypto'
import { json } from './src/app/response.mjs'

const day = 86400000
const digest = token => createHash('sha256').update(token).digest('hex')
const denied = () => json({error:'Forbidden'},403)
const validRegistration = value => typeof value === 'string' && /^[A-Za-z0-9_:.~-]{20,4096}$/.test(value)

// The one phone authorized by the owner has only a snapshot capability. It never
// becomes a platform principal and cannot authenticate any workbench action.
export function widgetDevice(db, base, snapshot, sender, now = Date.now) {
    const path = base + '/api/promotion/widget'
    db.exec(`CREATE TABLE IF NOT EXISTS promotion_widget_device (
        singleton INTEGER PRIMARY KEY CHECK(singleton=1), account_id TEXT NOT NULL,
        version INTEGER NOT NULL, digest TEXT NOT NULL, expires INTEGER NOT NULL,
        registration TEXT, last_push INTEGER, last_error TEXT)`)
    const active = db.prepare(`SELECT d.*,a.username FROM promotion_widget_device d
        JOIN platform_accounts a ON a.account_id=d.account_id AND a.session_version=d.version
        WHERE a.enabled=1 AND a.legacy_owner=1 AND d.expires>?`)
    function current(){ return active.get(now()) }
    let running=false, queued=false, closed=false, timer, failures=0
    function resetRetry(){
        clearTimeout(timer)
        timer=null
        failures=0
    }
    function defer(ms){
        if(!closed && !timer) timer=setTimeout(()=>{timer=null; signal()},ms).unref()
    }
    async function deliver(){
        if(closed || !sender || timer)return
        if(running){queued=true;return}
        const target=current()
        if(!target?.registration || target.last_error==='gone')return
        running=true
        const {digest:key,registration}=target
        try{
            let result
            const stillActive=()=>{
                const latest=current()
                return !closed && latest?.digest===key && latest.registration===registration
            }
            try{result=await sender.send(registration,stillActive)}catch{result='retry'}
            if(closed)return
            const latest=current()
            if(latest?.digest!==key || latest.registration!==registration)return
            const success=result==='ok'
            db.prepare(`UPDATE promotion_widget_device SET
                last_error=?,
                last_push=CASE WHEN ? THEN ? ELSE last_push END
                WHERE digest=? AND registration=?`).run(success?null:result,
                    success?1:0,now(),key,registration)
            if(success||result==='gone')failures=0
            else defer(result==='retry'? Math.min(300000,30000*2**Math.min(failures++,4)):300000)
        } catch {
            defer(60000)
        } finally {
            running=false
            if(queued){queued=false;signal()}
        }
    }
    let lastSignal=null, lastRead=null
    function signal(){ lastSignal=now(); void deliver().catch(()=>{}) }
    function status(){
        const row=current()
        return {linked:!!row,registered:!!row?.registration,lastSignal,
            lastRead:row && lastRead?.digest===row.digest?lastRead.time:null,
            lastAccepted:row?.last_push??null,error:row?.last_error??null}
    }
    async function handle(request, principal, secure, sameOrigin){
        const url=new URL(request.url)
        if(!secure || url.search || request.method!=='POST' ||
            !/^application\/json(?:;|$)/i.test(request.headers.get('content-type')||''))return denied()
        const auth=request.headers.get('authorization')
        const operation=url.pathname.slice(path.length)
        if(operation==='/link'){
            if(!sameOrigin || auth!==null || principal?.type!=='account'||!principal.legacyOwner)return denied()
            const token=randomBytes(32).toString('base64url')
            db.prepare(`INSERT OR REPLACE INTO promotion_widget_device
                (singleton,account_id,version,digest,expires) VALUES (1,?,?,?,?)`)
                .run(principal.accountId,principal.sessionVersion,digest(token),now()+45*day)
            resetRetry()
            return json({token})
        }
        if(operation==='/revoke' && sameOrigin && auth===null && principal?.type==='account' && principal.legacyOwner){
            db.prepare('DELETE FROM promotion_widget_device WHERE singleton=1').run()
            return json({ok:true})
        }
        if(request.headers.has('cookie') || request.headers.has('origin'))return denied()
        const token=/^Widget ([A-Za-z0-9_-]{43})$/.exec(auth||'')?.[1]
        const row=current()
        if(!token || !row || row.digest!==digest(token))return denied()
        if(operation==='/revoke'){
            db.prepare('DELETE FROM promotion_widget_device WHERE digest=?').run(row.digest)
            return json({ok:true})
        }
        if(operation!=='/snapshot')return denied()
        const body=await request.json().catch(()=>null)
        if(!body || typeof body!=='object' || Array.isArray(body) ||
            Object.keys(body).some(k=>k!=='registration') ||
            (body.registration!=null&&!validRegistration(body.registration)))return json({error:'Invalid request'},400)
        const expired=row.last_error==='gone' && row.registration===body.registration
        const registration=expired?row.registration:body.registration??null
        if(row.registration!==registration)resetRetry()
        if(row.registration!==registration || row.expires<now()+44*day){
            db.prepare(`UPDATE promotion_widget_device SET expires=?,
                last_error=CASE WHEN registration IS ? THEN last_error ELSE NULL END,
                last_push=CASE WHEN registration IS ? THEN last_push ELSE NULL END,
                registration=? WHERE digest=?`).run(now()+45*day,registration,registration,registration,row.digest)
        }
        // Never forward request parameters, credentials or method to the normal promotion API.
        const result=await snapshot(row.username)
        if(!result.ok)return json({error:'Unavailable'},503)
        const value=await result.json()
        if(current()?.digest!==row.digest)return denied()
        lastRead={digest:row.digest,time:now()}
        const error=row.registration===registration?row.last_error:null
        return json({snapshot:value,android:sender?.android,push:expired?'expired':!sender?'unconfigured':!registration?'unregistered':
            error||sender.ready===false?'delayed':'registered', lastPush:row.registration===registration?row.last_push:null})
    }
    return {matches:p=>p.startsWith(path+'/'), handle, signal, status, attachSender(next){sender??=next},
        close(){closed=true;clearTimeout(timer)}}
}
