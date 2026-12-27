import assert from 'node:assert/strict';
import test from 'node:test';
import { refreshAdmission, admitsFullRefresh, enrichmentReport, interleaveRefresh, measureEnrichment, inspectCoverageSnapshot, inspectRotationJournal, journalRunway, journalReport, rotationOutlook, rotationGrowthStress } from './enrichment-capacity.mjs';

test('sealed refresh pace keeps the whole catalogue and rejects impossible counts', () => {
  const row = {total:8363, fresh:460, day:95, week:460, expiring_day:0, expiring_week:0, journal_bytes:835584, unsealed:0};
  assert.deepEqual(journalReport(row), {...row, required_per_day:186, daily_shortfall:91,
    unproven:7903, days_at_weekly_pace:121, journal_limit:33554432});
  assert.equal(journalReport({...row,day:0,week:0}).days_at_weekly_pace,null);
  for (const fields of [{total:0},{fresh:8364},{day:461},{week:0},{expiring_week:1},
    {expiring_day:1},{journal_bytes:-1},{unsealed:null}])
    assert.throws(()=>journalReport({...row,...fields}),/Invalid rotation/);
});

test('PostgreSQL only credits matching, current, sealed, unreverted and visible game observations', async t => {
  const {createRequire} = await import('node:module');
  let PGlite;
  try { ({PGlite}=createRequire(import.meta.url)('@electric-sql/pglite')); }
  catch (error) {
    if (error.code!=='MODULE_NOT_FOUND') throw error;
    t.skip('Optional disposable PostgreSQL fixture requires @electric-sql/pglite');
    return;
  }
  const pg = new PGlite();
  t.after(()=>pg.close());
  await pg.exec(`
    CREATE SCHEMA catalogue_mutation;
    CREATE TABLE games (id int PRIMARY KEY, slug text, rawg_id int, igdb_id int, steam_app_id int, last_enriched_at timestamptz);
    CREATE TABLE catalogue_mutation.scoped_withdrawal (game_id int PRIMARY KEY);
    CREATE TABLE catalogue_mutation.rotation_undo (game_id int, lease timestamptz, identity_keys jsonb, prior jsonb,
      applied jsonb, due_after jsonb, reverted_at timestamptz, PRIMARY KEY(game_id,lease));
    INSERT INTO games SELECT id,'game-'||id,id,id,NULL,
      now()-make_interval(hours=>CASE id WHEN 2 THEN 1060 WHEN 3 THEN 950 WHEN 4 THEN 1081 WHEN 5 THEN -1 ELSE 2 END)
      FROM generate_series(1,12) id;
    INSERT INTO catalogue_mutation.rotation_undo
      SELECT id,last_enriched_at-interval '5 seconds',jsonb_build_array(slug,id,id,NULL),
        '{"last_enriched_at":null}',jsonb_build_object('last_enriched_at',last_enriched_at),
        jsonb_build_object('job','re-enrich','game_id',id,'failures',0),NULL FROM games;
    INSERT INTO catalogue_mutation.rotation_undo SELECT game_id,lease-interval '1 second',
      identity_keys,prior,applied,due_after,NULL FROM catalogue_mutation.rotation_undo WHERE game_id=1;
    UPDATE catalogue_mutation.rotation_undo SET reverted_at=now() WHERE game_id=6;
    UPDATE catalogue_mutation.rotation_undo SET due_after=NULL WHERE game_id=7;
    UPDATE catalogue_mutation.rotation_undo SET due_after=due_after||'{"failures":1}' WHERE game_id=8;
    UPDATE games SET slug='renamed' WHERE id=9;
    INSERT INTO catalogue_mutation.scoped_withdrawal VALUES(10);
    UPDATE games SET last_enriched_at=now() WHERE id=11;
    UPDATE catalogue_mutation.rotation_undo SET prior=applied WHERE game_id=12;
  `);
  const report = await inspectRotationJournal({begin:async (mode,fn)=>{
    await pg.exec('BEGIN '+mode);
    try { return await fn(async parts=>(await pg.query(parts[0])).rows); }
    finally { await pg.exec('ROLLBACK'); }
  }});
  assert.deepEqual([report.total,report.fresh,report.day,report.week,report.expiring_day,report.expiring_week,report.unsealed],
    [12,3,1,1,1,2,1]);
  assert.equal(report.storage.entries,13);
  assert.equal(report.storage.leases24h,9);
  assert.deepEqual(report.weeklyLeases,{total:9,distinct:8,repeated:1});
  assert.equal(report.week,1);
  assert.deepEqual(report.expiring.flatMap((n,i)=>n?[i+1]:[]),[1,6,45]);
});

