import test from 'node:test'
import assert from 'node:assert/strict'
import {JSDOM} from 'jsdom'
import {mkdtempSync, writeFileSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

test('the read-only list locates favorites by heading, never by a guessed position',async t=>{
    const dir=mkdtempSync(join(tmpdir(),'intent-columns-'))
    t.after(()=>rmSync(dir,{recursive:true,force:true}))
    const cfg=join(dir,'fixture.json')
    writeFileSync(cfg,JSON.stringify({store:'1',fast:'2',standard:'3'}))
    const old=process.env.MYOS_PROMOTION_DEVICE_FILE
    process.env.MYOS_PROMOTION_DEVICE_FILE=cfg
    t.after(()=>{
        if(old===undefined)delete process.env.MYOS_PROMOTION_DEVICE_FILE
        else process.env.MYOS_PROMOTION_DEVICE_FILE=old
    })
    const {visiblePlanRows}=await import('../scripts/promotion-reader.mjs')
    const base='状态 门店名称 推广名称 诊断结果 今日预算 出价 曝光(次) 点击(次) 点击均价(元) 花费(元) 查看地址(次) 查看电话(次) 查看团购(次)'.split(' ')
    for(const [extras,values,want] of [
        [['收藏(次)','分享(次)'],['0','9'],'0'],
        [['分享(次)','收藏(次)'],['9','3'],'3'],
        [['分享(次)'],['9'],null],
        [['收藏(次)','收藏(次)'],['1','2'],null],
        [['收藏(次)','分享(次)'],['9'],null]
    ]){
        const cols=base.concat(extras)
        const dom=new JSDOM('<input value="TODAY" checked><table><tr></tr><tr data-row-key="2"></tr></table>')
        const doc=dom.window.document
        doc.body.innerText='2026-01-01'
        const [header,row]=doc.querySelectorAll('tr')
        header.innerText=cols.join(' ')
        for(const name of cols)header.insertCell().innerText=name
        for(const v of base.map((_,i)=>String(i)).concat(values))row.insertCell().innerText=v
        globalThis.document=doc
        try{
            const [r]=visiblePlanRows('2026-01-01')
            assert.equal(r[14],want)
            assert.equal(r[13],'12')
        }finally{delete globalThis.document;dom.window.close()}
    }
})
