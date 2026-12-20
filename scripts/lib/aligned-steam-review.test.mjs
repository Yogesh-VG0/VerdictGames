import {test} from 'node:test';
import assert from 'node:assert/strict';
import {auditAlignedSteamCounts} from './prepare-steam-score-corrections.mjs';
import {alignedCandidate,alignedReviewScripts} from './aligned-steam-review.mjs';
import {qualifySteamObservation} from './qualify-steam-observation.mjs';

const now=Date.parse('2026-12-20T12:00:00Z');
const source={id:'12345678-1234-4444-8888-123456789012',slug:'verified-game',steam_app_id:123,
  title:'Verified Game',developer:'Studio',app_owner_count:1,is_adult:false,is_provisional:false,manual_score:null,
  release_date:'2022-01-01',source_revision:'2026-12-19 11:44:36.184331+00',score_source:'steam',
  steam_positive_count:81,steam_total_count:100,review_count:100,confidence:0.9200000166893005,igdb_rating:80};
async function audit(record=source){
  const [row]=await auditAlignedSteamCounts([record],{clock:()=>now,
    readIdentity:async steam_appid=>({steam_appid,type:'game',name:record.title,developers:[record.developer],release_date:{coming_soon:false}}),
    readReviews:async()=>({query_summary:{total_positive:90,total_negative:30,total_reviews:120}})});
  return row;
}
test('aligned count plans require fresh unambiguous observations and strictly reviewed rollback SQL',async()=>{
  const sample=await audit();
  const plan=alignedCandidate(source,sample,now);
  const reviewed={...plan,until:new Date(now+3600000).toISOString()};
  const scripts=alignedReviewScripts(source,sample,reviewed,now);
  assert.match(scripts.install,/INSERT INTO catalogue_score_maintenance.queue/);
  assert.match(scripts.restore,/DELETE FROM catalogue_score_maintenance.queue/);
  assert.throws(()=>alignedReviewScripts(source,sample,{...reviewed,planSha256:'0'.repeat(64)},now));
  assert.throws(()=>alignedReviewScripts(source,sample,reviewed,now+3600001));
  for(const patch of [{steam_total_count:99},{app_owner_count:2},{manual_score:80},{is_provisional:true},
    {source_revision:'2026-12-20 13:00:00+00'},{developer:'Another'}])
    assert.throws(()=>alignedCandidate({...source,...patch},sample,now));
});
test('an export rounded to six digits still requires exact revision, equivalent formula and identity',async()=>{
  const snapshot={...source,confidence:0.92};
  const sample=await audit(snapshot);
  const result=qualifySteamObservation(snapshot,source,sample,now);
  assert.equal(result.plan[0].observation.originalSourceRowSha256,sample.sourceRowSha256);
  for(const patch of [{confidence:0.91},{steam_app_id:321},{source_revision:'2026-12-19 11:44:36.184332+00'}])
    assert.throws(()=>qualifySteamObservation(snapshot,{...source,...patch},sample,now));
});
