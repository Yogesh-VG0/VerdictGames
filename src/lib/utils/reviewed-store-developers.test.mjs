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
