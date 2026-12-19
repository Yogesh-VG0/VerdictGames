import assert from 'node:assert/strict';
import test from 'node:test';
import {migrationDigest as digest} from './reconcile-current-data.mjs';
import {prepareGameApiAssets,packGameApiAssets,verifyGameApiAssets,regeneratePackedPanels} from './game-api-projections.mjs';

const games=['first','second'].map((slug,i)=>({slug,id:'00000000-0000-4000-8000-00000000000'+i,steam_app_id:i||null}));
const projection={games,before:'10'};
const receipt={before:'10',projectionDigest:digest(projection),visibleIdentitySha256:digest(games.map(g=>[g.id,g.slug]))};
const rank=games=>games.map(g=>[g.id,{all:[],quality:[]}]);
const now=Date.parse('2026-12-19T23:50:00Z');
const expiresAt=now+7200000;
const initial=packGameApiAssets(prepareGameApiAssets({projection,receipt,ids:games.map(g=>g.id),rank,now,expiresAt}));
const hashes=Object.fromEntries([...Object.entries(initial.receipt.files)].map(([p,e])=>[p,e.sha256]));
const previous={expiresAt,gameApi:verifyGameApiAssets(initial.receipt,games,hashes,receipt.projectionDigest,expiresAt)};
const args={projection,receipt,rank,previous,hashes,now:now+1800000,expiresAt:now+86400000};
test('midnight replay renews every deterministic member without copying Steam evidence',()=>{
  const renewed=regeneratePackedPanels(args);
  assert.equal(renewed.gameApi.length,3);
  assert.ok(renewed.gameApi.every(([,entry])=>entry.expiresAt===args.expiresAt));
  assert.deepEqual(regeneratePackedPanels(args),renewed);
  assert.equal(previous.gameApi[0][1].expiresAt,expiresAt);
});
test('drift, outage, short coverage, changed scope or a different ranking cannot reuse assets',()=>{
  for(const change of [{hashes:{}},{receipt:{...receipt,before:'20'}},{expiresAt:args.now+3600000},
    {expiresAt:args.now+86400001},{previous:{...previous,gameApi:previous.gameApi.slice(1)}},
    {rank:()=>{throw Error('offline')}},
    {rank:gs=>gs.map((g,i)=>[g.id,{all:[gs[1-i]],quality:[]}])}])
    assert.throws(()=>regeneratePackedPanels({...args,...change}));
});
