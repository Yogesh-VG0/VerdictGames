import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ingestGameDirect, observedScoreSource, vercelObservationPatch } from './ingest-pipeline.mjs';
import { computeProviderVerdict } from '../../src/lib/utils/scoring.ts';
import { preserveRefreshEvidence } from '../../src/lib/external/catalogue-observation.mjs';

const identity = {rawg_id:1, igdb_id:2, steam_app_id:3};
const observation = {
  last_enriched_at:'2026-12-22T00:00:00Z', enrichment_sources:['rawg','igdb','steam'],
  verdict_score:81, score:81, score_source:'steam', review_count:100, steam_positive_count:80, steam_total_count:100,
  rawg_rating:4, igdb_rating:85, platforms:['PC'],
};
const evidence = {galleryId:2, listingId:3};

test('unrated 2XKO observations defer without a synthetic source, database write or freshness credit',()=>{
  const game = {rawg_id:1015740, igdb_id:126460, steam_app_id:null};
  const inputs = {steamTotalCount:null, steamPositiveCount:null, rawgRating:0, rawgCount:0,
    igdbRating:null, metacritic:null};
  const source = (changes={}) => {
    const data = {...inputs,...changes};
    return observedScoreSource(computeProviderVerdict(data), data.igdbRating, data.metacritic);
  };
  assert.equal(source(),null);
  assert.equal(source({igdbRating:108,metacritic:-5}),null);
  assert.equal(source({rawgRating:4, rawgCount:80}), 'rawg');
  assert.equal(source({igdbRating:0, metacritic:71}), 'metacritic');
  assert.equal(source({igdbRating:83}), 'igdb');
  assert.equal(source({steamTotalCount:15,steamPositiveCount:0}), 'steam');
  const partial = {...game,last_enriched_at:observation.last_enriched_at,enrichment_sources:['rawg','igdb'],
    score:0, verdict_score:0, review_count:0, score_source:source(), rawg_rating:0, platforms:['PC']};
  assert.throws(()=>vercelObservationPatch(partial,game,evidence), /Incomplete/);
  preserveRefreshEvidence(partial, {...game,score_source:'rawg',score:60});
  assert.deepEqual(partial,{...game, platforms:['PC']});
});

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

test('only an independently corroborated exact stored gallery gets observation credit without a media write',()=>{
  const owner = {...identity,unique_igdb:true};
  const rawg = {id:1,name:'Signal'};
  const screenshots = Array.from({length:6},(_,i)=>({image_id:'sc'+i,width:1920,height:1080}));
  const igdb = {id:2,name:'Signal',game_type:0,screenshots,websites:[{url:'https://store.steampowered.com/app/3/'}]};
  const stored = screenshots.map(s=>'https://images.igdb.com/igdb/image/upload/t_screenshot_big/'+s.image_id+'.jpg');
  const check = (change={},game=owner) => {
    const result=vercelObservationPatch({...identity,...observation,screenshots:stored},game,evidence,
      {rawg,igdb,stored,...change});
    assert.equal(result.updateHeader,false);
    assert.deepEqual(result.upd,observation);
    return result.evidence.galleryId;
  };
  assert.equal(check(),2);
  assert.equal(check({igdb:{...igdb,game_type:9}},{...owner,title:'Signal'}),2);
  assert.equal(check({igdb:{...igdb,game_type:9}},{...owner,title:'Other'}),null);
  assert.equal(check({igdb:{...igdb,name:'Signal™'}}),2);
  assert.equal(check({rawg:{...rawg,name:'信号'},igdb:{...igdb,name:'信号®'}}),2);
  assert.equal(check({rawg:{...rawg,name:'Café'},igdb:{...igdb,name:'Cafe\u0301'}}),2);
  const companyEvidence = {
    rawg:{...rawg,released:'2026-01-02',developers:[{name:'制作'}],publishers:[{name:'出版'}]},
    igdb:{...igdb,name:'Signal™',websites:[],first_release_date:Date.UTC(2026,0,2)/1000,
      involved_companies:[{developer:true,company:{name:'制作'}},{publisher:true,company:{name:'出版'}}]},
  };
  assert.equal(check(companyEvidence),2);
  assert.equal(check({igdb:{...igdb,websites:[...igdb.websites,...igdb.websites]}}),2);
  assert.equal(check({igdb:{...igdb,websites:[...igdb.websites,{url:'https://store.steampowered.com/app/33/'}]}}),null);
  assert.equal(check({...companyEvidence,rawg:{...companyEvidence.rawg,developers:[{name:'会社'}]}}),null);
  assert.equal(check({...companyEvidence,rawg:{...companyEvidence.rawg,released:'2015-01-02'}}),null);
  for(const [a,b] of [['信号','信号改'],['信号 2','異形 2'],['Signal™','SignalTM'],
    ['Signal','Signal+'],['Signal','Signal™ Remastered'],['™','®'],['Signal','Sign\u0430l'],['Signal','Sig™nal']]) {
    assert.equal(check({rawg:{...rawg,name:a},igdb:{...igdb,name:b}}),null);
  }
  assert.equal(check({},identity),null);
  for (const change of [
    {stored:null},{stored:stored.slice(0,5)},{stored:[...stored].reverse()},
    {stored:[...stored.slice(0,5),'https://example.org/sc5.jpg']},
    {rawg:{...rawg,id:4}},{rawg:{...rawg,name:'Signal Remastered'}},
    {igdb:{...igdb,id:4}},{igdb:{...igdb,game_type:9}},
    {igdb:{...igdb,websites:[]}},{igdb:{...igdb,websites:[{url:'https://store.steampowered.com/app/33/'}]}},
    {igdb:{...igdb,screenshots:screenshots.slice(0,5)}},
    {igdb:{...igdb,screenshots:[...screenshots.slice(0,5),screenshots[0]]}},
    {igdb:{...igdb,screenshots:[...screenshots.slice(0,5),{...screenshots[5],width:320}]}},
  ]) assert.equal(check(change),null);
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

test('protected partial observations never acquire a full game-row patch',()=>{
  const partial={...identity,...observation,enrichment_sources:['rawg','steam']};
  assert.throws(()=>vercelObservationPatch(partial,identity,evidence,{held:true}),/Incomplete/);
  assert.throws(()=>vercelObservationPatch({...identity,...observation},identity,evidence,{held:true}),/Incomplete/);
});
