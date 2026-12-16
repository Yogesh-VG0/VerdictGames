import test from 'node:test';
import assert from 'node:assert/strict';
import { searchFacets } from './search-facets.mjs';
import { movedReleases } from '../../../src/lib/utils/store-release-history.mjs';
import { reviewedExpiredFreeIds } from '../../../src/lib/utils/reviewed-game-metadata.mjs';

test('tags, console families and mobile verification stay distinct',()=>{
  const facets=searchFacets({genres:['Adventure'],tags:['Horror','Horror'],
    platforms:['Nintendo Switch 2','PlayStation 4','Android','Xbox One']});
  for(const k of ['genre=Adventure','genre=Horror','platform=Nintendo Switch','platform=Nintendo Switch 2',
    'platform=PlayStation 5','platform=PlayStation 4','platform=Xbox One','platform=Xbox Series X|S'])
    assert.equal(facets.filter(x=>x===k).length,1);
  assert.ok(!facets.includes('platform=Android'));
  assert.throws(()=>searchFacets({genres:'Action'}),/Invalid catalogue/);
});

test('a reviewed year transition requires all identities and the previous release',()=>{
  const r=movedReleases[0];
  const base={id:r.id,slug:r.slug,steam_app_id:r.app,rawg_id:r.rawg,release_date:r.previous,release_status:'early_access'};
  assert.deepEqual(searchFacets(base),['year='+r.full.slice(0,4)]);
  for(const diff of [{slug:'different'},{rawg_id:-1},{steam_app_id:-1},{id:'other'},{release_status:'upcoming'}])
    assert.ok(searchFacets({...base,...diff}).includes('year='+r.previous.slice(0,4)));
  assert.deepEqual(searchFacets({id:reviewedExpiredFreeIds[0],monetization:'Free'}).filter(x=>x.startsWith('monetization=')),['monetization=Paid']);
});
