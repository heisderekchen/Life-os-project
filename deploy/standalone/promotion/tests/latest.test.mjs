import {channels} from '../src/campaigns.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {latestCommands} from '../src/promotion-schedule.mjs';
import {createApp} from './helpers/harness.mjs';

test('latest command lookup uses a covering index for each channel even across midnight',async()=>{
    const app=await createApp();
    for(const [id,day,channel,ms] of [['old','2026-12-22','fast',1],['a','2026-12-22','standard',2],
        ['b','2026-12-23','fast',3],['c','2026-12-23','fast',4]]){
        app.exec("INSERT INTO promotion_commands VALUES(?,?,?,'已暂停',?,'scheduler','v',?,NULL,NULL,'running')",id,day,channel,ms,ms);
    }
    const stmt=latestCommands(app.env.DB,'2026-12-22');
    assert.deepEqual((await stmt.all()).results.map(r=>r.request_id),['c','a']);
    const plan=app.rows('EXPLAIN QUERY PLAN '+stmt.sql,...channels.flatMap(id=>['2026-12-22',id]));
    assert.equal(plan.filter(r=>r.detail.includes('USING COVERING INDEX idx_promotion_channel_latest')).length,channels.length);
});
