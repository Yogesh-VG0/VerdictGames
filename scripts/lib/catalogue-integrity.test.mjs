import {test} from 'node:test';
import assert from 'node:assert/strict';
import {catalogueIssues,observationIssues} from './catalogue-integrity.mjs';

const at='2026-12-23T00:00:00Z';
const game={id:'new',slug:'counter-strike-2',steam_app_id:730,score_source:'steam',
  steam_positive_count:900,steam_total_count:1000,review_count:999,developer:'Valve',publisher:'Valve'};

test('distinguishes shared listings, invalid observations and independent counter conflicts',()=>{
  const historical={...game,id:'old',slug:'counter-strike-global-offensive'};
  const invalid={...game,id:'invalid',steam_app_id:1,steam_positive_count:1001};
  const result=catalogueIssues([game,historical,invalid],at);
  assert.deepEqual(result['steam-denominator-conflict'],['new']);
  assert.deepEqual(result['shared-steam_app_id'],['new','old']);
  assert.deepEqual(result['steam-identity-review'],['old']);
  assert.deepEqual(result['invalid-steam-evidence'],['invalid']);
  assert.equal(game.review_count,999);
});

test('separates historical release hints and old activity from current evidence',()=>{
  const row={release_status:'released',release_date:'2024-07-25',tags:['Early Access'],
    current_players:200,players_updated_at:'2026-12-21T23:59:59Z'};
  const review=observationIssues(row,at);
  assert.ok(review.includes('historical-ea-tag') && review.includes('stale-player-observation'));
  assert.ok(!review.includes('future-released'));
  assert.ok(observationIssues({...row,release_date:'2027-01-01'},at).includes('future-released'));
});

test('refuses duplicate, non-public and undated inputs',()=>{
  assert.throws(()=>catalogueIssues([game,game],at));
  assert.throws(()=>catalogueIssues([{...game,is_adult:true}],at));
  assert.throws(()=>catalogueIssues([game],''));
});