test('coverage deadlines discard every range without discarding independent receipts', async () => {
  for (const code of ['25P04','57014','42501']) {
    let queued=0;
    const sql={begin:async (mode,run)=>{
      assert.equal(mode,'isolation level repeatable read read only');
      return run((parts,fragment)=>{
        if (parts[0].includes('set_config')) {
          assert.match(parts[0], /4500ms/);
          return [];
        }
        if (parts[0].includes('pg_catalog.pg_attribute')) return [{present:5,compatible:5}];
        if (!fragment) return parts[0];
        queued++;
        return Promise.reject(Object.assign(new Error('rejected range'),{code}));
      });
    }};
    if(code==='42501') await assert.rejects(inspectCoverageSnapshot(sql),{code});
    else assert.equal(await inspectCoverageSnapshot(sql),null);
    assert.equal(queued,8);
  }
});

test('a small successful batch does not qualify a full refresh cycle', () => {
  const sample = { total:8360, full_day:0, field_week:0, field_fresh:50, field_unknown:10, field_oldest_hours:6000, week:77, fresh:77, unknown:6, ancient:8050, oldest_hours:6900 };
  for (const full_day of [undefined,-1,1.1,78]) assert.throws(()=>enrichmentReport({...sample,full_day}));
  for (const full_day of [185,186,200]) {
    const report=enrichmentReport({...sample,full_day,week:200,fresh:200});
    assert.equal(report.full_day_deficit,Math.max(0,186-full_day));
    assert.equal(report.below_pace,true);
  }
  assert.deepEqual(enrichmentReport(sample), { ...sample, full_day_deficit:186, field_backlog:8310, field_week_deficit:1301, backlog:8283, required_per_day:186,
    distinct_week_floor:1301, below_pace:true });
  assert.equal(enrichmentReport({ ...sample, week:1301, fresh:1301, ancient:0 }).below_pace,false);
  assert.equal(enrichmentReport({ ...sample, week:0, fresh:8360, unknown:0, ancient:0 }).below_pace,false);
  assert.throws(()=>enrichmentReport({ ...sample, fresh:75 }));
  assert.throws(()=>enrichmentReport({ ...sample, oldest_hours:null }));
  assert.throws(()=>enrichmentReport({ ...sample, total:0 }));
});

test('health measures the whole catalogue before and after the compact migration', async()=>{
  for (const present of [0,5]) {
    let aggregates=0;
    const report=await measureEnrichment((parts,fragment,lower,upper)=>{
      if (parts[0].includes('pg_catalog.pg_attribute')) return [{present,compatible:present}];
      if (!fragment) return parts[0];
      assert.equal(lower[0], (aggregates*2).toString(16));
      assert.equal(upper[0], (aggregates*2+1).toString(16));
      aggregates++;
      const query=parts[0]+fragment+parts.slice(1).join("?");
      assert.match(query,/FROM public.games/);
      assert.ok(query.includes("last_enriched_at > now()-interval '24 hours' AND last_enriched_at<=now())::int AS full_day"));
      assert.match(query,/last_enriched_at>now/);
      assert.doesNotMatch(query,/to_jsonb/);
      assert.match(query,/least\(core,gallery,listing\)/);
      if (present===5) {
        assert.match(query,/other.igdb_id=g.igdb_id AND other.id<>g.id/);
        assert.match(query,/other.steam_app_id=g.steam_app_id AND other.id<>g.id/);
        assert.match(query,/s.listing_app_id=g.steam_app_id/);
      } else {
        assert.doesNotMatch(query,/maintenance_item_due_state|PARTITION BY/);
        assert.match(query,/NULL::timestamptz AS compact/);
      }
      return [{field_week:0,field_fresh:0,field_unknown:100,field_oldest_hours:null,total:100,full_day:0,week:0,fresh:0,unknown:100,ancient:0,oldest_hours:null}];
    });
    assert.equal(aggregates,8);
    assert.equal(report.backlog,800);
    assert.equal(report.below_pace,true);
  }
  for (const schema of [{present:4,compatible:4},{present:5,compatible:4}])
    await assert.rejects(measureEnrichment(()=>[schema]),/Incomplete compact/);
});

