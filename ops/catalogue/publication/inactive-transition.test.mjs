import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { skipCompletedPrivateScan, planInactiveTransition, resumeInactiveTransition } from './inactive-transition.mjs';
import { migrationDigest } from './reconcile-current-data.mjs';

test('private delta checks scope, deadline, interrupted transactions, committed replies and activation fence',async()=>{
  using db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE next_catalogue_game(id TEXT PRIMARY KEY);
    CREATE TABLE next_catalogue_game_search(rowid INTEGER PRIMARY KEY);
    CREATE TABLE next_catalogue_plan(slot INTEGER PRIMARY KEY,digest TEXT);
    CREATE TABLE next_catalogue_verified(digest TEXT PRIMARY KEY);
    CREATE TABLE next_catalogue_batch(ordinal INTEGER PRIMARY KEY,digest TEXT);
    CREATE TABLE game(id TEXT PRIMARY KEY);
    INSERT INTO game VALUES ('active');
    INSERT INTO next_catalogue_game VALUES ('remove'),('keep');
    INSERT INTO next_catalogue_game_search VALUES (1),(2);`);
  const plan=(games,extra={})=>{
    const batches=[games.flatMap(([id,n])=>[['game',[id]],['game_search',[n]]])];
    const desc={counts:{game:games.length,facet:0,game_search:games.length,search_source:0,search_text:0},
      batchesSha256:batches.map(migrationDigest),...extra};
    return {...desc,batches,servingPlanSha256:migrationDigest(desc)};
  };
  const parent=plan([['remove',1],['keep',2]]);
  const target=plan([['keep',2]],{replaces:parent.servingPlanSha256,logicalPlan:'a'.repeat(64),chartBlocks:'b'.repeat(64)});
  db.prepare('INSERT INTO next_catalogue_plan VALUES (1,?)').run(parent.servingPlanSha256);
  db.prepare('INSERT INTO next_catalogue_batch VALUES (0,?)').run(parent.batchesSha256[0]);
  db.prepare('INSERT INTO next_catalogue_verified VALUES (?)').run(parent.servingPlanSha256);
  const transition=planInactiveTransition(parent,target);
  let interrupt=true;
  const store={prepare(sql){return{bind(...args){return{
    first:()=>db.prepare(sql).get(...args),
    run:()=>sql.startsWith('SELECT')?(db.prepare(sql).get(...args),0):db.prepare(sql).run(...args).changes
  }}}},batch(stmts){
    db.exec('BEGIN');
    try{
      for(const [i,s] of stmts.entries()){
        s.run();
        if(interrupt&&i===1)throw Error('interrupted');
      }
      db.exec('COMMIT');
    }catch(e){db.exec('ROLLBACK');throw e}
    throw Error('lost reply');
  }};
  const deadline=Date.now()+100000;
  const opts={db:store,deadline,transition,expected:transition.digest,remaining:()=>325000,
    hold:({batchSha256,writes})=>({batchSha256,rows:writes,deadline})};
  const run=extra=>resumeInactiveTransition({...opts,...extra});
  await assert.rejects(run({expected:'0'.repeat(64)}));
  assert.equal((await run({remaining:()=>1000})).outcome,'checkpointed');
  assert.equal((await run({hold:()=>null})).outcome,'quota-deferred');
  assert.equal((await run({clock:()=>deadline})).outcome,'checkpointed');
  db.exec('CREATE TABLE serving_catalogue_activation(slot INTEGER)');
  await assert.rejects(run(),/malformed JSON/);
  db.exec('DROP TABLE serving_catalogue_activation');
  await assert.rejects(run(),/interrupted/);
  assert.equal(db.prepare('SELECT count(*) n FROM next_catalogue_game_search').get().n,2);
  interrupt=false;
  await assert.rejects(run(),/lost reply/);
  assert.equal((await run({hold:()=>assert.fail()})).outcome,'awaits-independent-verification');
  assert.equal(db.prepare('SELECT count(*) n FROM next_catalogue_game').get().n,1);
  assert.equal(db.prepare('SELECT id FROM game').get().id,'active');
  db.exec("UPDATE next_catalogue_plan SET digest='unknown'");
  await assert.rejects(run(),/Unknown inactive/);
});

test('an existing seal suppresses scans only for the current private stage and an intact digest',async()=>{
  using db=new DatabaseSync(':memory:');
  db.exec('CREATE TABLE next_catalogue_plan(slot INTEGER PRIMARY KEY,digest TEXT); CREATE TABLE next_catalogue_verified(digest TEXT PRIMARY KEY,stage TEXT,receipt TEXT)');
  const store={prepare(sql){return {bind:(...args)=>({first:()=>db.prepare(sql).get(...args)})}}};
  const digest='a'.repeat(64),stage='b'.repeat(64);
  db.prepare('INSERT INTO next_catalogue_plan VALUES(1,?)').run(digest);
  assert.equal(await skipCompletedPrivateScan(store,stage),false);
  db.prepare('INSERT INTO next_catalogue_verified VALUES(?,?,?)').run(digest,stage,JSON.stringify({servingPlanSha256:digest}));
  assert.equal(await skipCompletedPrivateScan(store,stage),true);
  assert.equal(await skipCompletedPrivateScan(store,'c'.repeat(64)),false);
  db.exec("UPDATE next_catalogue_verified SET receipt='{}'");
  await assert.rejects(skipCompletedPrivateScan(store,stage));
  db.exec("UPDATE next_catalogue_plan SET digest='other'");
  assert.equal(await skipCompletedPrivateScan(store,stage),false);
});
