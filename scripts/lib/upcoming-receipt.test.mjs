import { upcomingRunMetadata, verifiedUpcomingSlot } from './upcoming-slot.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { upcomingReceipt } from './discovery-snapshot.mjs';

const snapshot = {complete:true,results:[{id:1,name:'Game',slug:'game',tba:true,released:null,
  added:1,ratings_count:1,rating:4,genres:null,tags:null,platforms:null}]};
const row = {observed:'1797756879865',digest:'b'.repeat(64),rows:1};
const read = (rows,body=snapshot) => {
  const sql = async (strings, data) => {
    assert.equal(data,body);
    assert.match(strings.join('?'),/payload=\?::jsonb/);
    assert.match(strings.join('?'),/interval '5 minutes'/);
    return rows;
  };
  sql.json = value => value;
  return upcomingReceipt(sql,body,row.observed);
};
test('upcoming cache receipt discloses counts, hash and source clock only', async () => {
  assert.deepEqual(await read([row]),{rows:1,payloadSha256:row.digest,
    fetchedAt:'2026-12-20T08:54:39.865Z',sourceExpiresAt:'2026-12-20T20:54:39.865Z'});
});
test('refuse absent, partial, ambiguous or replaced snapshots', async () => {
  for(const rows of [[],[row,row],[{...row,digest:'bad'}],[{...row,rows:2}],[{...row,observed:'1797756879866'}]])
    await assert.rejects(read(rows));
  await assert.rejects(read([row],{...snapshot,complete:false}));
});

const slot = '2026-12-20T08:53:00.000Z';
const source = upcomingRunMetadata({ AUTOMATIC_SLOT:slot, GITHUB_RUN_ID:'50764339437' });
test('scheduled upcoming metadata keeps the exact slot and run, manual work has no scheduled identity',()=>{
  assert.deepEqual(source,{nominal_slot:slot,github_run_id:'50764339437'});
  assert.deepEqual(upcomingRunMetadata({GITHUB_RUN_ID:'50764339437'}),{});
  for (const AUTOMATIC_SLOT of ['bad','2026-12-20T08:13:00.000Z','2026-12-20T08:53:03.000Z']) {
    assert.throws(()=>upcomingRunMetadata({AUTOMATIC_SLOT,GITHUB_RUN_ID:'50764339437'}));
  }
  assert.throws(()=>upcomingRunMetadata({AUTOMATIC_SLOT:slot}));
});

test('only a unique successful completed run and matching committed snapshot may emit a slot',async()=>{
  const snapshot=await read([row]);
  const db = records=>({begin:async (mode,fn)=>{
    assert.equal(mode,'read only');
    const tx=async (parts,...args)=>{
      const query=parts.join('?');
      if(query.startsWith('SET LOCAL')) return;
      assert.match(query,/fetched_at BETWEEN r.started_at AND r.finished_at/);
      assert.match(query,/r.metadata->'snapshot_receipt'=\?::jsonb/);
      assert.match(query,/sha256\(convert_to\(c.payload::text/);
      assert.deepEqual(args,['id',slot,source.github_run_id,snapshot,Number(row.observed),row.digest,1]);
      return records;
    };
    tx.json=data=>data;
    return fn(tx);
  }});
  const check=results=>verifiedUpcomingSlot(db(results),'id',source,snapshot);
  assert.equal(await check([{status:'success'}]),slot);
  assert.equal(await check([{status:'deferred'}]),null);
  for(const records of [[],[{status:'error'}],[{status:'running'}],[{status:'success'},{status:'success'}]]){
    await assert.rejects(check(records),/Missing or changed/);
  }
  for(const patch of [{fetchedAt:'2026-12-20T08:52:59.999Z'},{fetchedAt:'2026-12-20T09:23:00.001Z'},
    {payloadSha256:'bad'},{rows:0}]){
    await assert.rejects(verifiedUpcomingSlot(null,'id',source,{...snapshot,...patch}),/Invalid scheduled/);
  }
});
