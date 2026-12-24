import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';

test('promotion execution forward migration matches bootstrap and leaves in-flight commands intact',()=>{
    const read=f=>readFileSync(new URL('../'+f,import.meta.url),'utf8');
    const sql=read('d1-migrations/0130_promotion_execution.sql');
    const check=read('d1-migrations/0131_promotion_execution_readiness.sql');
    const schemas=['schema.sql','d1-migrations/0126_promotion_control.sql'].map(file=>{
        const db=new DatabaseSync(':memory:');
        db.exec(read(file));
        db.exec("INSERT INTO promotion_commands VALUES('p','2026-12-23','fast','已暂停',-1,'scheduler','a',1,2,NULL,'running')");
        if(file!=='schema.sql'){assert.throws(()=>db.exec(check));db.exec(sql)}
        db.exec(check);
        const tables=db.prepare("SELECT sql FROM sqlite_master WHERE name IN ('promotion_execution','promotion_device') ORDER BY name").all();
        assert.equal(db.prepare('SELECT state FROM promotion_commands').get().state,'running');
        db.close();
        return tables;
    });
    assert.deepEqual(schemas[0],schemas[1]);
});
