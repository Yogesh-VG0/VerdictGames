import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { randomUUID, createHash } from 'node:crypto';
import ledger, { boundVisibilityStatus, visibilityStatus } from '../edge/visibility-status.mjs';

test('private transport checks endpoint, challenge and bearer before opening a primary session',async()=>{
  const endpoint='https://verdictgames-withdrawal-ledger-rehearsal.yogeshvadivel456.workers.dev/internal/visibility';
  const key='c'.repeat(64);
  let reads=0;
  const env={VERDICT_VISIBILITY_ACCESS:key,VISIBILITY:{withSession(mode){
    assert.equal(mode,'first-primary');
    reads++;
    return {prepare:()=>({first:async()=>({epoch:reads,denied:'[]'})})};
  }}};
  const headers={Authorization:'Bearer '+key,'X-Visibility-Challenge':randomUUID()};
  const init={headers,method:'POST',redirect:'manual',signal:new AbortController().signal};
  for (const patch of [
    {method:'GET'},{redirect:'follow'},{body:'payload'},{signal:undefined},{signal:AbortSignal.abort()},
    {headers:{...headers,cookie:'no'}},{headers:{...headers,'X-Visibility-Challenge':'no'}},
    {headers:{...headers,Authorization:'Bearer '+'d'.repeat(64)}},
    {headers:Object.assign(Object.create(headers),{a:1,b:1})},
  ]) assert.equal((await boundVisibilityStatus(endpoint,{...init,...patch},env)).status,404);
  assert.equal((await boundVisibilityStatus(endpoint+'?other',init,env)).status,404);
  assert.equal(reads,0);
  for (const n of [1,2]) {
    const challenge=randomUUID();
    const r=await boundVisibilityStatus(endpoint,{...init,headers:{...headers,'X-Visibility-Challenge':challenge}},env);
    assert.equal(r.status,204);
    assert.equal(r.headers.get('x-visibility-challenge'),challenge);
    assert.equal(r.headers.get('x-visibility-epoch'),String(n));
    assert.equal(r.headers.get('cache-control'),'private, no-store');
  }
  assert.equal(reads,2);
});

test('repeated exclusions never reuse a decision, challenge or epoch', async () => {
  const token = 'a'.repeat(64);
  const url = 'https://verdictgames-withdrawal-ledger-rehearsal.yogeshvadivel456.workers.dev/internal/visibility';
  let reads = 0;
  async function probe(row, expected, endpoint = url) {
    const challenge = randomUUID();
    const before = reads;
    const response = await ledger.fetch(new Request(endpoint, {
      method:'POST', headers:{authorization:'Bearer '+token,'X-Visibility-Challenge':challenge},
    }), {
      VERDICT_VISIBILITY_ACCESS:token,
      VISIBILITY:{withSession(mode) {
        assert.equal(mode,'first-primary');
        return {prepare:()=>({first:async()=>{
          reads++;
          if (row instanceof Error) throw row;
          return row;
        }})};
      }},
    });
    assert.equal(reads-before,endpoint===url ? 1 : 0);
    assert.equal(response.status,expected ? 204 : 404);
    assert.equal(response.headers.get('cache-control'),'private, no-store');
    assert.equal(response.headers.get('x-visibility-challenge'),expected ? challenge : null);
    assert.equal(response.headers.get('x-visibility-epoch'),expected ? String(row.epoch) : null);
    assert.equal(response.headers.get('x-visibility-exclusions'),
      expected ? createHash('sha256').update(JSON.stringify(expected)).digest('hex') : null);
  }
  const row = {epoch:4,denied:'["z","a"]'};
  await probe(row,['a','z']);
  await probe({...row,epoch:5},['a','z']);
  await probe(row,null,url+'?other');
  await probe(row,null,'https://other.invalid/internal/visibility');
  await probe(null,null);
  await probe(new Error('offline'),null);
  await probe({...row,epoch:-1},null);
  for (const denied of [null,'[','[42]',JSON.stringify(Array(65).fill('a'))])
    await probe({...row,denied},null);
  await probe({...row,denied:'["z","b"]'},['b','z']);
  await probe(row,['a','z']);
});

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
