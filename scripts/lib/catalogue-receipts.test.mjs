import test from 'node:test';
import assert from 'node:assert/strict';
import {maintenanceSource, verifyFullWrites, discoveryOutcome} from './catalogue-receipts.mjs';

test('scheduler source requires a correctly claimed slot for that job',()=>{
  const env={AUTOMATIC_SLOT:'2026-12-22T06:47:00.000Z',CATALOGUE_ROTATION_CLAIMED:'true',
    GITHUB_RUN_ID:'12345',CATALOGUE_BUDGET_JOB:'re-enrich'};
  for (const [job,hour] of [['re-enrich','06:47'],['re-enrich','13:47'],['discover-standard','03:37']]) {
    const slot='2026-12-22T'+hour+':00.000Z';
    assert.deepEqual(maintenanceSource({...env,AUTOMATIC_SLOT:slot,CATALOGUE_BUDGET_JOB:job},job),
      {github_run_id:'12345',nominal_slot:slot});
  }
  for (const change of [{AUTOMATIC_SLOT:'2026-12-22T03:37:00.000Z'},{GITHUB_RUN_ID:'x'},
    {CATALOGUE_ROTATION_CLAIMED:'false'},{CATALOGUE_BUDGET_JOB:'discover-standard'}])
    assert.throws(()=>maintenanceSource({...env,...change},'re-enrich'));
  assert.deepEqual(maintenanceSource({},'re-enrich'),{github_run_id:null});
});

const rows=[{id:'a',at:'2026-12-22T06:50:00.000Z',rotation:false},
  {id:'b',at:'2026-12-22T06:51:00.000Z',rotation:true}];
const coverage={fullSuccess:2,compactSuccess:0,fullRotationSuccess:1};
const saved=rows.map(r=>({id:r.id,last_enriched_at:new Date(r.at)}));
function db(list) {
  return {begin:(mode,fn)=>{
    assert.equal(mode,'read only');
    return fn(([sql],ids)=>{
      if (sql.startsWith('SET LOCAL')) return;
      assert.match(sql,/SELECT id, last_enriched_at/);
      assert.deepEqual(ids.slice().sort(),['a','b']);
      return list;
    });
  }};
}
test('full enrichment proof binds committed timestamps and unique identities, excluding priorities from the pace',async()=>{
  const receipt=await verifyFullWrites(db(saved),rows,coverage);
  assert.equal(receipt.verified,2);
  assert.equal(receipt.rotating,1);
  assert.match(receipt.digest,/^[a-f0-9]{64}$/);
  assert.deepEqual(await verifyFullWrites(db(saved),[...rows].reverse(),coverage),receipt);
  for (const values of [saved.slice(1),[saved[0],saved[0]],[saved[1],{id:'a',last_enriched_at:new Date(0)}]])
    await assert.rejects(verifyFullWrites(db(values),rows,coverage));
  for (const patch of [{fullSuccess:1},{compactSuccess:1},{fullRotationSuccess:2}])
    await assert.rejects(verifyFullWrites(null,rows,{...coverage,...patch}));
  await assert.rejects(verifyFullWrites(null,[rows[0],rows[0]],coverage));
});

test('partial discovery and failed provider lists cannot report a complete sweep',()=>{
  assert.equal(discoveryOutcome(0,0,0,0,0),'success');
  assert.equal(discoveryOutcome(2,1,1,0,0),'success');
  assert.equal(discoveryOutcome(2,1,0,1,0),'deferred');
  assert.equal(discoveryOutcome(2,1,1,0,1),'deferred');
  assert.equal(discoveryOutcome(2,0,0,2,0),'error');
  assert.throws(()=>discoveryOutcome(2,1,0,0,0));
});
