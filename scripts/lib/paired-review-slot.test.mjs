import test from 'node:test';
import assert from 'node:assert/strict';
import { identityIndex, reviewNextRawg } from './admission-reconciliation.mjs';
import { createRequire } from 'node:module';
import { pairedReviewEnabled, pairedReviewInputs, confirmPublishedPair } from './paired-review-slot.mjs';

test('paired evidence is opt-in and uses only spare capacity on the protected slot',()=>{
  const slot='2026-12-26T02:53:00.000Z',now=Date.parse(slot)+60000;
  const env={VERDICT_PAIRED_MAPPING_REVIEW:'evidence-v1',CATALOGUE_BUDGET_JOB:'refresh-upcoming-snapshot',
    GITHUB_REPOSITORY:'Yogesh-VG0/VerdictGames',GITHUB_REF:'refs/heads/main',GITHUB_RUN_ATTEMPT:'1',
    GITHUB_ACTIONS:'true',GITHUB_EVENT_NAME:'workflow_dispatch',CATALOGUE_ROTATION_CLAIMED:'true',
    CATALOGUE_SCOPED_PUBLICATION_HOLD:'true',GITHUB_SHA:'a'.repeat(40),VERDICT_VERCEL_HOME_CHUNK:'chunk.js',
    CATALOGUE_VERCEL_ROTATION:'a'.repeat(40)+':chunk.js',AUTOMATIC_SLOT:slot};
  const capacity=(origin,n)=>origin==='https://api.rawg.io' && n===3;
  assert.equal(pairedReviewEnabled(env,slot,20,capacity,now),true);
  const wrongSlot=slot.replace('02:53','02:13');
  assert.equal(pairedReviewEnabled({...env,AUTOMATIC_SLOT:wrongSlot},wrongSlot,20,capacity,Date.parse(wrongSlot)),false);
  for (const k of Object.keys(env))
    assert.equal(pairedReviewEnabled({...env,[k]:''},slot,20,capacity,now),false,k);
  assert.equal(pairedReviewEnabled(env,slot,null,capacity,now),false);
  assert.equal(pairedReviewEnabled(env,slot,20,capacity,now+29*60000),false);
  assert.equal(pairedReviewEnabled(env,slot,20,()=>false,now),false);
});

