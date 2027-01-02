import {measureReviewPartition,combineReviewPartitions} from './review-incremental-coverage.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reviewCompanionSource, reviewWindow, reviewOrder, reviewCoverage, inspectReviewSnapshot } from './review-rotation.mjs';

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
  const rejected=Array.from({length:77},(_,i)=>String(i));
  let reads=0;
  const result=await reviewCoverage(async(parts,lower,upper,reviewLower,reviewUpper,excluded)=>{
    const query=parts.join('?');
    if (++reads===1) {
      const legacy=lower;
      assert.ok(legacy.includes('counter-strike-global-offensive:730'));
      assert.ok(legacy.every(key=>/^[a-z0-9-]+:[1-9][0-9]*$/.test(key)));
      assert.match(query,/g.slug=split_part\(legacy.key, ':', 1\)/);
      assert.match(query,/g.steam_app_id=split_part\(legacy.key, ':', 2\)::integer/);
      assert.match(query,/id NOT IN \(SELECT id FROM excluded\) AS eligible/);
      assert.match(query,/count\(\*\) FILTER \(WHERE eligible\) OVER \(PARTITION BY steam_app_id\)/);
      assert.match(query,/WHERE NOT eligible OR n<>1/);
      assert.doesNotMatch(query,/game_sources/);
      assert.match(query,/attempted_at>now\(\)/);
      assert.doesNotMatch(query,/BETWEEN|steam_reviews/);
      return [{total:5314,failed:6,unattended:14,rejected}];
    }
    if (reads===2) {
      assert.match(query,/m.source_name='steam' AND m.source_game_id COLLATE "C"=g.steam_app_id::text/);
      assert.match(query,/HAVING count\(\*\)<>1 OR NOT bool_and\(m.game_id IS NOT DISTINCT FROM g.id\)/);
      assert.doesNotMatch(query,/BETWEEN|steam_reviews/);
      return [{mismatched:[rejected[0]]}];
    }
    seen.push([lower,upper]);
    assert.deepEqual([reviewLower,reviewUpper],[lower,upper]);
    assert.doesNotMatch(query,/ORDER BY game_id/i,'Allow hash aggregation without forcing a sorted range scan');
    assert.match(query,/inventory AS MATERIALIZED/);
    assert.match(query,/WHERE id BETWEEN \?::uuid AND \?::uuid AND steam_app_id>0/);
    assert.match(query,/JOIN inventory g ON g.id=c.game_id/);
    assert.deepEqual(excluded,rejected);
    assert.match(query,/game_id BETWEEN \?::uuid AND \?::uuid/);
    assert.match(query,/g.id NOT IN \(SELECT unnest\(\?::uuid\[\]\)\)/);
    assert.match(query,/c.complete AND c.lo=g.steam_app_id AND c.hi=g.steam_app_id AND c.newest<=now\(\)/);
    assert.doesNotMatch(query,/game_sources|steam_review_refresh_state|owners/);
    if (seen.length>2) return [{cached:0,fresh45:0,fresh72:0,week:0,oldest_hours:null}];
    const counts = seen.length===1
      ? {cached:1484,fresh45:11,week:6,oldest_hours:419}
      : {cached:1450,fresh45:14,week:6,oldest_hours:81};
    return [{...counts,fresh72:2}];
  });
  assert.equal(reads,6);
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

test('a cancelled second half invalidates the complete observation', async () => {
  let calls = 0;
  const tx = {begin: (_,fn) => fn(async strings => {
    if (strings[0].includes("set_config")) return [];
    if (++calls === 1) return [{total:1,failed:0,unattended:1,rejected:[]}];
    if (calls === 2) return [{mismatched:[]}];
    if (calls === 4) throw Object.assign(new Error('cancelled'), {code:'57014'});
    return [{total:1,cached:0,unverified:1,fresh72:0,fresh45:0,week:0,failed:0,unattended:1,oldest_hours:null}];
  })};
  assert.equal(await inspectReviewSnapshot(tx), null);
  // All four ranges are queued on the same transaction before cancellation.
  assert.equal(calls, 6);
});

