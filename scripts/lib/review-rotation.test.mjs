import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reviewWindow, reviewOrder, reviewCoverage, inspectReviewSnapshot } from './review-rotation.mjs';

const env = { PRIMARY_JOB: 'refresh-player-counts', CATALOGUE_BOUNDED_STEAM_REVIEWS: 'true',
  STEAM_REVIEW_ROTATION: 'v1', STEAM_REVIEW_CLAIMED: 'true', CATALOGUE_SCOPED_PUBLICATION_HOLD: 'false',
  CATALOGUE_PUBLISHER_ENABLED: 'true', CATALOGUE_PLAYER_CRON_ENABLED: 'true', CATALOGUE_ADAPTIVE_STEAM_ENABLED: 'true' };
const start = Date.parse('2026-12-17T01:13:00.000Z');
const slot = t => ({ ...env, AUTOMATIC_SLOT: new Date(t).toISOString() });

test('review expansion requires claimed, fresh, pressure-cleared hourly slots and no publication hold', () => {
  assert.equal(reviewWindow(slot(start), start).cap, 16);
  for (const flag of Object.keys(env)) {
    assert.equal(reviewWindow({ ...slot(start), [flag]: undefined }, start), null);
  }
  assert.equal(reviewWindow({ ...slot(start), CATALOGUE_SCOPED_PUBLICATION_HOLD:'true' }, start), null);
  assert.equal(reviewWindow(slot(start), start + 31*60_000), null);
  assert.equal(reviewWindow(slot(start), start-1), null);
});

test('every UUID belongs to exactly one shard, including both ends, and a late slot leaves no permanent gap', () => {
  const windows=[];
  for(let i=0;windows.length<254 && i<300;i++){
    const t=start+i*3600000;
    const w=reviewWindow(slot(t),t);
    if(w) windows.push(w);
  }
  assert.equal(windows.length,254);
  const first=windows.slice(0,127);
  assert.deepEqual(first, windows.slice(127));
  assert.equal(new Set(first.map(w=>w.shard)).size,127);
  const big = id=>BigInt('0x'+id.replaceAll('-',''));
  let expected=0n;
  for (const w of first.sort((a,b)=>a.shard-b.shard)) {
    assert.equal(big(w.after),expected);
    expected=big(w.last)+1n;
  }
  assert.equal(expected,1n<<128n);
});

test('prior attempts rotate behind missing observations and held failures are not requested', () => {
  const games=Array.from({length:49},(_,i)=>({id:String(i)}));
  const states=[{game_id:'8', waiting:true}];
  for (let i=0;i<3;i++) {
    const chosen=reviewOrder(games,states).slice(0,16);
    assert.equal(chosen.length,16);
    for(const g of chosen){
      assert(!states.some(s=>s.game_id===g.id));
      states.push({game_id:g.id,attempted_at:start+i*3600000});
    }
  }
  assert.equal(states.length,49);
});

