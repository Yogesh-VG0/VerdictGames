import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {reviewWindow} from './review-rotation.mjs';
import {allowance} from './review-allowance.mjs';
import {dueReviewGames, selectReviewOwners, selectDueReviewOwners} from '../refresh-steam-reviews.mjs';
import {providerBudgets} from './maintenance-provider-budget.mjs';

const slot=Date.parse('2027-01-03T01:13:00.000Z');
const env={PRIMARY_JOB:'refresh-player-counts', CATALOGUE_BOUNDED_STEAM_REVIEWS:'true',
  STEAM_REVIEW_ROTATION:'auto4',STEAM_REVIEW_CLAIMED:'true',STEAM_REVIEW_GUARD:'ready',
  CATALOGUE_PLAYER_CRON_ENABLED:'true',CATALOGUE_ADAPTIVE_STEAM_ENABLED:'true',
  GITHUB_RUN_ID:'123',AUTOMATIC_SLOT:new Date(slot).toISOString()};
const proof={run:'123',checkedAt:slot,ready:true,rates:[[4,3,12],[10,17,18]]};
const windowAt=(changes={},elapsed=0)=>reviewWindow({...env,
  STEAM_REVIEW_BATCH_EVIDENCE:JSON.stringify({...proof,...changes})},slot+elapsed);

test('only two good intervals in the claimed run authorize extra review attempts',()=>{
  assert.equal(windowAt().cap,16);
  assert.equal(windowAt({rates:[[0,0,25],[0,0,1]]}).cap,8);
  assert.equal(windowAt({rates:[[0,0,12],[0,0,39.71]]}).cap,4);
  assert.equal(windowAt({},180001).cap,4);
  assert.equal(reviewWindow(env,slot).cap,4);
  for(const bad of [{run:'456'},{ready:false},{checkedAt:slot-1},{checkedAt:slot+1},
    {rates:[[0,0,0]]},{rates:[[0,0,0],[0,0,39.72]]},{rates:[[-1,0,0],[0,0,0]]},
    {rates:[[0,0,0],[61.38,0,0]]},{rates:[[0,0,0],[0,56.62,0]]}])assert.equal(windowAt(bad),null);
  const {reserve,daily}=allowance(slot);
  assert.equal(reserve*22,daily);
  assert.equal(daily,2200000);
  assert(windowAt().cap<=providerBudgets['refresh-steam-reviews'].steam);
});

test('20k queue reads only eligible due positions and rejects duplicates before increasing the tier',async t=>{
  let PGlite;
  try{({PGlite}=createRequire(import.meta.url)('@electric-sql/pglite'));}
  catch(e){if(e.code!=='MODULE_NOT_FOUND')throw e;t.skip('Disposable PGlite fixture unavailable');return;}
  const db=new PGlite();
  t.after(()=>db.close());
  const tx=async(parts,...values)=>(await db.query(
    parts.reduce((s,p,i)=>s+(i?'$'+i:'')+p,''),values)).rows;
  await db.exec(`
    CREATE TABLE games(id uuid PRIMARY KEY,slug text NOT NULL,steam_app_id int NOT NULL);
    CREATE INDEX by_app ON games(steam_app_id);
    CREATE TABLE game_sources(game_id uuid,source_name text,source_game_id text);
    CREATE UNIQUE INDEX by_claim ON game_sources(source_name,source_game_id);
    CREATE TABLE steam_review_refresh_state(game_id uuid PRIMARY KEY,
      attempted_at timestamptz NOT NULL,next_attempt_at timestamptz NOT NULL);
    INSERT INTO games SELECT md5(i::text)::uuid,'test-'||i,10000000+i FROM generate_series(1,20000)i;
    INSERT INTO game_sources SELECT id,'steam',steam_app_id::text FROM games;
    INSERT INTO steam_review_refresh_state SELECT id,now()-interval '2 hours',now()+interval '1 hour'
       FROM games ORDER BY id LIMIT 10;
    INSERT INTO games SELECT gen_random_uuid(),'duplicate',steam_app_id FROM games ORDER BY id OFFSET 10 LIMIT 1;
    ANALYZE;
  `);
  const games=(await db.query("SELECT id,slug,steam_app_id FROM games WHERE slug<>'duplicate' ORDER BY id LIMIT 157")).rows;
  const due=await dueReviewGames(tx,games);
  const {chosen,bytes}=await selectReviewOwners(tx,due.games,windowAt().cap);
  assert.deepEqual(chosen,games.slice(11,27));
  let calls=0;
  const next=await selectDueReviewOwners((...args)=>{calls++;return tx(...args);},games,windowAt().cap);
  assert.deepEqual(next.chosen,chosen);
  assert.equal(calls,2);
  assert(next.bytes<bytes+due.bytes);
  assert.equal((await selectDueReviewOwners(tx,games,4)).chosen.length,4);
  await assert.rejects(selectDueReviewOwners(async()=>[{idx:157,owned:true}],games,4),/Invalid review queue position/);
  const selection=Buffer.byteLength(JSON.stringify(games))+next.bytes;
  t.diagnostic(JSON.stringify({previousQueueBytes:bytes+due.bytes,queueBytes:next.bytes}));
  assert(selection+32000+12*2000<allowance(slot).reserve);
  t.diagnostic(JSON.stringify({selection,remainingForContent:allowance(slot).reserve-selection-32000-12*2000}));
});
