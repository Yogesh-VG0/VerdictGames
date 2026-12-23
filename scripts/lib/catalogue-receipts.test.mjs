import test from 'node:test';
import assert from 'node:assert/strict';
import {maintenanceSource, verifyFullWrites, discoveryOutcome, inspectFullSlots} from './catalogue-receipts.mjs';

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

test('scheduled receipts require full committed evidence and unique slot, digest and run',()=>{
  const row={started_at:new Date('2026-12-22T06:49Z'), rows_updated:2,metadata:{
    nominal_slot:'2026-12-22T06:47:00.000Z',github_run_id:'123',fullOnly:true,
    selectedMetadataCoverage:coverage,fullReadback:{verified:2,rotating:1,digest:'a'.repeat(64)}
  }};
  const other={...row,started_at:new Date('2026-12-22T13:50Z'),metadata:{...row.metadata,
    nominal_slot:'2026-12-22T13:47:00.000Z',github_run_id:'456',
    fullReadback:{...row.metadata.fullReadback,digest:'b'.repeat(64)}}};
  assert.deepEqual(inspectFullSlots([row,other]),{slots:2,verified:4,rotating:2,invalid:0});
  for(const change of [{fullOnly:false},{fullReadback:null},{nominal_slot:row.metadata.nominal_slot},
    {github_run_id:'123'},{fullReadback:row.metadata.fullReadback},
    {selectedMetadataCoverage:{...coverage,compactSuccess:1}},{nominal_slot:'2026-12-22T13:48:00.000Z'}]){
    assert.equal(inspectFullSlots([row,{...other,metadata:{...other.metadata,...change}}]).invalid,1);
  }
  for(const invalid of [{...row,rows_updated:0},{...row,metadata:null},{...row,started_at:new Date('2026-12-22T08:00Z')}])
    assert.equal(inspectFullSlots([invalid]).invalid,1);
});

test('Steam receipts distinguish idle, stalled, duplicated and prepared evidence', async () => {
  const {inspectSteamCollection: inspect} = await import('./catalogue-receipts.mjs');
  const c = {prepared:0, scanned:0, identityConflicted:0, insufficientEvidence:0, sourceChanged:0, unavailable:0, leaseLost:0};
  const row = {rows_scanned:0,rows_updated:0,metadata:{nominal_slot:'2026-12-22T19:13:00.000Z',collection:c,progress:[]}};
  assert.equal(inspect([row]).stalled,false);
  row.metadata.progress.push({status:'queued',count:3});
  assert.equal(inspect([row]).stalled,true);
  c.prepared=c.scanned=2;
  assert.equal(inspect([row]).invalid,true);
  row.rows_scanned=row.rows_updated=2;
  assert.deepEqual(inspect([row]),{slots:1,scanned:2,prepared:2,stalled:false});
  assert.equal(inspect([row,row]).invalid,true);
  row.metadata.nominal_slot='2026-12-22T20:13:00.000Z';
  assert.equal(inspect([row]).invalid,true);
});

test('provider proof requires committed Steam owner, positive count and both denominators',async()=>{
  const inputs=rows.map(r=>r.id==='a'?{...r,steam:{app:12,positive:4,total:7}}:r);
  const values=patch=>saved.map(r=>r.id==='a'?{...r,steam_app_id:12,steam_positive_count:4,steam_total_count:7,review_count:7,...patch}:r);
  assert.equal((await verifyFullWrites(db(values({})),inputs,coverage)).steamVerified,1);
  for(const key of ['steam_app_id','steam_positive_count','steam_total_count','review_count'])
    await assert.rejects(verifyFullWrites(db(values({[key]:3})),inputs,coverage),/Steam counts/);
});