test('coverage treats missing and stale excerpts separately from successful runs',async()=>{
  const seen=[];
  let reads=0;
  const result=await reviewCoverage(async(parts,lower)=>{
    const query=parts.join('?');
    if (++reads===1) {
      assert.match(query,/DECLARE steam_review_coverage NO SCROLL CURSOR WITHOUT HOLD/);
      const legacy=lower;
      assert.ok(legacy.includes('counter-strike-global-offensive:730'));
      assert.ok(legacy.every(key=>/^[a-z0-9-]+:[1-9][0-9]*$/.test(key)));
      assert.match(query,/g.slug=split_part\(legacy.key, ':', 1\)/);
      assert.match(query,/g.steam_app_id=split_part\(legacy.key, ':', 2\)::integer/);
      assert.match(query,/id NOT IN \(SELECT id FROM excluded\) AS eligible/);
      assert.match(query,/count\(\*\) FILTER \(WHERE eligible\) OVER \(PARTITION BY steam_app_id\)/);
      assert.match(query,/GROUP BY source_game_id HAVING count\(\*\)=1/);
      assert.match(query,/inventory AS MATERIALIZED/);
      assert.match(query,/NOT g.eligible OR g.n<>1 OR m.owner IS DISTINCT FROM g.id/);
      assert.match(query,/scoped_withdrawal w WHERE w.game_id=g.id/);
      assert.match(query,/attempted_at>now\(\)/);
      assert.match(query,/checked AS MATERIALIZED/);
      assert.match(query,/game_id BETWEEN r.lo AND r.hi/);
      assert.match(query,/g.verified AND c.complete AND c.lo=g.steam_app_id AND c.hi=g.steam_app_id AND c.newest<=now\(\)/);
      for (const match of query.matchAll(/'excerpts-\d', '([^']+)'::uuid, '([^']+)'::uuid/g)) {
        seen.push(match.slice(1));
      }
      return [];
    }
    if (reads===8) {
      assert.equal(query,'CLOSE steam_review_coverage');
      return [];
    }
    assert.equal(query,'FETCH NEXT FROM steam_review_coverage');
    if (reads===2) return [{part:'ownership',total:5314,unverified:77}];
    if (reads===5) return [{part:'inventory',total:5314,failed:6,unattended:14}];
    if (reads>=6) return [{part:'excerpts-'+(reads-3),cached:0,fresh45:0,fresh72:0,week:0,oldest_hours:null}];
    const counts = reads===3
      ? {cached:1484,fresh45:11,week:6,oldest_hours:419}
      : {cached:1450,fresh45:14,week:6,oldest_hours:81};
    return [{...counts,part:'excerpts-'+(reads-2),fresh72:2}];
  });
  assert.equal(reads,8);
  assert.equal(result.total,5314);
  assert.equal('rejected' in result,false);
  assert.deepEqual(seen,[
    ['00000000-0000-0000-0000-000000000000','3fffffff-ffff-ffff-ffff-ffffffffffff'],
    ['40000000-0000-0000-0000-000000000000','7fffffff-ffff-ffff-ffff-ffffffffffff'],
    ['80000000-0000-0000-0000-000000000000','bfffffff-ffff-ffff-ffff-ffffffffffff'],
    ['c0000000-0000-0000-0000-000000000000','ffffffff-ffff-ffff-ffff-ffffffffffff'],
  ]);
  assert.equal(result.oldest_hours,419);
  assert.equal(result.failed,6);
  assert.equal(result.fresh72,4);
  assert.equal(result.unattended,14);
  assert.equal(result.unverified,77);
  assert.equal(result.backlog,5289);
  assert.equal(result.missingOrInconsistent,2380);
  assert.equal(result.belowPace,true);
});

test('cancelled review observations are unavailable, never empty or successful', async () => {
  const cancelled = Object.assign(new Error('cancelled'), {code:'57014'});
  const tx = {begin: async (_, fn) => {
    assert.equal(typeof fn, "function");
    throw cancelled;
  }};
  assert.equal(await inspectReviewSnapshot(tx), null);
  const denied = Object.assign(new Error('denied'), {code:'42501'});
  await assert.rejects(inspectReviewSnapshot({begin: async () => { throw denied; }}), denied);
  const complete = {total:0, fresh45:0};
  assert.equal(await inspectReviewSnapshot({begin: async () => complete}), complete);
});

test('a cancelled second fetch invalidates the complete observation', async () => {
  let calls = 0;
  const tx = {begin: (_,fn) => fn(async strings => {
    if (strings[0].includes("set_config")) return [];
    if (++calls === 1) return [];
    if (calls === 2) return [{part:'inventory',total:1,failed:0,unattended:1}];
    if (calls === 3) throw Object.assign(new Error('cancelled'), {code:'57014'});
    assert.fail('Unexpected retry or partial observation');
  })};
  assert.equal(await inspectReviewSnapshot(tx), null);
  assert.equal(calls, 3);
});

