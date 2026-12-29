import './helpers/device-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {executePause,merchantRow} from '../scripts/promotion-control.mjs';
import {shopDate} from './helpers/harness.mjs';

const fast='<div class="merchant-modal">真的要暂停推广吗？<div>继续推广，获取流量</div><div class="fast-cpc-pause__modal-footer-confirm">仍要暂停</div></div>';
const standard='<div class="merchant-modal">暂停将失去推广带来的客流，确认暂停吗？<div class="merchant-modal__footer"><button>取消</button><button>暂停</button></div></div>';
// Simulate native pointer delivery and delayed rendering, never contact a merchant.
function fixture(channel,markup,opts={}){
    const actions=[],events=[],attempts=[];
    let status='推广中',current,modalPending=false,locked=false,reads=0;
    const job={channel,day:shopDate(),target:'已暂停',scheduled:true,pauseAttempt:1,expiresAt:Date.now()+90000};
    const guard={locked:()=>locked,set:(_,v)=>{locked=v}};
    const page={
        goto(){current?.window.close();current=null;modalPending=false},
        mouse:{move(){}},
        async waitForFunction(fn,scope){
            if(!scope?.target)return;
            if(modalPending){
                current.window.document.body.insertAdjacentHTML('beforeend',markup);
                modalPending=false;
            }
            if(!this.evaluate(fn,scope))throw Error('timeout');
        },
        evaluate(fn,arg){
            if(typeof arg==='string' && fn.toString().includes('getBoundingClientRect'))return {x:1,y:1};
            if(!current){
                assert.equal(fn,merchantRow);
                current=new JSDOM('<body><input checked value="TODAY"><div>'+job.day+'</div><table><tbody><tr data-row-key="'+arg.id+'"><td>'+status+'</td><td>高新园店</td><td>'+arg.name+'</td></tr><tr class="promo-list-expand-row"><td><div class="launch-expanded-row"><button class="edit-btn">暂停</button></div></td></tr></tbody></table></body>',{url:arg.url,runScripts:'outside-only'});
                const w=current.window;
                Object.defineProperty(w.HTMLElement.prototype,'innerText',{get(){return this===w.document.body?job.day:this.textContent}});
                w.HTMLElement.prototype.getClientRects=()=>[{}];
                w.getComputedStyle=()=>({visibility:'visible',pointerEvents:'auto',opacity:'1'});
                w.listeners={};
                w.addEventListener=(type,handler)=>{(w.listeners[type]??=[]).push(handler)};
                w.setTimeout=()=>{};
            }
            const w=current.window;
            if(opts.missingSignal&&arg?.marker&&!arg.target&&!arg.apply)return 'event_missing';
            const script=fn===merchantRow?'(function(){'+fn.toString()+';return merchantRow(argument)})()':'('+fn.toString()+')(argument)';
            w.argument=arg;
            return w.eval(script);
        },
        async click(css){
            const w=current.window;
            const el=w.document.querySelector(css.slice(4));
            assert.ok(el);
            const confirm=el.hasAttribute('data-pause-confirm');
            if(confirm && opts.change)opts.change(w.document,el);
            for(const type of ['pointerdown','mousedown','click']){
                let ok=true;
                const event={type,target:el,isTrusted:true,preventDefault(){ok=false},stopImmediatePropagation(){}};
                for(const handler of w.listeners[type]){handler(event);if(!ok)return}
            }
            actions.push(el.textContent);
            if(!confirm)modalPending=true;
            else{
                el.closest('.merchant-modal').remove();
                if(!opts.staysActive){
                    status='已暂停';
                    w.document.querySelector('td').textContent=status;
                }
            }
        }
    };
    const reader={goto(){reads++},waitForFunction(){},evaluate(){
        if(opts.noRead)return null;
        if(opts.late && reads===2)status='已暂停';
        return {status};
    }};
    return {actions,attempts,events,page,job,locked:()=>locked,
        run:async()=>{
            try{
                return await executePause(page,job,s=>events.push(s),guard,async()=>reader,async attempt=>{
                    attempts.push(attempt);
                    return {valid:!opts.denied,deadline:job.expiresAt};
                });
            }finally{current?.window.close()}
        }};
}
for(const [channel,html,button] of [['fast',fast,'仍要暂停'],['standard',standard,'暂停']]){
    test(channel+' dispatches exactly one matching secondary action, then verifies separately',async()=>{
        const f=fixture(channel,html);
        assert.equal((await f.run()).state,'verified',f.events.join(','));
        assert.deepEqual(f.actions,['暂停',button]);
        assert.ok(f.events.includes('click_dispatched') && f.events.includes('pause_confirm_dispatched'));
        assert.deepEqual(f.attempts,[]);
    });
}
test('no confirmation on another campaign, duplicate, ambiguous or changed modal',async()=>{
    for(const [html,change] of [[standard],[fast+fast],[fast.replace('真的要暂停推广吗','是否恢复')],
        [fast,(_,el)=>{el.textContent='继续推广'}],[fast,doc=>{doc.querySelector('td').textContent='已暂停'}]]){
        const f=fixture('fast',html,{change});
        assert.equal((await f.run()).state,'unknown');
        assert.deepEqual(f.actions,['暂停']);
        assert.deepEqual(f.attempts,[]);
    }
});
test('a live command stops at three attempts and reports a persistent failure',async()=>{
    const f=fixture('fast',fast,{staysActive:true});
    assert.equal((await f.run()).state,'unknown',f.events.join(','));
    assert.deepEqual(f.actions,Array(3).fill(['暂停','仍要暂停']).flat());
    assert.deepEqual(f.attempts,[2,3]);
    assert.ok(f.locked());
    assert.ok(f.events.includes('pause_attempts_exhausted'));
    assert.ok(f.events.includes('pause_attention_required'));
});
test('no replay if readback is missing or authorization fails; accept delayed pause',async()=>{
    for(const option of ['noRead','denied','late']){
        const f=fixture('standard',standard,{staysActive:true,[option]:true});
        assert.equal((await f.run()).state,option==='late'?'verified':'unknown',f.events.join(','));
        assert.deepEqual(f.actions,['暂停','暂停']);
    }
});
test('an unconfirmed click cannot authorize a second action',async()=>{
    const f=fixture('fast',fast,{missingSignal:true});
    assert.equal((await f.run()).state,'unknown');
    assert.deepEqual(f.actions,['暂停']);
    assert.deepEqual(f.attempts,[]);
});
test('never retry a start through the pause runner',async()=>{
    const f=fixture('fast',fast);
    f.job.target='推广中';
    assert.equal((await f.run()).state,'failed');
    assert.deepEqual(f.actions,[]);
});