test('paired review binds publication, guards and stored claims under read-only SQL', async t=>{
  let PGlite;
  try { ({PGlite}=createRequire(import.meta.url)('@electric-sql/pglite')); }
  catch(e) {
    if(e.code!=='MODULE_NOT_FOUND') throw e;
    return t.skip('Disposable PostgreSQL fixture requires @electric-sql/pglite');
  }
  const pg=new PGlite();
  t.after(()=>pg.close());
  await pg.exec(`
    CREATE SCHEMA catalogue_mutation;
    CREATE TABLE catalogue_mutation.discovery_release(game_id text,slug text,run_id text,generation text,published_at timestamptz);
    CREATE TABLE catalogue_mutation.scoped_withdrawal(game_id text);
    CREATE TABLE games(id text,title text,slug text,developer text,platforms text[],release_date date,
      release_status text,updated_at timestamptz,created_at timestamptz,is_adult boolean,tags text[],
      genres text[],description text,rawg_id int,igdb_id int,steam_app_id int,explore_primary_safe boolean);
    CREATE TABLE scheduler_runs(id text,job_name text,status text,metadata jsonb,finished_at timestamptz);
    CREATE TABLE game_sources(game_id text,source_name text,source_game_id text);
    INSERT INTO games VALUES ('one','One','one','Studio','{PC}','2026-01-01','released',now(),now(),
      false,'{}','{}','',NULL,1,2,true);
    INSERT INTO game_sources VALUES ('one','steam','2'),('one','igdb','1');
    INSERT INTO catalogue_mutation.discovery_release VALUES ('one','one','run','verified',now());
    INSERT INTO scheduler_runs SELECT 'run','refresh-upcoming-snapshot','success',jsonb_build_object(
      'qualified_identity',jsonb_build_object('record',to_jsonb(g),'state','qualified-private-proposal'),
      'identity_attempt',jsonb_build_object('lane','igdb-storefront'),
      'storefront_reservation','verified','storefront_confirmation','verified'),now() FROM games g;
    INSERT INTO scheduler_runs VALUES ('earlier','refresh-upcoming-snapshot','success',
      '{"paired_review":{"id":"one","status":"no-match"}}',now()-interval '1 day'),
      ('later','refresh-upcoming-snapshot','success','{"paired_review":{"id":"one","status":"store-conflict"}}',now());
  `);
  const read=()=>pairedReviewInputs({begin:(mode,fn)=>pg.transaction(async tx=>{
    assert.equal(mode,'isolation level repeatable read read only');
    await tx.exec('SET TRANSACTION READ ONLY');
    return fn(async parts=>(await tx.query(parts[0])).rows);
  })});
  const {rows,receipts}=await read();
  assert.equal(rows.length,1);
  assert.equal(rows[0].claims.length,2);
  assert.deepEqual(receipts,[{id:'one',status:'store-conflict'}]);
  const games=rows.map(row=>({...row,policyHold:false,withdrawn:false,baseConfirmed:true}));
  const input={games,index:identityIndex(games,rows[0].claims),now:Date.now()+5000,
    budget:3,read:async()=>({count:0,results:[],next:null,previous:null})};
  await assert.rejects(reviewNextRawg({...input,receipts}),/Invalid review history/);
  const receipt=await reviewNextRawg({...input,receipts:[]});
  assert.equal(receipt.status,'no-match');
  await pg.query("UPDATE scheduler_runs SET metadata=jsonb_build_object('paired_review',$1::jsonb) WHERE id='later'",
    [JSON.stringify(receipt)]);
  const saved=await read();
  assert.deepEqual(saved.receipts,[receipt]);
  assert.equal(await reviewNextRawg({...input,receipts:saved.receipts}),null);
  const retry=await reviewNextRawg({...input,receipts:saved.receipts,now:input.now+14*86400000});
  assert.equal(retry.version,receipt.version);
  const candidate={...receipt,status:'candidate-for-review',igdbId:1,steamAppId:2,rawgId:42};
  const snapshot={begin:(mode,fn)=>{
    assert.equal(mode,'isolation level repeatable read read only');
    return fn(async (parts,...args)=>(await pg.query(
      parts.reduce((out,s,i)=>out+(i?'$'+i:'')+s,''),args)).rows);
  }};
  assert.deepEqual(await confirmPublishedPair(snapshot,candidate),candidate);
  assert.equal(await confirmPublishedPair(null,receipt),receipt);
  for(const change of ["INSERT INTO games(id,rawg_id) VALUES ('rival',42)",
    "INSERT INTO game_sources VALUES ('rival','rawg','42')",
    "UPDATE games SET updated_at=now()+interval '1 second'",
    "DELETE FROM game_sources WHERE source_name='igdb'",
    "INSERT INTO catalogue_mutation.scoped_withdrawal VALUES ('one')"]) {
    await pg.exec('BEGIN; '+change);
    try {
      const denied=await confirmPublishedPair(snapshot,candidate);
      assert.equal(denied.status,'snapshot-changed',change);
      assert.equal(denied.rawgId,undefined);
      assert.equal(denied.fullRefresh,false);
    } finally {await pg.exec('ROLLBACK');}
  }
  for (const query of [
    "INSERT INTO catalogue_mutation.scoped_withdrawal VALUES ('one')",
    "UPDATE games SET is_adult=true", "UPDATE games SET title='Changed'",
    "UPDATE games SET explore_primary_safe=false", "UPDATE games SET rawg_id=42",
    "INSERT INTO games(id,steam_app_id) VALUES ('sibling',2)",
    "INSERT INTO game_sources VALUES ('rival','igdb','1')",
    "UPDATE catalogue_mutation.discovery_release SET generation='other'",
    "UPDATE scheduler_runs SET metadata=metadata-'storefront_confirmation'"]) {
    await pg.exec('BEGIN; '+query);
    try {
      const input=await pairedReviewInputs({begin:(_mode,fn)=>fn(async parts=>(await pg.query(parts[0])).rows)});
      assert.equal(input.rows.length,0,query);
    } finally {await pg.exec('ROLLBACK');}
  }
});

test('initial and final snapshots both enforce the 512 pair limit',async()=>{
  const db={begin:(_mode,fn)=>fn(async ([sql])=>sql.includes('LIMIT 513')?Array(513).fill({}):[])};
  await assert.rejects(pairedReviewInputs(db),/scope needs requalification/);
  await assert.rejects(confirmPublishedPair(db,{status:'candidate-for-review'}),/scope needs requalification/);
});