test('missing or contradictory aggregates and excess cache counts cannot be reported as coverage',async()=>{
  const inventory={part:'inventory',total:2,failed:0,unattended:0};
  const ownership={part:'ownership',total:2,unverified:1};
  const sample={cached:1,fresh72:0,fresh45:0,week:0,oldest_hours:1200};
  const empty={cached:0,fresh72:0,fresh45:0,week:0,oldest_hours:null};
  for (const second of [undefined,inventory,{...ownership,total:3},{...ownership,unverified:null},
    {...ownership,unverified:-1},{...ownership,unverified:3},ownership]) {
    let calls=0;
    await assert.rejects(reviewCoverage(async()=>{
      if (++calls===2) return [inventory];
      if (calls===3) return second ? [second] : [];
      return [{part:'excerpts-'+(calls-3),...sample}];
    }),second===ownership ? /Inconsistent Steam/ : /Invalid Steam/);
    assert.equal(calls,8);
  }
  for (const defect of [{part:'excerpts-2'},{week:2},{cached:NaN},{fresh72:1},
    {oldest_hours:null},{oldest_hours:-1},{cached:0}]) {
    const parts=[inventory,ownership,{part:'excerpts-1',...sample,...defect},
      ...[2,3,4].map(i=>({part:'excerpts-'+i,...empty}))];
    await assert.rejects(reviewCoverage(async ([sql])=>sql.startsWith('FETCH')?[parts.shift()]:[]),
      /Invalid Steam excerpt/);
  }
});

