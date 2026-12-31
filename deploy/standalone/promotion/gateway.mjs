import { widgetWatch, widgetSnapshot } from './src/widget-watch.mjs'
import { redemptionIdentity, startRedemptions } from './src/redemptions.mjs'
import { DatabaseSync } from 'node:sqlite'
import { chmodSync, readFileSync } from 'node:fs'
import { collectorBinding, controllerBound, multiGranted } from './src/collector.mjs'
import { adapt } from './src/adapter.mjs'
import { dailyOperations, syncOperations } from './src/daily-operations.mjs'
import { json } from './src/app/response.mjs'

export const businessDay=()=>new Date(Date.now()+28800000).toISOString().slice(0,10)
export function openStore(file) {
    const db=new DatabaseSync(file)
    try {
        db.exec('PRAGMA busy_timeout=1500; PRAGMA foreign_keys=ON;')
        const schema=readFileSync(new URL('./schema.sql',import.meta.url),'utf8')
        const previous=db.prepare("SELECT sql FROM sqlite_schema WHERE type='table' AND name='promotion_commands'").get()
        if(previous && !previous.sql.includes('massage_morning') && file!==':memory:'){
            const backup=file+'.pre-multi-'+Date.now()
            db.prepare('VACUUM INTO ?').run(backup)
            chmodSync(backup,0o600)
        }
        db.exec(schema)
        widenChannels(db,schema)
        return db
    } catch(error) {db.close();throw error}
}