test('fair interrupted prefixes preserve queue order, identity and retry cadence',()=>{
  const priority=[{id:1},{id:2}], rotating=[{id:3},{id:4},{id:5}];
  const result=interleaveRefresh(priority,rotating);
  assert.deepEqual(result.map(r=>[r.id,r.dueDays]),[[1,1],[3,45],[2,1],[4,45],[5,45]]);
  assert.deepEqual(interleaveRefresh([],rotating).map(r=>r.id),[3,4,5]);
  assert.deepEqual(interleaveRefresh(priority,[]).map(r=>r.id),[1,2]);
  assert.equal(priority[0].dueDays,undefined);
});

test('allow provider retries without exhausting the remaining budget',()=>{
  assert.equal(admitsFullRefresh(3,(host,n)=>host==='https://api.rawg.io' && n<=12),true);
  assert.equal(admitsFullRefresh(3,(_,n)=>n<=11),false);
  assert.equal(admitsFullRefresh(-1),false);
});

test('field evidence is distinct from full passes and impossible counts fail closed',()=>{
  const row={total:45,full_day:0,week:0,fresh:0,unknown:45,ancient:0,oldest_hours:null,
    field_week:6,field_fresh:30,field_unknown:4,field_oldest_hours:1296};
  const result=enrichmentReport(row);
  assert.equal(result.field_backlog,15);
  assert.equal(result.field_week_deficit,1);
  assert.equal(result.backlog,45);
  assert.equal(enrichmentReport({...row,field_week:8}).field_week_deficit,0);
  for (const patch of [{field_week:31},{field_unknown:16},{field_oldest_hours:null},{field_fresh:undefined}])
    assert.throws(()=>enrichmentReport({...row,...patch}),/Invalid field coverage/);
});

test('rotation defers only the constrained provider work and keeps the shared limits',()=>{
  const exact={compact:true,rotationEvidence:new Map([[31,{id:31}]]),igdbId:31,attempts:3};
  const capped=(host,n)=>host.includes('rawg') ? n<=3 : !host.includes('igdb');
  assert.equal(refreshAdmission({...exact,compact:false},capped),'deferFull');
  assert.equal(refreshAdmission({...exact,igdbId:32},capped),'deferIgdb');
  assert.equal(refreshAdmission({...exact,rotationEvidence:new Map([[31,{id:32}]])},capped),'deferIgdb');
  assert.equal(refreshAdmission(exact,capped),'run');
  assert.equal(refreshAdmission({...exact,expired:true},capped),'stop');
  assert.equal(refreshAdmission(exact,host=>!host.includes('steam')),'stop');
  assert.equal(refreshAdmission(exact,host=>!host.includes('rawg')),'stop');
  assert.equal(refreshAdmission({...exact,rotationEvidence:null},capped),'stop');
});