test('PostgreSQL coverage rejects shared owners across partitions, missing claims and future excerpts', async t => {
  const {createRequire} = await import('node:module');
  let PGlite;
  try { ({PGlite} = createRequire(import.meta.url)('@electric-sql/pglite')); }
  catch (e) {
    if (e.code !== 'MODULE_NOT_FOUND') throw e;
    t.skip('Optional disposable PostgreSQL fixture requires @electric-sql/pglite');
    return;
  }
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    CREATE SCHEMA catalogue_mutation;
    CREATE TABLE catalogue_mutation.scoped_withdrawal(game_id uuid PRIMARY KEY);
    CREATE TABLE games(id uuid PRIMARY KEY, steam_app_id integer, slug text);
    CREATE TABLE game_sources(game_id uuid, source_name text, source_game_id text);
    CREATE TABLE steam_review_refresh_state(game_id uuid, failures integer, attempted_at timestamptz);
    CREATE TABLE steam_reviews(game_id uuid, steam_app_id integer, fetched_at timestamptz);
    INSERT INTO games SELECT (to_hex(i)||repeat('0',31))::uuid, CASE WHEN i=9 THEN 1 ELSE i END, 'test-'||i
      FROM unnest(ARRAY[1,2,3,9,10,11]) i;
    INSERT INTO game_sources SELECT id,'steam',steam_app_id::text FROM games WHERE slug NOT IN ('test-9','test-3');
    INSERT INTO steam_reviews SELECT id,steam_app_id,now()+CASE steam_app_id WHEN 10 THEN interval '1 hour'
      WHEN 11 THEN interval '-30 days -23 hours -30 minutes' ELSE interval '-2 hours' END FROM games;
    INSERT INTO steam_review_refresh_state SELECT id,1,now() FROM games WHERE slug='test-3';
  `);
  const tx = async (parts,...values) => {
    const query = parts.reduce((s,part,i) => s+(i?'$'+i:'')+part,'');
    return (await db.query(query,values)).rows;
  };
  await db.exec('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  const row = await reviewCoverage(tx);
  assert.deepEqual(row, {total:6,unverified:3,failed:1,unattended:5,cached:2,
    fresh72:1,fresh45:2,week:1,oldest_hours:744,backlog:4,missingOrInconsistent:4,belowPace:false});
  assert.deepEqual(await reviewCoverage(tx),row); // The first cursor was closed.
  await db.exec('ROLLBACK');
  await db.exec(`
    INSERT INTO catalogue_mutation.scoped_withdrawal SELECT id FROM games WHERE slug IN ('test-2','test-9');
    INSERT INTO games VALUES
      (gen_random_uuid(),730,'counter-strike-global-offensive'),
      (gen_random_uuid(),730,'test-current'),
      (gen_random_uuid(),42,'duplicate'),(gen_random_uuid(),43,'disputed'),
      (gen_random_uuid(),44,'null-owner'),(gen_random_uuid(),45,'null-date'),
      (gen_random_uuid(),46,'null-app'),(gen_random_uuid(),NULL,'unmapped'),
      (gen_random_uuid(),0,'zero'),(gen_random_uuid(),-1,'negative');
    INSERT INTO game_sources SELECT id,'steam',steam_app_id::text FROM games
      WHERE slug IN ('test-current','duplicate','disputed','null-date','null-app');
    INSERT INTO game_sources SELECT id,'steam','42' FROM games WHERE slug='duplicate';
    INSERT INTO game_sources SELECT id,'steam','43' FROM games WHERE slug='test-current';
    INSERT INTO game_sources VALUES (NULL,'steam','44'),(NULL,'steam',NULL);
    INSERT INTO steam_reviews SELECT id,steam_app_id,now() FROM games WHERE slug NOT LIKE 'test-%' OR slug='test-current';
    INSERT INTO steam_reviews SELECT id,45,NULL FROM games WHERE slug='null-date';
    INSERT INTO steam_reviews SELECT id,NULL,now() FROM games WHERE slug='null-app';
  `);
  await db.exec('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  // The withdrawn rival still blocks app 1. The legacy 730 listing does
  // not block its current owner. Only that owner and test-11 have valid caches.
  assert.deepEqual(await reviewCoverage(tx),{...row,total:13,unverified:8,unattended:12,
    backlog:11,missingOrInconsistent:11,belowPace:true});
  await db.exec('ROLLBACK');
});

test('review deadline preserves the separate job receipt and never retries', async () => {
  for (const code of ['25P04','57014','42501']) {
    let calls=0;
    const failure=Object.assign(new Error('deadline or denial'),{code});
    const pending=inspectReviewSnapshot({begin:async (mode,read)=>{
      assert.equal(mode,'isolation level repeatable read read only');
      ++calls;
      let queries=0;
      return read(async strings=>{
        if (++queries===1) {
          assert.match(strings[0],/250ms.*1200ms.*4500ms/s);
          return [];
        }
        throw failure;
      });
    }});
    if (code==='42501') await assert.rejects(pending,failure);
    else assert.equal(await pending,null);
    assert.equal(calls,1);
  }
});

test('health diagnostics locate a deadline without logging IDs, raw errors or partial results', async () => {
  for (const [index,stage] of ['begin','inventory-open','fetch-1','fetch-2','fetch-3',
    'fetch-4','fetch-5','fetch-6','inventory-close','commit'].entries()) {
    const observations = [];
    let calls = 0;
    const deadline = () => { throw Object.assign(new Error('sensitive details'), {code:'57014'}); };
    const sql = {begin: async (_, read) => {
      await read(async () => {
        if (calls++ === index) deadline();
        if (calls === 3) return [{part:'inventory',total:1,failed:0,unattended:1}];
        if (calls === 4) return [{part:'ownership',total:1,unverified:1}];
        return [{part:'excerpts-'+(calls-4),cached:0,fresh72:0,fresh45:0,week:0,oldest_hours:null}];
      });
      deadline();
    }};
    assert.equal(await inspectReviewSnapshot(sql, event => observations.push(event)), null);
    assert.equal(observations.length,1);
    const [event]=observations;
    assert.deepEqual(Object.keys(event).sort(),['code','elapsedMs','stage','stageMs']);
    assert.equal(event.stage,stage);
    assert.equal(event.code,'57014');
    assert.ok(Number.isInteger(event.stageMs) && event.stageMs>=0 && event.elapsedMs>=event.stageMs);
    assert.equal(calls,Math.min(index+1,9));
  }
});
