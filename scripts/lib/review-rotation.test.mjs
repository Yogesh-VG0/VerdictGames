import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reviewWindow, reviewOrder, reviewCoverage, inspectReviewCoverage } from './review-rotation.mjs';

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
  const result=await reviewCoverage(async(parts,legacy)=>{
    const query=parts.join('?');
    assert.ok(legacy.includes('counter-strike-global-offensive:730'));
    assert.ok(legacy.every(key=>/^[a-z0-9-]+:[1-9][0-9]*$/.test(key)));
    assert.match(query,/g.slug=split_part\(legacy.key, ':', 1\)/);
    assert.match(query,/g.steam_app_id=split_part\(legacy.key, ':', 2\)::integer/);
    assert.match(query,/id NOT IN \(SELECT id FROM excluded\) AS eligible/);
    assert.match(query,/count\(\*\) FILTER \(WHERE eligible\) OVER \(PARTITION BY steam_app_id\)/);
    assert.match(query,/GROUP BY source_game_id HAVING count\(\*\)=1/);
    assert.match(query,/CASE WHEN g.eligible AND g.n=1 AND m.owner IS NOT NULL/);
    assert.match(query,/attempted_at>now\(\)/);
    return [{total:5314,cached:2934,fresh45:25,week:12,unverified:77}];
  });
  assert.equal(result.unverified,77);
  assert.equal(result.backlog,5289);
  assert.equal(result.missingOrInconsistent,2380);
  assert.equal(result.belowPace,true);
});

test('cancelled review observations are unavailable, never empty or successful', async () => {
  const cancelled = Object.assign(new Error('cancelled'), {code:'57014'});
  const tx = {savepoint: async fn => {
    assert.equal(fn, reviewCoverage);
    throw cancelled;
  }};
  assert.equal(await inspectReviewCoverage(tx), null);
  const denied = Object.assign(new Error('denied'), {code:'42501'});
  await assert.rejects(inspectReviewCoverage({savepoint: async () => { throw denied; }}), denied);
  const complete = {total:0, fresh45:0};
  assert.equal(await inspectReviewCoverage({savepoint: async () => complete}), complete);
});
