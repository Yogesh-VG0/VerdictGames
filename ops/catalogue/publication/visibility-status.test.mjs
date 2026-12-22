import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { randomUUID, createHash } from 'node:crypto';
import { visibilityStatus } from '../edge/visibility-status.mjs';

test('database reservations fence a Vercel read without a signed application lease', async () => {
  const db=new DatabaseSync(':memory:');
  try {
    for(const file of ['withdrawal-ledger','source-mutation-barrier']) {
      db.exec(readFileSync(new URL('../database/'+file+'.sql',import.meta.url),'utf8'));
    }
    let reads=0;
    const key='b'.repeat(64);
    const env={VERDICT_VISIBILITY_ACCESS:key,VISIBILITY:{withSession(mode) {
      assert.equal(mode,'first-primary');
      return this;
    },prepare(query) {
      reads++;
      return {first:()=>db.prepare(query).get()};
    }}};
    const call=(token=key)=>visibilityStatus(new Request('https://fixture.invalid/internal/visibility',{
      method:'POST',headers:{authorization:'Bearer '+token,'X-Visibility-Challenge':randomUUID()}}),env);
    assert.equal((await call('0'.repeat(64))).status,404);
    assert.equal(reads,0);
    const initial=await call();
    assert.equal(initial.status,204);
    assert.equal(initial.headers.get('x-visibility-epoch'),'0');
    db.exec("INSERT INTO visibility_command VALUES ('c','g','a','slug','withdraw',1,NULL)");
    assert.equal((await call()).status,404);
    db.exec("UPDATE visibility_command SET source_revision=2 WHERE command_id='c'");
    const settled=await call();
    assert.equal(settled.headers.get('x-visibility-epoch'),'1');
    assert.equal(settled.headers.get('x-visibility-exclusions'),createHash('sha256').update('["g"]').digest('hex'));
    db.exec("INSERT INTO source_mutation_barrier(command_id,intent_sha256) VALUES ('m',lower(hex(randomblob(32))))");
    assert.equal((await call()).status,404);
    db.exec("DROP TABLE visibility_epoch");
    assert.equal((await call()).status,404);
  } finally { db.close(); }
});
