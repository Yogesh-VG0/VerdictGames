import {test} from 'node:test';
import assert from 'node:assert/strict';
import {ingestDiscoveryCandidate} from './discovery-candidate.mjs';

test('discovery pins the selected RAWG edition even when names coincide',async()=>{
  const game = {id:7,name:'Example',slug:'example-2024'};
  const seen = [];
  const ingest = (_sql,name,identity) => seen.push({name,...identity});
  for (const patch of [{id:0},{id:'7'},{id:null},{slug:''},{name:null}]) {
    assert.equal((await ingestDiscoveryCandidate(null,{...game,...patch},ingest)).success,false);
  }
  await ingestDiscoveryCandidate(null,game,ingest);
  await ingestDiscoveryCandidate(null,{...game,id:8,slug:'example-2025'},ingest);
  assert.deepEqual(seen,[
    {name:'Example',expectedSlug:'example-2024',expectedRawgId:7},
    {name:'Example',expectedSlug:'example-2025',expectedRawgId:8},
  ]);
});
