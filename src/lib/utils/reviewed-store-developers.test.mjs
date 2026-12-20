import {test} from 'node:test';
import assert from 'node:assert/strict';
import {reviewedGameMetadata,reviewedStoreDevelopers} from './reviewed-game-metadata.mjs';

test('verified storefront studios require the exact edition and unchanged old name',()=>{
  for(const [id,slug,steam_app_id,developer,expected] of reviewedStoreDevelopers){
    const row={id,slug,steam_app_id,developer};
    assert.equal(reviewedGameMetadata(row).developer,expected);
    for(const change of [{id:'other'},{slug:'other'},{steam_app_id:1},{developer:'Other'}])
      assert.equal(reviewedGameMetadata({...row,...change}).developer,undefined);
  }
  assert.equal(reviewedStoreDevelopers.find(r=>r[1]==='borderlands-3')[4],'Gearbox Software');
  assert.equal(reviewedStoreDevelopers.find(r=>r[1]==='going-medieval')[4],'Foxy Voxel');
  assert.ok(!reviewedStoreDevelopers.some(r=>r[1]==='destiny-2-shadowkeep'));
});

test('storefront attribution keeps other reviewed fields and rejects unrelated editions',()=>{
  const row={id:'f8e1fc4f-29f3-45dd-8036-2947f4e11f54',slug:'mother-russia-bleeds',
    steam_app_id:361300,developer:'Devolver Digital'};
  assert.deepEqual(reviewedGameMetadata(row),{developer:'Le Cartel Studio'});
  assert.deepEqual(reviewedGameMetadata({...row,steam_app_id:361301}),{});
  assert.equal(new Set(reviewedStoreDevelopers.map(([id])=>id)).size,reviewedStoreDevelopers.length);
});
