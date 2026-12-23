import assert from 'node:assert/strict';
import test from 'node:test';
import { steamRefreshPriority, reviewedSteamNominations } from './steam-refresh-priority.mjs';

const options = {excluded: ['x1','x2','x3','x4','x5','x6','x7'], batchLimit: 124,
  rotation: {games: 124, fullOnly: true}};
const priority = ['a','b','c','d'].map(id => ({id}));

function fixture(ids,nominations=[]) {
  return function sql(parts, ...args) {
    if (!args.length) return parts[0].replace(/\s+/g, " "); // ownedRotationCandidate
    const [excluded, ownership, limit] = args;
    const query = parts.join('?');
    assert.deepEqual(excluded, options.excluded);
    if (query.includes('WITH observed')) return nominations.map(id=>({id}));
    assert.match(query, /g.id <> ALL\(\?::uuid\[\]\)/);
    assert.match(query, /q.status='prepared' AND q.lease_id IS NULL AND q.lease_until IS NULL/);
    assert.match(query, /q.expires_at>statement_timestamp\(\)/);
    assert.match(query, /q.observation->>'sourceRevision'=g.updated_at::text/);
    assert.match(query, /q.observation->>'appId'=g.steam_app_id::text/);
    assert.match(query, /g.is_refreshing IS FALSE/);
    assert.match(query, /s.failures=0 OR s.next_attempt_at<=statement_timestamp\(\)/);
    assert.match(query, /g.steam_total_count<>g.review_count/);
    assert.match(ownership, /NOT EXISTS .*scoped_withdrawal w WHERE w.game_id=g.id/);
    for (const [name, field] of [['rawg','rawg_id'], ['igdb','igdb_id'], ['steam','steam_app_id']]) {
      assert.ok(ownership.includes(name+".game_id=g.id AND "+name+".source_name='"+name+"' AND "+
        name+".source_game_id=g."+field+"::text"));
      assert.ok(query.includes('NOT EXISTS (SELECT FROM public.games o WHERE o.'+field+'=g.'+field+' AND o.id<>g.id)'));
    }
    assert.match(query, /ORDER BY q.expires_at, q.game_id LIMIT \?/);
    assert.ok(limit <= 4);
    return ids.slice(0,limit).map(id => ({id}));
  };
}

test('fills only priority positions, deduplicating against urgent rows in original order', async () => {
  const selected = await steamRefreshPriority(fixture(['c','e']), priority, options);
  assert.deepEqual(selected.map(row => row.id), ['c','e','a','b']);
  assert.deepEqual(priority.map(row => row.id), ['a','b','c','d']);
});

test('preserves 120 deep rotation places and never requests more than four Steam rows', async () => {
  for (const batchLimit of [121,122,123,124,125]) {
    const selected = await steamRefreshPriority(fixture(['e','f','g','h','i']), priority, {...options,batchLimit});
    assert.equal(selected.length, Math.min(4, batchLimit-120));
  }
});

test('empty prepared queue preserves urgent selection, other modes skip the queue entirely', async () => {
  assert.equal(await steamRefreshPriority(fixture([]), priority, options), priority);
  for (const change of [{batchLimit:120},{excluded:[]},{rotation:null},{rotation:{fullOnly:false}}]) {
    assert.equal(await steamRefreshPriority(assert.fail, priority, {...options,...change}), priority);
  }
  await assert.rejects(steamRefreshPriority(assert.fail, priority, {...options,excluded:['x']}), /exclusions/);
});

test('reviewed nominations pin ownership and expire without querying the database',async()=>{
  const at = Date.parse('2026-12-24T06:47Z');
  const sql=(parts,...args)=>{
    if (!args.length) return parts[0];
    assert.deepEqual(args[0],options.excluded);
    assert.match(args[1],/scoped_withdrawal/);
    const query=parts.join('?');
    for(const field of ['g.updated_at=a.revision','s.next_attempt_at<=statement_timestamp()',
      'a.positives,a.total,a.total','o.rawg_id=g.rawg_id','o.steam_app_id=g.steam_app_id','o.igdb_id=g.igdb_id'])
      assert.ok(query.includes(field));
    assert.doesNotMatch(query,/933110|1085660|UPDATE |INSERT /i);
    return [{id:'x'}];
  };
  assert.deepEqual(await reviewedSteamNominations(sql,options.excluded,at),[{id:'x'}]);
  for (const time of [NaN,0,Date.parse('2026-12-25T16:30Z')])
    assert.deepEqual(await reviewedSteamNominations(assert.fail,options.excluded,time),[]);
  await assert.rejects(reviewedSteamNominations(assert.fail, [], at),/exclusions/);
});

test('temporary Steam selection does not expand the lease budget or repeat a prior candidate', async t=>{
  t.mock.method(Date,'now',()=>Date.parse('2026-12-24T06:47Z'));
  const rows=await steamRefreshPriority(fixture(['x','a','b','c'],['x','y']),priority,options);
  assert.deepEqual(rows.map(row=>row.id),['x','y','a','b']);
});
