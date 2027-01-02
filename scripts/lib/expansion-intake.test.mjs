import test from 'node:test';
import assert from 'node:assert/strict';
import {queueDigest,windowFor,readIntakeWindow,steamEvidenceAllowed} from './expansion-intake.mjs';

import {storefrontOperator,storefrontAdmissionConfig} from './storefront-admission-config.mjs';

const storefront='igdb-steam-v1:'+storefrontOperator;
const rows = Array.from({length:15},(_,i)=>[i+1,i+101,String(i%10).repeat(64)]);
test('the pinned queue advances through the end without dropping a candidate',()=>{
  assert.match(queueDigest(rows),/^[a-f0-9]{64}$/);
  assert.equal(windowFor(rows,14).length,12);
  assert.deepEqual(windowFor(rows,14).map(x=>x.index),[14,0,1,2,3,4,5,6,7,8,9,10]);
  assert.throws(()=>queueDigest([...rows,rows[0]]),/Invalid intake hint/);
  assert.throws(()=>windowFor(rows,15),/checkpoint/);
});
test('activation needs a fresh official slot and writer pin before a database read',async()=>{
  const sql={begin:()=>{throw Error('must never connect');}};
  const slot=new Date(Math.floor(Date.now()/60000)*60000).toISOString();
  assert.equal(await readIntakeWindow(sql,slot,{}),null);
  assert.equal(await readIntakeWindow(sql,slot,{VERDICT_STOREFRONT_ADMISSION:storefront}),null);
  for(const pin of ['wrong','1'.repeat(64)]){
    await assert.rejects(readIntakeWindow(sql,slot,{VERDICT_STOREFRONT_ADMISSION:storefront+':expansion:'+pin}),/Unqualified/);
  }
});
test('edition drift and classified adult content remain held',()=>{
  const game={name:'Fixture 2'};
  const storefront={name:'Fixture II',content_descriptors:{ids:[]}};
  assert.equal(steamEvidenceAllowed(game,storefront),true);
  assert.equal(steamEvidenceAllowed(game,{...storefront,name:'Fixture II Deluxe Edition'}),false);
  assert.equal(steamEvidenceAllowed(game,{...storefront,content_descriptors:{ids:[3]}}),false);
  assert.equal(steamEvidenceAllowed(game,{name:'Fixture 2'}),false);
});

test('only the existing operator and an explicitly pinned expansion generation may select a queue',()=>{
  const valid=storefront+':expansion:'+queueDigest(rows);
  assert.deepEqual(storefrontAdmissionConfig(storefront),{expansion:null});
  assert.deepEqual(storefrontAdmissionConfig(valid),{expansion:queueDigest(rows)});
  for(const value of [valid+'x',valid.slice(0,-1),valid+'\n', valid.replace(storefrontOperator,'0'.repeat(64))]){
    assert.equal(storefrontAdmissionConfig(value),null);
  }
});

test('the screened queue uses five admissions in each verified storefront slot without raising the daily ceiling',async()=>{
  const {storefrontSlotLimit,storefrontDailyLimit}=await import('./storefront-admission-config.mjs');
  const res=['02','08','14','20'].map(h=>storefrontSlotLimit('2027-01-01T'+h+':53:00.000Z',queueDigest(rows)));
  assert.deepEqual(res,[0,5,0,5]);
  assert.equal(res.reduce((sum,limit)=>sum+limit,0),storefrontDailyLimit);
  assert.equal(storefrontSlotLimit('2027-01-01T08:13:00.000Z',queueDigest(rows)),0);
});

test('expansion reservation honors writes from the other slots and hides owned provider keys',async t=>{
  const {createRequire}=await import('node:module');
  const {readFileSync}=await import('node:fs');
  const hints=JSON.parse(readFileSync(new URL('./expansion-hints.json',import.meta.url)));
  const slot='2027-01-01T20:53:00.000Z',sha='c'.repeat(40),chunk='sample_chunk.js';
  t.mock.method(Date,'now',()=>Date.parse(slot)+5000);
  const config={
    AUTOMATIC_SLOT:slot,GITHUB_ACTIONS:'true',GITHUB_RUN_ATTEMPT:'1',
    GITHUB_REF:'refs/heads/main',GITHUB_REPOSITORY:'Yogesh-VG0/VerdictGames',GITHUB_SHA:sha,
    GITHUB_WORKFLOW_REF:'Yogesh-VG0/VerdictGames/.github/workflows/scheduled-maintenance.yml@refs/heads/main',
    CATALOGUE_BUDGET_JOB:'refresh-upcoming-snapshot',CATALOGUE_ROTATION_CLAIMED:'true',CATALOGUE_SCOPED_PUBLICATION_HOLD:'true',
    CATALOGUE_ROTATION_CAPACITY:'full-v2',CATALOGUE_SOURCE_MUTATION_GUARD:'1',CATALOGUE_PUBLISHER_ENABLED:'false',
    VERIFIED_STOREFRONT_CHECKOUT:sha,CATALOGUE_VERCEL_ROTATION:sha+':'+chunk,VERDICT_VERCEL_HOME_CHUNK:chunk,
    VERDICT_STOREFRONT_ADMISSION:storefront+':expansion:'+queueDigest(hints),
  };
  let PGlite;
  try{({PGlite}=createRequire(process.env.VERDICT_TEST_SQL_MODULE??import.meta.url)('@electric-sql/pglite'));}
  catch{t.skip('Disposable PostgreSQL fixture unavailable');return;}
  const db=new PGlite();
  t.after(()=>db.close());
  await db.exec(`
    CREATE TABLE scheduler_runs(job_name text,status text,started_at timestamptz,metadata jsonb);
    CREATE TABLE games(igdb_id int,steam_app_id int);
    CREATE TABLE game_sources(source_name text,source_game_id text);
    INSERT INTO scheduler_runs SELECT 'refresh-upcoming-snapshot','success','2027-01-01T08:53:00Z',
      '{"admission_slot":"2027-01-01T08:53:00.000Z","storefront_reservation":"example"}' FROM generate_series(1,7);
  `);
  await db.query('INSERT INTO game_sources VALUES($1,$2)',['steam',String(hints[0][1])]);
  await db.query('INSERT INTO games VALUES($1,$2)',[hints[1][0],null]);
  const sql={begin:(_mode,fn)=>db.transaction(async tdb=>{
    const tx=async(q,...args)=>(await tdb.query(q.reduce((s,p,i)=>s+(i?'$'+i:'')+p,''),args)).rows;
    tx.unsafe=(stmt)=>({simple:()=>tdb.exec(stmt)});
    tx.json=value=>JSON.stringify(value);
    return fn(tx);
  })};
  await assert.rejects(readIntakeWindow(sql,slot,{...config,VERIFIED_STOREFRONT_CHECKOUT:undefined}),/Unqualified/);
  const window=await readIntakeWindow(sql,slot,config);
  assert.equal(window.capacity,3);
  assert.equal(window.next,12);
  assert.deepEqual(window.hints.map(h=>h.game),hints.slice(2,12).map(h=>h[0]));
  await db.exec(`
    INSERT INTO scheduler_runs SELECT 'refresh-upcoming-snapshot','success','2027-01-01T14:53:00Z',
      '{"admission_slot":"2027-01-01T14:53:00.000Z","storefront_reservation":"example"}' FROM generate_series(1,3);
  `);
  const parked=await readIntakeWindow(sql,slot,config);
  assert.equal(parked.capacity,0);
  assert.equal(parked.next,0);
  assert.deepEqual(parked.hints,[]);
});