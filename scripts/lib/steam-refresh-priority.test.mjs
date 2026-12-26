import assert from 'node:assert/strict';
import test from 'node:test';
import { steamRefreshPriority, reviewedSteamNominations, overdueSteamDiscrepancies } from './steam-refresh-priority.mjs';

const options = {excluded: ['x1','x2','x3','x4','x5','x6','x7'], batchLimit: 124,
  rotation: {games: 124, fullOnly: true}};
const priority = ['a','b','c','d'].map(id => ({id}));

function fixture(ids,nominations=[],discrepancies=[]) {
  return function sql(parts, ...args) {
    if (!args.length) return parts[0].replace(/\s+/g, " "); // ownedRotationCandidate
    const [excluded, ownership, limit] = args;
    const query = parts.join('?');
    if (query.includes('WITH steam_window')) {
      assert.equal(args[1],options.excluded);
      return discrepancies.slice(0,args[4]).map(id=>({id}));
    }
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
      assert.ok(ownership.includes('NOT EXISTS (SELECT FROM public.games o WHERE o.'+field+'=g.'+field+' AND o.id<>g.id)'));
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
    const query=parts.join('?')+args[1];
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

test('unqueued Steam conflicts use at most two places after reviewed work without displacing oldest rotation',async()=>{
  const queue=fixture([],[],['x','y','z']);
  const choose=async (sql,batchLimit=124)=>(await steamRefreshPriority(sql,priority,{...options,batchLimit})).map(row=>row.id);
  assert.deepEqual(await choose(queue),['x','y','a','b']);
  assert.deepEqual(await choose(queue,121),['x']);
  assert.deepEqual(await choose(fixture(['u','v','w'],[],['x','y'])),['u','v','w','x']);
  assert.deepEqual(await choose(fixture(['u','v','w','z'],[],['x','y'])),['u','v','w','z']);
  assert.deepEqual(await choose(fixture([],[],['d','a'])),['d','a','b','c']);
});

test('the Steam cursor is stable inside a slot, advances through prefixes and never widens its budget',async()=>{
  const starts=new Set();
  const sql=(parts,...args)=>{
    if (!args.length) return parts[0];
    const [start,withdrawn,legacy,owner,limit]=args;
    assert.match(start,/^[0-9a-f]{4}0000-0000-0000-0000-000000000000$/);
    assert.equal(withdrawn,options.excluded);
    assert.ok(legacy.includes('counter-strike-global-offensive:730'));
    assert.match(owner,/scoped_withdrawal/);
    assert.match(parts.join('?'),/ORDER BY id LIMIT 192/);
    assert.equal(limit,2);
    starts.add(start);
    return start;
  };
  for (let slot=0;slot<81;slot++) {
    const at=slot*43_200_000;
    assert.equal(await overdueSteamDiscrepancies(sql,options.excluded,2,at),
      await overdueSteamDiscrepancies(sql,options.excluded,2,at+43_199_999));
  }
  assert.equal(starts.size,80);
  assert.equal(await overdueSteamDiscrepancies(sql,options.excluded,2,80*43_200_000),
    '00000000-0000-0000-0000-000000000000');
  for (const count of [0,3,NaN]) await assert.rejects(overdueSteamDiscrepancies(assert.fail,options.excluded,count),/scope/);
  await assert.rejects(overdueSteamDiscrepancies(assert.fail,[],1),/scope/);
  await assert.rejects(overdueSteamDiscrepancies(assert.fail,options.excluded,1,NaN),/scope/);
});

test('PostgreSQL admits only uniquely owned, overdue and unqueued Steam discrepancies',async t=>{
  const {createRequire}=await import('node:module');
  let PGlite;
  try { ({PGlite}=createRequire(import.meta.url)('@electric-sql/pglite')); }
  catch (error) {
    if (error.code!=='MODULE_NOT_FOUND') throw error;
    t.skip('Optional isolated PostgreSQL fixture requires @electric-sql/pglite');
    return;
  }
  const pg=new PGlite();
  t.after(()=>pg.close());
  const sql=(parts,...args)=>({parts,args});
  function build(query,values=[]) {
    const text=query.parts.reduce((s,part,i)=>{
      if(!i) return part;
      const arg=query.args[i-1];
      return s+(arg?.parts?build(arg,values).text:'$'+values.push(arg))+part;
    },'');
    return {text,values};
  }
  const id=n=>'00000000-0000-0000-0000-'+String(n).padStart(12,'0');
  const statement=build(await overdueSteamDiscrepancies(sql,[1,24,25,26,27,28,29].map(id),2,0));
  await pg.exec(`
    CREATE SCHEMA catalogue_mutation;
    CREATE SCHEMA catalogue_score_maintenance;
    CREATE TABLE games(id uuid PRIMARY KEY,slug text,title text,steam_app_id int,rawg_id int,igdb_id int,
      last_enriched_at timestamptz,score_source text,steam_positive_count int,steam_total_count int,
      review_count int,is_adult boolean,is_provisional boolean,manual_score int,is_refreshing boolean,
      release_date date,release_status text);
    CREATE TABLE maintenance_item_due_state(game_id uuid,job text,next_attempt_at timestamptz);
    CREATE TABLE game_sources(game_id uuid,source_name text,source_game_id text);
    CREATE TABLE catalogue_mutation.scoped_withdrawal(game_id uuid PRIMARY KEY);
    CREATE TABLE catalogue_score_maintenance.queue(game_id uuid PRIMARY KEY);
    INSERT INTO games SELECT lpad(i::text,32,'0')::uuid,i::text,i::text,i,i,i,'2020-01-01','steam',80,102,
      100,i=3,i=4,CASE WHEN i=5 THEN 90 END,i=6,'2018-01-01',NULL FROM generate_series(1,23) i;
    UPDATE games SET release_status='withdrawn' WHERE title='7';
    UPDATE games SET review_count=102 WHERE title='8';
    UPDATE games SET score_source='rawg' WHERE title='9';
    UPDATE games SET last_enriched_at=now() WHERE title='10';
    UPDATE games SET release_date=current_date+1 WHERE title='11';
    UPDATE games SET steam_positive_count=101 WHERE title='12';
    UPDATE games SET slug='counter-strike-global-offensive',steam_app_id=730 WHERE title='13';
    UPDATE games SET last_enriched_at=NULL WHERE title='22';
    UPDATE games SET steam_app_id=14,rawg_id=15,igdb_id=16 WHERE title='23';
    INSERT INTO game_sources SELECT id,'steam',steam_app_id::text FROM games WHERE title<>'17';
    INSERT INTO game_sources SELECT id,'rawg',rawg_id::text FROM games WHERE title<>'18';
    INSERT INTO game_sources SELECT id,'igdb',igdb_id::text FROM games WHERE title<>'19';
    INSERT INTO catalogue_mutation.scoped_withdrawal SELECT id FROM games WHERE title='2';
    INSERT INTO catalogue_score_maintenance.queue SELECT id FROM games WHERE title='20';
    INSERT INTO maintenance_item_due_state SELECT id,'re-enrich',now()+interval '1 day' FROM games WHERE title='21';
  `);
  const read=async()=>(await pg.query(statement.text,statement.values)).rows.map(row=>row.title);
  assert.deepEqual(await read(),['22']);
  await pg.exec("UPDATE maintenance_item_due_state SET next_attempt_at=now()-interval '1 hour'");
  assert.deepEqual(await read(),['22','21']);
  await pg.exec("UPDATE games SET steam_total_count=review_count WHERE title='22'");
  assert.deepEqual(await read(),['21']);
});