test('a cache count exceeding verified owners cannot be reported as coverage',async()=>{
  let calls=0;
  await assert.rejects(reviewCoverage(async()=>++calls===1
    ? [{total:2,failed:0,unattended:0,rejected:['one']}]
    : calls===2 ? [{mismatched:[]}]
    : [{cached:1,fresh72:0,fresh45:0,week:0,oldest_hours:1200}]),/Inconsistent Steam/);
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
    INSERT INTO games VALUES
      ('3fffffff-ffff-ffff-ffff-ffffffffffff',41,'edge-left'),
      ('40000000-0000-0000-0000-000000000000',42,'edge-right'),
      ('ffffffff-ffff-ffff-ffff-ffffffffffff',43,'edge-last');
    INSERT INTO game_sources SELECT id,'steam',steam_app_id::text FROM games WHERE slug LIKE 'edge-%';
    INSERT INTO steam_reviews SELECT id,steam_app_id,now()-interval '1 hour' FROM games WHERE slug LIKE 'edge-%';
    INSERT INTO steam_reviews SELECT id,999,now() FROM games WHERE slug='edge-right';
    INSERT INTO steam_reviews SELECT id,steam_app_id,NULL FROM games WHERE slug='edge-last';
  `);
  await db.exec('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  const row = await reviewCoverage(async (parts,...values) => {
    const query = parts.reduce((s,part,i) => s+(i?'$'+i:'')+part,'');
    return (await db.query(query,values)).rows;
  });
  assert.deepEqual(row, {total:9,unverified:3,failed:1,unattended:8,cached:3,
    fresh72:2,fresh45:3,week:2,oldest_hours:744,backlog:6,missingOrInconsistent:6,belowPace:false});
  const read=async (parts,...values)=>(await db.query(
    parts.reduce((query,part,i)=>query+(i?'$'+i:'')+part,''),values)).rows;
  const parts=[];
  for(let part=0;part<16;part++)parts.push(await measureReviewPartition(read,part));
  const now=parts[0].at+1;
  const full=combineReviewPartitions(parts,now,1000);
  assert.equal(full.partitions,16);
  for(const [key,value] of Object.entries(full.totals))assert.equal(value,row[key],key);
  assert.equal(combineReviewPartitions(parts.slice(1),now,1000).totals,null);
  assert.equal(combineReviewPartitions(parts,now+1001,1000).totals,null);
  assert.equal(combineReviewPartitions(parts.map(p=>p.index===1?{...p,at:now+1}:p),now,1000).totals,null);

  await db.exec('ROLLBACK');
  await db.exec(`
    INSERT INTO game_sources SELECT id,'steam','2' FROM games WHERE slug='test-3';
    INSERT INTO game_sources SELECT id,'steam','42' FROM games WHERE slug='edge-right';
    INSERT INTO game_sources SELECT id,'other','43' FROM games WHERE slug='edge-right';
    UPDATE game_sources SET game_id=NULL WHERE source_game_id='41';
  `);
  const duplicate = await reviewCoverage(async (parts,...values) => {
    const query = parts.reduce((s,part,i) => s+(i?'$'+i:'')+part,'');
    return (await db.query(query,values)).rows;
  });
  assert.equal(duplicate.total,row.total);
  assert.equal(duplicate.unverified,row.unverified+3);
  assert.equal(duplicate.unattended,row.unattended);
  assert.equal(duplicate.failed,row.failed);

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

test('link a claimed review probe to its parent without labelling it a standalone slot', () => {
  const now = start + 3 * 3600000;
  const probe = { ...slot(now), GITHUB_ACTIONS: 'true', GITHUB_RUN_ID: '123',
    CATALOGUE_BUDGET_JOB: 'refresh-steam-reviews', CATALOGUE_SCOPED_PUBLICATION_HOLD: 'true' };
  const expected = { github_run_id: '123', parent_slot: probe.AUTOMATIC_SLOT };
  assert.deepEqual(reviewCompanionSource(probe, now), expected);
  assert.equal(reviewWindow(probe, now), null);
  for (const flag of ['GITHUB_ACTIONS', 'GITHUB_RUN_ID', 'CATALOGUE_BUDGET_JOB', 'PRIMARY_JOB',
    'STEAM_REVIEW_CLAIMED', 'CATALOGUE_BOUNDED_STEAM_REVIEWS', 'AUTOMATIC_SLOT']) {
    assert.deepEqual(reviewCompanionSource({ ...probe, [flag]: undefined }, now), {});
  }
  assert.deepEqual(reviewCompanionSource({ ...probe, GITHUB_RUN_ID: '123x' }, now), {});
  assert.deepEqual(reviewCompanionSource(probe, now + 31 * 60000), {});
  const offHour = { ...probe, AUTOMATIC_SLOT: slot(start).AUTOMATIC_SLOT };
  assert.deepEqual(reviewCompanionSource(offHour, start), {});
  assert.deepEqual(reviewCompanionSource({ ...offHour, ...env }, start),
    { ...expected, parent_slot: offHour.AUTOMATIC_SLOT });
});

test('automatic review window requires its own guard and caps writes at four',()=>{
  const start = Date.parse('2026-12-31T07:13:00Z');
  const env={...slot(start),STEAM_REVIEW_ROTATION:'auto4',STEAM_REVIEW_GUARD:'ready',
    CATALOGUE_SCOPED_PUBLICATION_HOLD:'true',CATALOGUE_PUBLISHER_ENABLED:'false'};
  assert.equal(reviewWindow(env,start)?.cap,4);
  for(const flag of ['STEAM_REVIEW_GUARD','CATALOGUE_PLAYER_CRON_ENABLED','CATALOGUE_BOUNDED_STEAM_REVIEWS','STEAM_REVIEW_CLAIMED'])
    assert.equal(reviewWindow({...env,[flag]:undefined},start),null);
});