const assets=new Map([['','text/html'],['daily-operations.css','text/css'],['daily-operations.js','text/javascript'],['linked-slots.mjs','text/javascript']])
const denied=()=>json({error:'Forbidden'},403)
export function promotionModule(file,base,settings) {
    const watch=widgetWatch()
    let sqlite, adapter
    const page=base+'/promotion/', api=base+'/api/promotion'
    const distinct = token => token && ![settings.PROMOTION_REDEMPTIONS_TOKEN,settings.HAPPYSPA_BENCH_OUTBOX_TOKEN,settings.AUTH_SECRET,
        settings.PERSONAL_WORKBENCH_ENTRY_KEY].includes(token) ? token : undefined
    const env={
        fixedMulti:!!settings.MYOS_PROMOTION_MULTI_ENABLED,
        get PROMOTION_MULTI_ENABLED(){
            return settings.MYOS_PROMOTION_MULTI_ENABLED || (multiGranted(this)?'1':'0')
        },
        fixedController:Boolean(settings.MYOS_PROMOTION_CONTROL_TOKEN),
        fixedCollector:Boolean(settings.MYOS_PROMOTION_SYNC_TOKEN),
        reservedKeys:[settings.AUTH_SECRET, settings.PERSONAL_WORKBENCH_ENTRY_KEY,
            settings.HAPPYSPA_BENCH_OUTBOX_TOKEN, settings.MYOS_PROMOTION_CONTROL_TOKEN, settings.MYOS_PROMOTION_SYNC_TOKEN].filter(Boolean),
        DAILY_OPERATIONS_SYNC_TOKEN:distinct(settings.MYOS_PROMOTION_SYNC_TOKEN),
        PROMOTION_CONTROL_TOKEN:distinct(settings.MYOS_PROMOTION_CONTROL_TOKEN),
        get boundController(){return controllerBound(this)},
        get PROMOTION_SCHEDULE_ENABLED(){
            return this.boundController ? '1' : settings.MYOS_PROMOTION_SCHEDULE_ENABLED
        },
        get DB(){
            if(!sqlite)sqlite=openStore(file)
            return adapter ??= adapt(sqlite)
        }
    }
    const {key:redemptionKey,fingerprint}=redemptionIdentity(file,settings)
    const stopRedemptions=startRedemptions(env,redemptionKey,businessDay)
    if(redemptionKey)env.reservedKeys.push(redemptionKey)
    return {
        matches:path=>path===api+'/redemptions-key'||path.startsWith(page)||path===api||path===api+'/sync'||path===api+'/collector'||path===api+'/controller',
        close:()=>{watch.signal(false);stopRedemptions();sqlite?.close()},
        async handle(request,owner,secure,allowWrite,accountSession=false) {
            const url=new URL(request.url), path=url.pathname
            if(!secure)return denied()
            // Only the public fingerprint of a locally generated high-entropy key.
            // No supplied tokens, data, sync status or writes on this path.
            if(path===api+'/redemptions-key'){
                return fingerprint && request.method==='GET' ? json({sha256:fingerprint}) : denied()
            }
            if(path===api+'/sync'){
                // A session or outbox token cannot substitute for a collector/control credential.
                if(request.headers.has('origin') || request.headers.has('cookie') ||
                    !/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type')||''))return denied()
                const saved=await syncOperations(request,env,businessDay())
                if(saved.ok && !url.searchParams.get('task'))watch.signal()
                return saved
            }
            if(!owner || request.headers.has('authorization'))return denied()
            if(path===api+'/collector'||path===api+'/controller'){
                if(!accountSession || (request.method!=='GET' && !allowWrite)) return denied()
                return collectorBinding(request,env,path===api+'/controller',businessDay())
            }
            if(path===api){
                if(request.method!=='GET' && !allowWrite)return denied()
                if(request.method==='GET' && url.searchParams.has('watchAfter')){
                    const after=url.searchParams.get('watchAfter')
                    if(!/^(0|[1-9]\d{0,14})$/.test(after))return json({error:'Invalid cursor'},400)
                    const midnight=Date.parse(businessDay()+'T00:00:00+08:00')
                    return watch.wait(env.DB,Math.max(midnight-1,Number(after)),request.signal)
                }
                const result=await dailyOperations(request,env,url,businessDay(),owner.username)
                if(request.method==='GET' && !url.searchParams.has('day') && url.searchParams.get('widget')==='1')
                    return widgetSnapshot(result)
                return result
            }
            const asset=path.slice(page.length)
            if(request.method!=='GET'||!assets.has(asset))return json({error:'Not found'},404)
            const data=readFileSync(new URL('./public/'+(asset||'index.html'),import.meta.url))
            return new Response(data,{headers:{
                'content-type':assets.get(asset)+'; charset=utf-8',
                'cache-control':'private, no-store',
                'content-security-policy':"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
            }})
        }
    }
}

// SQLite CHECK constraints require rebuilding the tables. Preserve all command IDs,
// foreign keys, locks and receipts. Run only when opening a two-channel store.
function widenChannels(db,schema){
    const old=db.prepare("SELECT sql FROM sqlite_schema WHERE type='table' AND name='promotion_commands'").get()
    if(old.sql.includes('massage_morning'))return
    db.exec('PRAGMA foreign_keys=OFF; BEGIN IMMEDIATE')
    try{
        db.exec('DROP TRIGGER IF EXISTS promotion_recovery_superseded')
        for(const name of ['promotion_commands','promotion_schedule_runs','promotion_rechecks','promotion_ad_history']){
            const start=schema.indexOf('CREATE TABLE IF NOT EXISTS '+name+' (')
            const ddl=schema.slice(start,schema.indexOf(';',start)+1)
            db.exec(ddl.replace(name,name+'_wide'))
            db.exec('INSERT INTO '+name+'_wide SELECT * FROM '+name+'; DROP TABLE '+name+
                '; ALTER TABLE '+name+'_wide RENAME TO '+name)
        }
        db.exec(schema)
        if(db.prepare('PRAGMA foreign_key_check').get())throw Error('Promotion migration integrity check failed')
        db.exec('COMMIT')
    }catch(error){db.exec('ROLLBACK');throw error}
    finally{db.exec('PRAGMA foreign_keys=ON')}
}
