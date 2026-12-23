import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ingestGameDirect, vercelObservationPatch } from './ingest-pipeline.mjs';

const identity = {rawg_id:1, igdb_id:2, steam_app_id:3};
const observation = {
  last_enriched_at:'2026-12-22T00:00:00Z', enrichment_sources:['rawg','igdb','steam'],
  verdict_score:81, score:81, review_count:100, steam_positive_count:80, steam_total_count:100,
  rawg_rating:4, igdb_rating:85, platforms:['PC'],
};
const evidence = {galleryId:2, listingId:3};

test('Vercel updates only measured fields and never credits protected gallery or header changes',()=>{
  const sql = readFileSync(new URL('../../ops/catalogue/publication/install-vercel-rotation.sql',import.meta.url),'utf8');
  const protectedFields = sql.match(/AND \(OLD\.id,OLD\.slug,[\s\S]*?OLD\.is_trending_manual\)/)[0];
  const keys = [...protectedFields.matchAll(/OLD\.(\w+)/g)].map(match=>match[1]);
  const candidate = {
    ...Object.fromEntries(keys.map(key=>[key,'replacement'])),
    ...identity, ...observation, media_source:'igdb', release_date:'2027-01-01',
    pros:['replacement'], verdict_summary:'replacement', current_players:999, future_field:true,
  };
  const result = vercelObservationPatch(candidate, identity, evidence);
  assert.deepEqual(result.upd, observation);
  assert.equal(result.updateHeader, false);
  assert.deepEqual(result.evidence, {galleryId:null, listingId:3});
  assert.deepEqual(evidence,{galleryId:2, listingId:3});
});

test('a changed provider, missing observation or newly linked Steam app cannot earn refresh credit',()=>{
  const patch = {...identity,...observation};
  for (const change of [{rawg_id:8},{igdb_id:8},{steam_app_id:8},{last_enriched_at:null},
    {enrichment_sources:['rawg']},{enrichment_sources:['igdb']}])
    assert.throws(()=>vercelObservationPatch({...patch,...change},identity,evidence));
  assert.throws(()=>vercelObservationPatch(patch,{...identity,steam_app_id:null},evidence));
  const {verdict_score,...partial} = patch;
  assert.throws(()=>vercelObservationPatch(partial,identity,evidence));
  assert.equal(vercelObservationPatch(patch,identity,{listingId:4}).evidence.listingId,null);
});

test('neither Vercel signal permits unleased ingest or discovery',async()=>{
  for (const key of ['VERDICT_VERCEL_HOME_CHUNK','CATALOGUE_VERCEL_ROTATION']) {
    const old = process.env[key];
    try {
      process.env[key] = '1';
      await assert.rejects(ingestGameDirect(()=>assert.fail('unexpected query'),'Example'),/existing leased identity/);
    } finally {
      if (old === undefined) delete process.env[key];
      else process.env[key] = old;
    }
  }
});
