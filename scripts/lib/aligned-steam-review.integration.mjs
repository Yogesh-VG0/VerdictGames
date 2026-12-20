import assert from 'node:assert/strict';
import postgres from 'postgres';
import {auditAlignedSteamCounts} from './prepare-steam-score-corrections.mjs';
import {readSteamCorrectionSource,readSteamScoreWritePlan,applySteamScoreCorrectionBatch} from './steam-score-correction-queue.mjs';
import {alignedCandidate,alignedReviewScripts} from './aligned-steam-review.mjs';

const url=new URL(process.env.VERDICT_STEAM_QUEUE_TEST_URL??'');
assert.ok(url.hostname==='127.0.0.1'&&url.pathname==='/verdict_score_queue_fixture');
const sql=postgres(url.toString(),{max:1,prepare:false});
url.username='catalogue_steam_score_operator';
const operator=postgres(url.toString(),{max:1,prepare:false});
try{
  const id='00000005-0000-4000-8000-000000000001';
  const source=await readSteamCorrectionSource(sql,id);
  const [audit]=await auditAlignedSteamCounts([source],{
    readIdentity:async app=>({steam_appid:app,name:source.title,developers:[source.developer],type:'game',release_date:{coming_soon:false}}),
    readReviews:async()=>({query_summary:{total_positive:90,total_negative:30,total_reviews:120}}),
  });
  const candidate=alignedCandidate(source,audit);
  const scripts=alignedReviewScripts(source,audit,{...candidate,until:new Date(Date.now()+3600000).toISOString()});
  await sql.unsafe(scripts.install).simple();
  const ids=[id];
  assert.equal((await readSteamScoreWritePlan(operator,ids)).planSha256,candidate.planSha256);
  await assert.rejects(sql`UPDATE games SET score=20 WHERE id=${id}`,{code:'55000'});
  const command='aaaaaaaa-0000-4000-8000-000000000005';
  const actor='bbbbbbbb-0000-4000-8000-000000000001';
  const reserve=async (_,requested,bound,work)=>{
    assert.deepEqual(requested,ids);
    assert.equal(bound.planSha256,candidate.planSha256);
    await work({id:command,actor,digest:'c'.repeat(64),targets:{games:ids}},'committed');
  };
  process.env.CATALOGUE_SOURCE_MUTATION_GUARD='1';
  await applySteamScoreCorrectionBatch(operator,ids,candidate.planSha256,reserve);
  await assert.rejects(readSteamScoreWritePlan(operator,ids),/unavailable/);
  await sql.unsafe(scripts.restore).simple();
  const [result]=await sql`SELECT g.steam_total_count,g.review_count,q.status FROM public.games g JOIN catalogue_score_maintenance.queue q ON q.game_id=g.id WHERE g.id=${id}`;
  assert.deepEqual(result,{steam_total_count:120,review_count:120,status:'applied'});
  console.log('Aligned observation applied once and original executor restored.');
}finally{await Promise.all([sql.end(),operator.end()]);}
