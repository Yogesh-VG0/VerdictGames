import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { reviewWindow, reviewOrder } from './review-rotation.mjs';
import { reviewReservation } from './review-allowance.mjs';
import { dueReviewGames, refreshReviewBatch } from '../refresh-steam-reviews.mjs';

const env={
  PRIMARY_JOB:'refresh-player-counts', CATALOGUE_BOUNDED_STEAM_REVIEWS:'true',
  STEAM_REVIEW_ROTATION:'auto4',STEAM_REVIEW_CLAIMED:'true',STEAM_REVIEW_GUARD:'ready',
  CATALOGUE_PLAYER_CRON_ENABLED:'true',CATALOGUE_ADAPTIVE_STEAM_ENABLED:'true',
};

test('missing and pressure-deferred slots do not consume review shards',()=>{
  // Deliberate outage pattern. The wall-clock cursor would hit one shard forever.
  let previous=null;
  const visited=new Set(),wallClock=new Set();
  for(let i=0;i<127;i++){
    const now=Date.parse('2027-01-13T01:13:00Z')+i*127*86400000;
    const slot={...env,AUTOMATIC_SLOT:new Date(now).toISOString()};
    assert.equal(reviewWindow({...slot,STEAM_REVIEW_GUARD:'deferred'},now,previous),null);
    const next=reviewWindow(slot,now,previous);
    assert.equal(next.cap,10);
    visited.add(next.shard);
    wallClock.add(reviewWindow(slot,now).shard);
    previous=next.shard;
  }
  assert.equal(visited.size,127);
  assert.equal(wallClock.size,1);
});

test('malformed rotation receipts and unreserved automatic runs never trigger reads',async()=>{
  for(const prior of [-1,1.5,127,'1'])assert.equal(await reviewReservation(async()=>[{charged:0,prior}]),null);
  const old=process.env.STEAM_REVIEW_ROTATION;
  let calls=0;
  try{
    process.env.STEAM_REVIEW_ROTATION='auto4';
    await assert.rejects(refreshReviewBatch({begin:()=>{calls++;}},{hosted:true}),/Expired Steam review/);
    assert.equal(calls,0);
  }finally{
    if(old==null)delete process.env.STEAM_REVIEW_ROTATION;
    else process.env.STEAM_REVIEW_ROTATION=old;
  }
  for(const idx of [[1],[0,0],[-1],[0.1]])await assert.rejects(
    dueReviewGames(async()=>idx.map(i=>({idx:i})),[{id:'a'}]),/Invalid review position/);
});

test('PostgreSQL resume skips crashes but charges them, due positions match prior semantics',async t=>{
  let PGlite;
  try{({PGlite}=createRequire(import.meta.url)('@electric-sql/pglite'));}
  catch(e){if(e.code!=='MODULE_NOT_FOUND')throw e;t.skip('Disposable PGlite fixture unavailable');return;}
  const db=new PGlite();
  t.after(()=>db.close());
  const tx=async(parts,...values)=>(await db.query(
    parts.reduce((s,p,i)=>s+(i?'$'+i:'')+p,''),values)).rows;
  await db.exec(`
    CREATE TABLE scheduler_runs(job_name text, status text, started_at timestamptz,
      finished_at timestamptz,metadata jsonb);
    CREATE INDEX job_started ON scheduler_runs(job_name,started_at DESC);
    CREATE TABLE steam_review_refresh_state(game_id uuid PRIMARY KEY,
      attempted_at timestamptz NOT NULL,next_attempt_at timestamptz NOT NULL);
    INSERT INTO scheduler_runs VALUES
      ('refresh-steam-reviews','success',now()-interval '2 days',now()-interval '2 days',
        '{"shard":6,"parent_slot":"x","review_reserved":100000}'),
      ('refresh-steam-reviews','deferred',now()-interval '4 hours',now()-interval '4 hours',
        '{"shard":126,"parent_slot":"y","review_reserved":100000}'),
      ('refresh-steam-reviews','running',now()-interval '1 hour',NULL,
        '{"shard":2,"parent_slot":"z","review_reserved":2000000}');
    INSERT INTO steam_review_refresh_state
    SELECT md5(i::text)::uuid,now()-(i%10)*interval '1 day',
      now()+CASE WHEN i%4=0 THEN interval '1 day' ELSE interval '-1 day' END
      FROM generate_series(1,20000)i;
  `);
  const now=Date.parse('2027-01-03T01:13:00Z');
  const result=await reviewReservation(tx,now);
  assert.deepEqual(result,{priorShard:126,reserve:100000});
  assert.equal(reviewWindow({...env,AUTOMATIC_SLOT:new Date(now).toISOString()},now,result.priorShard).shard,0);
  await db.exec("UPDATE scheduler_runs SET metadata=metadata||'{\"review_reserved\":2000001}' WHERE status='running'");
  assert.equal(await reviewReservation(tx,now),null);
  for(const n of [42,157,256]){
    const eligible=(await db.query("SELECT md5(i::text)::uuid AS id FROM generate_series(-3,"+(n-4)+")i")).rows;
    const state=(await db.query('SELECT game_id,attempted_at,next_attempt_at>now() AS waiting FROM steam_review_refresh_state WHERE game_id=ANY($1::uuid[])',[eligible.map(g=>g.id)])).rows;
    const expected=reviewOrder(eligible,state);
    const actual=await dueReviewGames(tx,eligible);
    assert.deepEqual(actual.games,expected);
    const originalBytes=Buffer.byteLength(JSON.stringify(state));
    assert(actual.bytes<originalBytes/4);
    t.diagnostic(JSON.stringify({n,originalBytes,reducedBytes:actual.bytes}));
  }
});