test('coverage combines oldest ages across disjoint ranges and propagates cancellations', async () => {
  let i = 0;
  const tx = (parts, fragment) => {
    if (parts[0].includes('pg_catalog.pg_attribute')) return [{present:5,compatible:5}];
    if (!fragment) return parts[0];
    const age = [null,120,42,null,12,16,28,32][i++];
    const unknown = Number(age === null);
    return [{total:1,field_week:0,field_fresh:0,field_unknown:unknown,field_oldest_hours:age,
      full_day:0,week:0,fresh:0,unknown,ancient:0,oldest_hours:age,listing_oldest_hours:null}];
  };
  const result = await measureEnrichment(tx);
  assert.equal(result.total,8);
  assert.equal(result.unknown,2);
  assert.equal(result.oldest_hours,120);
  assert.equal(result.field_oldest_hours,120);
  assert.equal(result.listing_oldest_hours,null);
  i=0;
  await assert.rejects(measureEnrichment((...args)=>{
    if(i===2) throw new Error('57014');
    return tx(...args);
  }), /57014/);
});

test('owned deep rotation keeps exact oldest-due order without ranking windows or extra IGDB lookup',async t=>{
  const {deepRotationCandidates}=await import('./enrichment-capacity.mjs');
  const sql=(parts,...args)=>({parts,args});
  function build(query,values=[]) {
    const text=query.parts.reduce((s,part,i)=>{
      if(!i) return part;
      const arg=query.args[i-1];
      return s+(arg?.parts?build(arg,values).text:'$'+values.push(arg))+part;
    },'');
    return {text,values};
  }
  const id=i=>'00000000-0000-0000-0000-'+String(i).padStart(12,'0');
  const options={priority:[{id:id(2)}],slots:3,lockCutoff:'2020-01-01',admitted:true};
  const scoped=build(deepRotationCandidates(sql,{...options,excluded:[id(1)]}));
  const legacy=build(deepRotationCandidates(sql,{...options,excluded:[]}));
  assert.doesNotMatch(scoped.text,/row_number|game_sources m/);
  assert.match(legacy.text,/PARTITION BY needs_rawg/);
  for(const part of ['game_sources igdb','game_sources steam','game_sources rawg','scoped_withdrawal'])
    assert.ok(scoped.text.includes(part));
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
    CREATE TABLE games(id uuid PRIMARY KEY,title text,rawg_id int,igdb_id int,steam_app_id int,is_adult boolean,
      is_refreshing boolean,refresh_started_at timestamptz,last_enriched_at timestamptz);
    CREATE TABLE maintenance_item_due_state(game_id uuid,job text,next_attempt_at timestamptz);
    CREATE TABLE game_sources(game_id uuid,source_name text,source_game_id text);
    CREATE TABLE catalogue_mutation.scoped_withdrawal(game_id uuid PRIMARY KEY);
    INSERT INTO games SELECT lpad(i::text,32,'0')::uuid,i::text,i,i,NULLIF(i,10),i=7,i=8,now(),
      CASE WHEN i=9 THEN now() ELSE '2020-01-01' END FROM generate_series(1,14) i;
    INSERT INTO game_sources SELECT id,p,title FROM games CROSS JOIN unnest(ARRAY['steam','rawg','igdb']) p
      WHERE NOT ((title='4' AND p='steam') OR (title='5' AND p='rawg') OR (title='6' AND p='igdb'));
    INSERT INTO catalogue_mutation.scoped_withdrawal SELECT id FROM games WHERE title='3';
    INSERT INTO maintenance_item_due_state SELECT id,'re-enrich',now()+interval '1 day' FROM games WHERE title='11';
    ALTER TABLE games ADD COLUMN score_source text DEFAULT 'steam',
      ADD COLUMN steam_total_count int DEFAULT 100, ADD COLUMN review_count int DEFAULT 100,
      ADD COLUMN steam_positive_count int DEFAULT 80, ADD COLUMN players_updated_at timestamptz DEFAULT now(),
      ADD COLUMN current_players int DEFAULT 5;
    UPDATE games SET last_enriched_at=NULL WHERE title='14';
  `);
  const selected=(await pg.query(scoped.text,scoped.values)).rows;
  assert.deepEqual(selected.map(r=>r.title),['14','10','12']);
  const {acquireRotationLease}=await import('./vercel-rotation-source.mjs');
  const attempt=async row=>{
    const q=build(acquireRotationLease(sql,row,'2026-12-27T10:00:00Z',options.lockCutoff));
    return (await pg.query(q.text,q.values)).rows;
  };
  await pg.exec("ALTER TABLE maintenance_item_due_state ADD COLUMN failures integer NOT NULL DEFAULT 0");
  for (const change of [
    "UPDATE games SET last_enriched_at=now() WHERE title='10'",
    "DELETE FROM game_sources WHERE source_name='igdb' AND source_game_id='10'",
    "UPDATE games SET rawg_id=10 WHERE title='3'",
    "UPDATE games SET is_adult=true WHERE title='10'",
    "UPDATE games SET rawg_id=999 WHERE title='10'",
    "UPDATE games SET steam_app_id=999 WHERE title='10'",
    "UPDATE games SET igdb_id=999 WHERE title='10'",
    "INSERT INTO catalogue_mutation.scoped_withdrawal SELECT id FROM games WHERE title='10'",
    "INSERT INTO maintenance_item_due_state SELECT id,'re-enrich',now()+interval '1 hour',1 FROM games WHERE title='10'",
    "UPDATE games SET is_refreshing=true,refresh_started_at=now() WHERE title='10'",
  ]) {
    await pg.exec('BEGIN; '+change);
    assert.deepEqual(await attempt(selected[1]),[],change);
    await pg.exec('ROLLBACK');
  }
  await pg.exec('BEGIN');
  for(const row of selected) assert.deepEqual(await attempt(row),[{id:row.id}]);
  await pg.exec('ROLLBACK');
  assert.deepEqual(selected.filter(r=>r.steam_overdue).map(r=>r.title),['12']);
  await pg.exec("UPDATE games SET players_updated_at=now()-interval '25 hours' WHERE title='12'");
  assert.ok(!(await pg.query(scoped.text,scoped.values)).rows.some(r=>r.steam_overdue));
  assert.deepEqual((await pg.query(legacy.text,legacy.values)).rows.map(r=>r.title),['14','1','6']);

  // An elapsed compact checkpoint can be newer than thousands of full
  // deadlines. Keep future backoff, failed retries and legacy order intact.
  const full = build(deepRotationCandidates(sql,{...options,admitted:{fullOnly:true},excluded:[id(1)]}));
  const titles=async query=>(await pg.query(query.text,query.values)).rows.map(row=>row.title);
  await pg.exec(`
    UPDATE games SET last_enriched_at='2018-01-01' WHERE title IN ('11','13');
    INSERT INTO maintenance_item_due_state SELECT id,'re-enrich',now()-interval '1 hour',0
      FROM games WHERE title='13';
  `);
  assert.deepEqual(await titles(full),['14','13','10']);
  assert.deepEqual(await titles(scoped),['14','10','12']);
  await pg.exec("UPDATE maintenance_item_due_state SET failures=1");
  assert.deepEqual(await titles(full),['14','10','12']);
  await pg.exec("UPDATE games SET last_enriched_at=now() WHERE title IN ('10','12','14')");
  assert.deepEqual(await titles(full),['13']);
  await pg.exec("UPDATE maintenance_item_due_state SET next_attempt_at=now()+interval '1 day'");
  assert.deepEqual(await titles(full),[]);

  // A sibling can still collide while outside this queue. All three
  // formerly claimed games must fail the same identity check as ingest.
  await pg.exec(`
    UPDATE games SET last_enriched_at='2020-01-01' WHERE title IN ('10','12','14');
    UPDATE games SET rawg_id=10,steam_app_id=12,igdb_id=14 WHERE title='3';
  `);
  assert.deepEqual(await titles(full),[]);
  const {rotationReach}=await import('./enrichment-capacity.mjs');
  const observe=()=> rotationReach({begin:(mode,fn)=>pg.transaction(tx=>
    fn(async parts=>(await tx.query(parts[0])).rows))});
  const reach=await observe();
  assert.deepEqual([reach.total,reach.unsafe,reach.unmapped,reach.unclaimed,reach.shared,reach.eligible],
    [14,2,0,3,3,6]);
  await pg.exec("UPDATE games SET rawg_id=3,steam_app_id=NULL,igdb_id=3 WHERE title='3'");
  assert.deepEqual(await titles(full),['10','12','14']);
  // Impossible timestamps are unknown. They cannot count as recent or
  // inflate the age of the oldest genuinely dated overdue observation.
  await pg.exec("UPDATE games SET last_enriched_at=now() WHERE title='10'");
  const current=await observe();
  await pg.exec("UPDATE games SET last_enriched_at=now()+interval '1 day' WHERE title='10'");
  const future=await observe();
  assert.equal(future.waiting,current.waiting+1);
  assert.equal(future.oldest_waiting_hours,current.oldest_waiting_hours);
  assert.equal(future.eligible,current.eligible);
  await pg.exec("UPDATE games SET last_enriched_at='2020-01-01' WHERE title='10'");
  await pg.exec("UPDATE games SET rawg_id=NULL,steam_app_id=10 WHERE title='10'; UPDATE games SET igdb_id=NULL WHERE title IN ('11','12'); UPDATE games SET rawg_id=NULL WHERE title='11'");
  const split=await rotationReach({begin:(mode,fn)=>pg.transaction(tx=>
    fn(async parts=>(await tx.query(parts[0])).rows))});
  assert.deepEqual([split.rawg_only,split.igdb_only,split.missing_both,split.paired_without_rawg],[1,1,1,1]);
  assert.deepEqual(await titles(full),['14']);
});

test('mapped observation writer budgets both RAWG endpoints including retries', () => {
  const request = { compact:false, observationsOnly:true, igdbId:31,
    rotationEvidence:new Map([[31,{id:31}]]), attempts:3 };
  const rawg = left => (host,n) => !host.includes('rawg') || n<=left;
  assert.equal(refreshAdmission(request,rawg(6)),'run');
  assert.equal(refreshAdmission(request,rawg(5)),'deferFull');
  assert.equal(refreshAdmission({...request,observationsOnly:false},rawg(6)),'deferFull');
  assert.equal(refreshAdmission({...request,igdbId:null},rawg(6)),'deferFull');
  assert.equal(refreshAdmission({...request,expired:true},rawg(250)),'stop');
  assert.equal(refreshAdmission(request,host=>!host.includes('steam')),'stop');
  // Replay the morning slot's ten absent IGDB records. Keep all 124
  // positions, without counting rejected identities or assuming success.
  let left=250;
  for (let i=0; i<124; i++) {
    assert.equal(refreshAdmission(request,rawg(left)),'run');
    if (i>=10) left-=2;
  }
  assert.equal(left,22);
});

test('45-day projection accounts for expiries, growth, unreachable games and snapshot drift', () => {
  const row = {total:100,fresh:10,day:2,week:2,expiring_day:8,expiring_week:8,
    journal_bytes:100,unsealed:0,expiring:[8,...Array(43).fill(0),2]};
  const reach = {total:100,eligible:81};
  const slow = rotationOutlook(row,reach);
  assert.equal(slow.horizon[0].ceiling,2);
  assert.equal(slow.horizon[44].ceiling,12);
  const fast = rotationOutlook(row,reach,{weekly:70,growth:7});
  assert.deepEqual(fast.horizon[44],{days:45,population:145,expires:2,ceiling:126,gap:19});
  assert.equal(fast.required,4);
  assert.equal(rotationOutlook(row,{...reach,total:101}).blocked,null);
  assert.equal(rotationOutlook(row,null).blocked,null);
  assert.equal(rotationOutlook(row,null).horizon[44].ceiling,12);
  assert.throws(()=>rotationOutlook({...row,expiring:[]},reach));
  assert.throws(()=>rotationOutlook(row,reach,{growth:-1}));
});

test('growth stress keeps blocked games in the denominator and budgets cross-day repeats separately', () => {
  const journal = {total:8364,fresh:676,day:216,week:676,expiring_day:0,expiring_week:0,
    journal_bytes:100,unsealed:0,expiring:[...Array(43).fill(0),460,216]};
  assert.deepEqual(rotationGrowthStress(journal,{total:8364,eligible:8200}),{
    admissionsPerDay:2,population:8454,required:188,weeklyPaceGap:4109,dailyPaceGap:164,
    identityFloor:164,capacityShortfall:0,repeatAllowance:1266,
  });
  const slow=rotationGrowthStress({...journal,day:186},{total:8363,eligible:8200});
  assert.equal(slow.identityFloor,null);
  assert.equal(slow.repeatAllowance,0);
  assert.equal(slow.capacityShortfall,84);
  assert.equal(slow.dailyPaceGap,84);
  assert.equal(rotationGrowthStress({...journal,day:0},null).dailyPaceGap,8454);
});

test('journal count and proof use independent statement budgets on one snapshot and fail together', async () => {
  const proof = {fresh:0,day:0,week:0,expiring_day:0,expiring_week:0,journal_bytes:20,
    storage:{entries:0,leases24h:0,leases7d:0,games7d:0,unsealed:0},expiry_days:null};
  const run = (failure, row = proof) => {
    const calls = [];
    const result = inspectRotationJournal({ begin: async (mode, fn) => {
      assert.equal(mode, 'isolation level repeatable read read only');
      return fn(async ([query]) => {
        calls.push(query);
        if (calls.length === failure) throw Object.assign(new Error('statement timeout'), {code:'57014'});
        if (calls.length === 1) {
          assert.match(query, /1200ms/);
          assert.match(query, /4500ms/);
          return [];
        }
        if (calls.length === 2) {
          assert.match(query, /WITH verified/);
          assert.doesNotMatch(query, /AS total/);
          return [row];
        }
        assert.match(query, /count\(id\)::int AS total FROM public.games/);
        return [{total:8364}];
      });
    }});
    return {result,calls};
  };
  for (const failure of [2,3]) {
    const {result,calls} = run(failure);
    await assert.rejects(result, {code:'57014'});
    assert.equal(calls.length, failure);
  }
  await assert.rejects(run(0,{...proof,fresh:1}).result,/Incomplete journal/);
  const empty = await run(0).result;
  assert.equal(empty.unproven,8364);
  assert.deepEqual(empty.weeklyLeases,{total:0,distinct:0,repeated:0});
  for(const fields of [{games7d:1},{leases7d:1},{games7d:null},{leases7d:-1},{entries:1,leases24h:1}])
    await assert.rejects(run(0,{...proof,storage:{...proof.storage,...fields}}).result,/Invalid weekly lease/);
  assert.deepEqual(empty.expiring,Array(45).fill(0));
});

test('storage forecast includes all leases without inflating freshness or assuming a purge', () => {
  const r={journal_bytes:220000,journal_limit:10120000,unsealed:1,fresh:190,required_per_day:186};
  const sample={entries:220,leases24h:198};
  assert.deepEqual(journalRunway(r,sample),
    {entries:220,leases24h:198,remaining:9900000,daily:220,perEntry:1000,days:45});
  assert.equal(journalRunway({...r,journal_bytes:220001},sample).days,44);
  assert.equal(journalRunway({...r,journal_limit:219999},sample).days,0);
  assert.equal(journalRunway({...r,required_per_day:240},sample).daily,240);
  assert.equal(journalRunway(r,{entries:300,leases24h:256}).daily,256);
  assert.equal(journalRunway({...r,fresh:0,unsealed:0},{entries:0,leases24h:0}).days,null);
  for (const fields of [{entries:190,leases24h:0},{leases24h:221},{entries:NaN},{leases24h:-1}])
    assert.throws(()=>journalRunway(r,{...sample,...fields}),/Invalid journal storage/);
});
