import test from 'node:test';
import assert from 'node:assert/strict';
import {reserveYield,maintenanceSource, verifyFullWrites, discoveryOutcome, inspectFullSlots, inspectEnrichmentWindow, inspectStorefrontReceipts, enrichmentAlerts} from './catalogue-receipts.mjs';

test('only separately confirmed, visible and unique scheduled releases count',()=>{
  const a = 'a'.repeat(64), b = 'b'.repeat(64);
  const first = {slot:'2026-12-24T08:53:00.000Z', reservation:a, confirmation:a, generation:a, game_id:'a', visible:true};
  const second = {slot:'2026-12-24T20:53:00.000Z', reservation:b, confirmation:b, generation:b, game_id:'b', visible:true};
  assert.deepEqual(inspectStorefrontReceipts([]),{confirmed:0,invalid:0});
  assert.deepEqual(inspectStorefrontReceipts([first,second]),{confirmed:2,invalid:0});
  for (const change of [{confirmation:null},{generation:null},{reservation:b},{visible:false},
    {slot:'2026-12-24T02:53:00.000Z'},{slot:second.slot},{game_id:'b'},
    {reservation:b,confirmation:b,generation:b}]) {
    assert.deepEqual(inspectStorefrontReceipts([second,{...first,...change}]),{confirmed:1,invalid:1});
  }
});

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
    selectedMetadataCoverage:coverage,fullReadback:{verified:2,journalVerified:2,steamVerified:1,rotating:1,digest:'a'.repeat(64)}
  }};
  const other={...row,started_at:new Date('2026-12-22T13:50Z'),metadata:{...row.metadata,
    nominal_slot:'2026-12-22T13:47:00.000Z',github_run_id:'456',
    fullReadback:{...row.metadata.fullReadback,digest:'b'.repeat(64)}}};
  const reserveRow=(reserveFull,reserveSelected=2)=>({...row,metadata:{...row.metadata,
    selectedMetadataCoverage:{...coverage,reserveSelected,reserveFull}}});
  assert.deepEqual(reserveYield([row]),{measured:0,written:0,selected:0});
  assert.deepEqual(reserveYield([reserveRow(1)]),{measured:1,written:1,selected:2});
  for(const bad of [reserveRow(2),reserveRow(1,0),reserveRow(-1),reserveRow(0,51)])
    assert.equal(reserveYield([bad]),null);
  assert.equal(reserveYield([reserveRow(1),reserveRow(1)]),null);
  const good = {...row,status:'success'};
  const partial = {...other,status:'deferred'};
  assert.deepEqual(inspectEnrichmentWindow([partial,good]),{slots:1,verified:2,rotating:1,invalid:0,deferredSlots:1,deferredWrites:2,errorSlots:0,errorWrites:0});
  const errored = {...partial,status:'error'};
  const alerts = (...rows) => enrichmentAlerts(inspectEnrichmentWindow(rows));
  const noSuccess = 'no successful full enrichment slot in 24 hours';
  const failed = 'failed full enrichment slot in 24 hours';
  const noWrites = 'no verified scheduled enrichment writes in 24 hours';
  assert.deepEqual(alerts(),[noSuccess,noWrites]);
  assert.deepEqual(alerts(good),[]);
  assert.deepEqual(alerts(good,partial),[]);
  assert.deepEqual(alerts(partial),[noSuccess]);
  assert.deepEqual(alerts(good,errored),[failed]);
  assert.deepEqual(alerts({...good,status:'error'},errored),[noSuccess,failed]);
  assert.deepEqual(alerts({...errored,metadata:null}),['invalid full enrichment receipts',noSuccess,noWrites]);
  assert.equal(inspectEnrichmentWindow([errored]).errorWrites,2);
  assert.equal(inspectEnrichmentWindow([errored]).slots,0);
  assert.equal(inspectEnrichmentWindow([errored,partial]).errorWrites,0);
  assert.equal(inspectEnrichmentWindow([{...errored,metadata:null}]).invalid,1);
  assert.equal(inspectEnrichmentWindow([partial]).slots,0);
  assert.equal(inspectEnrichmentWindow([partial,{...partial,status:'success'}]).invalid,1);
  assert.equal(inspectEnrichmentWindow([{...partial,rows_updated:3}]).deferredWrites,0);
  assert.equal(inspectEnrichmentWindow([{...partial,status:'failed'}]).deferredWrites,0);
  assert.deepEqual(inspectFullSlots([row,other]),{slots:2,verified:4,rotating:2,invalid:0});
  for(const change of [{fullOnly:false},{fullReadback:null},{nominal_slot:row.metadata.nominal_slot},
    {github_run_id:'123'},{fullReadback:row.metadata.fullReadback},
    {fullReadback:{...other.metadata.fullReadback,journalVerified:undefined}},
    {fullReadback:{...other.metadata.fullReadback,journalVerified:1}},
    ...[undefined,-1,0.5,3].map(steamVerified=>({fullReadback:{...other.metadata.fullReadback,steamVerified}})),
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

test('Vercel readback pins leases, prior timestamps and checkpoints in the single bounded read',async()=>{
  const env={VERDICT_VERCEL_HOME_CHUNK:'app.js'};
  const inputs=rows.map((r,i)=>({...r,lease:'2026-12-22T06:49:00.000Z',prior:i?null:'2026-10-03T00:00:00.000Z'}));
  const values=saved.map((row,i)=>({...row,prior:i?null:new Date(inputs[i].prior)}));
  const database=list=>({begin:(mode,fn)=>{
    assert.equal(mode,'read only');
    return fn((parts,ids,leases)=>{
      if (parts[0].startsWith('SET LOCAL')) return;
      assert.deepEqual(ids,['a','b']);
      assert.deepEqual(leases,inputs.map(r=>r.lease));
      for(const check of ['j.lease=batch.lease','j.due_after=to_jsonb(d)','j.reverted_at IS NULL',
        'j.identity_keys=jsonb_build_array','g.refresh_started_at IS NULL','j.applied','j.prior','scoped_withdrawal'])
        assert.ok(parts.join('').includes(check),check);
      return list;
    });
  }});
  const result=await verifyFullWrites(database(values),inputs,coverage,env);
  assert.equal(result.journalVerified,2);
  await assert.rejects(verifyFullWrites(database(values.slice(1)),inputs,coverage,env),/committed games/);
  await assert.rejects(verifyFullWrites(database(values),rows,coverage,env),/lease/);
  await assert.rejects(verifyFullWrites(database(values),inputs.map(r=>({...r,prior:null})),coverage,env),/prior observation/);
});

test('PostgreSQL verifies sealed Vercel journal and rejects checkpoint, identity and ownership drift',async t=>{
  const {createRequire}=await import('node:module');
  let PGlite;
  try { ({PGlite}=createRequire(import.meta.url)('@electric-sql/pglite')); }
  catch(e) {
    if(e.code!=='MODULE_NOT_FOUND') throw e;
    t.skip('Optional disposable PostgreSQL fixture requires @electric-sql/pglite');
    return;
  }
  const pg=new PGlite();
  t.after(()=>pg.close());
  await pg.exec(`
    CREATE SCHEMA catalogue_mutation;
    CREATE TABLE games(id uuid PRIMARY KEY,slug text,rawg_id int,igdb_id int,steam_app_id int,steam_positive_count int,
      steam_total_count int,review_count int,is_refreshing boolean,refresh_started_at timestamptz,last_enriched_at timestamptz,
      release_date date,release_status text,is_provisional boolean,is_adult boolean,developer text,publisher text,
      tags text[],platforms text[],genres text[],cover_image text,header_image text,current_players int,players_updated_at timestamptz,
      score_source text,manual_score int,verdict_score int,confidence float,igdb_rating float,rawg_metacritic int);
    CREATE TABLE maintenance_item_due_state(game_id uuid,job text,failures int,PRIMARY KEY(game_id,job));
    CREATE TABLE catalogue_mutation.rotation_undo(game_id uuid,lease timestamptz,prior jsonb,applied jsonb,identity_keys jsonb,
      due_after jsonb,reverted_at timestamptz,PRIMARY KEY(game_id,lease));
    CREATE TABLE catalogue_mutation.scoped_withdrawal(game_id uuid PRIMARY KEY);
    INSERT INTO games VALUES ('aaaaaaaa-0000-0000-0000-000000000000','a',1,2,NULL,NULL,NULL,NULL,false,NULL,'2020-03-01');
    INSERT INTO maintenance_item_due_state SELECT id,'re-enrich',0 FROM games;
    INSERT INTO catalogue_mutation.rotation_undo SELECT id,'2020-02-29','{"last_enriched_at":null}',
      jsonb_build_object('last_enriched_at',last_enriched_at),jsonb_build_array(slug,1,2,NULL),to_jsonb(d),NULL
      FROM games g JOIN maintenance_item_due_state d ON d.game_id=g.id;
  `);
  let mutation;
  const database={begin:async(mode,fn)=>{
    await pg.exec(mutation ? 'BEGIN; '+mutation : 'BEGIN '+mode);
    try { return await fn(async(parts,...args)=>{
      const query=parts.reduce((s,p,i)=>s+(i?'$'+i:'')+p,'');
      return (await pg.query(query,args)).rows;
    }); } finally { await pg.exec('ROLLBACK'); }
  }};
  const row={id:'aaaaaaaa-0000-0000-0000-000000000000',lease:'2020-02-29T00:00:00Z',prior:null,rotation:true,at:'2020-03-01T00:00:00Z'};
  const check=()=>verifyFullWrites(database,[row],{...coverage,fullSuccess:1},{CATALOGUE_VERCEL_ROTATION:'pin'});
  const receipt=await check();
  assert.equal(receipt.journalVerified,1);
  assert.equal(receipt.batchReview['missing-developer'],1);
  for(const statement of ["UPDATE games SET slug='changed'","UPDATE games SET is_refreshing=true",
      "UPDATE catalogue_mutation.rotation_undo SET lease='2020-02-28'",
      "UPDATE catalogue_mutation.rotation_undo SET reverted_at=now()",
      "UPDATE catalogue_mutation.rotation_undo SET prior='{}'",
      "UPDATE catalogue_mutation.rotation_undo SET applied='{}'",
      "UPDATE catalogue_mutation.rotation_undo SET due_after='{}'",
      "INSERT INTO catalogue_mutation.scoped_withdrawal SELECT id FROM games"]) {
    mutation=statement;
    await assert.rejects(check(),/committed games/);
  }
});

test('pace replaces the success label only with complete journal proof',async()=>{
  const {slotPace,enrichmentAlerts:alerts,inspectEnrichmentWindow:inspect}=await import('./catalogue-receipts.mjs');
  const slot=(status,n,hour='06',digest='a')=>({status,rows_updated:n,started_at:new Date('2026-12-22T'+hour+':48:00Z'),
    metadata:{nominal_slot:'2026-12-22T'+hour+':47:00.000Z',github_run_id:'1'+hour,fullOnly:true,
      fullReadback:{verified:n,journalVerified:n,steamVerified:0,rotating:n,digest:digest.repeat(64)},
      selectedMetadataCoverage:{compactSuccess:0,fullSuccess:n,fullRotationSuccess:n}}});
  const good=slot('deferred',95), low=slot('deferred',80,'13','b');
  assert.deepEqual(slotPace([good,low],186),{paced:1,low:1});
  assert.deepEqual(alerts(inspect([good]),slotPace([good],186)),[]);
  assert.deepEqual(alerts(inspect([good,low]),slotPace([good,low],186)),['full enrichment slot below the required pace']);
  assert.deepEqual(alerts(inspect([low]),slotPace([low],186)),
    ['no full enrichment slot at the required pace in 24 hours','full enrichment slot below the required pace']);
  // The target grows with the catalogue. Errors and broken journals never count.
  assert.deepEqual(slotPace([good],191),{paced:0,low:1});
  assert.deepEqual(slotPace([{...good,status:'error'}],186),{paced:0,low:0});
  good.metadata.fullReadback.journalVerified=94;
  assert.deepEqual(slotPace([good],186),{paced:0,low:0});
  for(const target of [0,null,1.5]) assert.equal(slotPace([low],target),null);
});

test('a slot needs both its single claim and a finished receipt',async()=>{
  const {inspectSlotOutcomes}=await import('./catalogue-receipts.mjs');
  const claim=(job,state='claimed')=>({job,slot:'2026-12-25T06:47:00.000Z',state,claimedAt:new Date('2026-12-25T06:48:30Z')});
  const done={job_name:'re-enrich',slot:'2026-12-25T06:47:00.000Z',status:'error',run_id:'123',
    started_at:new Date('2026-12-25T06:48:33Z'),finished_at:new Date('2026-12-25T06:50:30Z')};
  assert.deepEqual(inspectSlotOutcomes([claim('re-enrich'),claim('refresh-player-counts')],[done]),
    {missing:['refresh-player-counts 12-25T06:47'],failed:['re-enrich 12-25T06:47'],empty:[]});
  for(const receipts of [[],[done,done],[{...done,finished_at:null}],[{...done,status:'running'}],[{...done,slot:'2026-12-24T06:47:00.000Z'}]])
    assert.deepEqual(inspectSlotOutcomes([claim('re-enrich')],receipts).missing,['re-enrich 12-25T06:47']);
  for(const state of ['missing-claim','conflicting-claim'])
    assert.equal(inspectSlotOutcomes([claim('refresh-player-counts',state)],[done]).missing.length,1);
  for(const change of [{run_id:null},{run_id:'0'},{started_at:new Date('2026-12-25T06:48:29Z')},
    {started_at:new Date('2026-12-25T06:50:31Z')}])
    assert.equal(inspectSlotOutcomes([claim('re-enrich')],[{...done,...change}]).missing.length,1);
  assert.equal(inspectSlotOutcomes([claim('re-enrich')],[done,{...done,slot:'2026-12-25T13:47:00.000Z'}]).missing.length,1);
  for (const claimedAt of [undefined,new Date('2026-12-25T06:46:59Z'),new Date('2026-12-25T07:17:01Z')])
    assert.equal(inspectSlotOutcomes([{...claim('re-enrich'),claimedAt}],[done]).missing.length,1);
  for(const job_name of ['refresh-player-counts','refresh-trending','refresh-upcoming-snapshot']) {
    const receipt = {...done,job_name,status:'success',rows_updated:0};
    assert.equal(inspectSlotOutcomes([claim(job_name)],[receipt]).empty.length,job_name==='refresh-upcoming-snapshot'?0:1);
    assert.deepEqual(inspectSlotOutcomes([claim(job_name)],[{...receipt,rows_updated:36}]),{missing:[],failed:[],empty:[]});
  }
});

test('independent health detects a missing pin or disabled essential schedule',async()=>{
  const {rotationGateAlerts}=await import('./catalogue-receipts.mjs');
  const gates=['CATALOGUE_CRON_ENABLED','CATALOGUE_PLAYER_CRON_ENABLED','CATALOGUE_UPCOMING_CRON_ENABLED','CATALOGUE_FOLLOWUP_CRON_ENABLED'];
  const env={CATALOGUE_INDEPENDENT_HEALTH:'true',VERDICT_VERCEL_HOME_CHUNK:'example.js',CATALOGUE_VERCEL_ROTATION:'pin',
    ...Object.fromEntries(gates.map(k=>[k,'true']))};
  assert.deepEqual(rotationGateAlerts(env),[]);
  for (const gate of gates) for (const value of ['false',undefined])
    assert.deepEqual(rotationGateAlerts({...env,[gate]:value}),[gate+' disabled or missing']);
  assert.deepEqual(rotationGateAlerts({...env,CATALOGUE_VERCEL_ROTATION:''}),['Vercel enrichment pin absent']);
  assert.deepEqual(rotationGateAlerts({VERDICT_VERCEL_HOME_CHUNK:'example.js'}),[]);
  assert.deepEqual(rotationGateAlerts({CATALOGUE_INDEPENDENT_HEALTH:'true'}),[]);
});

test('ten distinct expansion admissions count without allowing a sixth in either slot',()=>{
  const pin='a'.repeat(64);
  const rows=Array.from({length:10},(_,i)=>{
    const generation=i.toString(16).repeat(64);
    return {slot:'2027-01-03T'+(i<5?'08':'20')+':53:00.000Z',ordinal:i%5,ranked:true,
      visible:true,game_id:'game-'+i,expansion_generation:pin,reservation:generation,
      confirmation:generation,generation};
  });
  assert.deepEqual(inspectStorefrontReceipts(rows),{confirmed:10,invalid:0});
  const generation='c'.repeat(64);
  const excess={...rows[0],ordinal:5,game_id:'game-10',reservation:generation,confirmation:generation,generation};
  assert.deepEqual(inspectStorefrontReceipts([...rows,excess]),{confirmed:10,invalid:1});
  assert.deepEqual(inspectStorefrontReceipts([rows[4]]),{confirmed:1,invalid:0});
  assert.deepEqual(inspectStorefrontReceipts([{...rows[4],expansion_generation:null}]),{confirmed:0,invalid:1});
  assert.deepEqual(inspectStorefrontReceipts([{...rows[0],slot:'2027-01-03T14:53:00.000Z'}]),{confirmed:0,invalid:1});
});
