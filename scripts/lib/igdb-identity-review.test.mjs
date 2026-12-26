import test from 'node:test';
import assert from 'node:assert/strict';
import { assessIgdbIdentity, catalogueSourceProvenance, readIgdbIdentities } from './igdb-identity-review.mjs';

const scope = { steamIds: [101], resolveSteamIds: [101], igdbIds: [], budget: 3 };
const game = { title: 'Example II', developer: 'Studio', release_date: '2026-01-01',
  steam_app_id: 101, is_adult: false, withdrawn: false, policyHold: false, platforms: ['PC'] };
const link = { id: 15, external_game_source: 81, uid: '101', game: 204 };
const detail = { id: 204, name: game.title, first_release_date: 1767225600,
  release_dates: [{ date: 1767225600, platform: 6, date_format: { format: 'YYYYMMDD' } }],
  platforms: [{ id: 6, name: 'PC (Microsoft Windows)' }], cover: { image_id: 'a' },
  involved_companies: [{ developer: true, company: { name: game.developer } }],
  game_type: 0, external_games: [link] };
const saved = { reads: [
  { endpoint: 'external_games', scope: ['101'], observedAt: '2026-01-01T01:00:00Z' },
  { endpoint: 'games', scope: [204], observedAt: '2026-01-01T01:02:00Z' }
], steamSource: 81, games: [detail], links: [link] };

test('timestamps and snapshots stay bound to their source, claim and game',()=>{
  const row = {...game, id:'one', rawg_id:23, last_enriched_at:'2026-01-01T00:00:00Z'};
  const steam = {game_id:'one',source_name:'steam',source_game_id:'101',last_synced_at:'2025-01-01T00:00:00Z'};
  const rawg = {game_id:'one',source_name:'rawg',source_game_id:'23'};
  const report = catalogueSourceProvenance(row,[steam,{...steam,game_id:'two'},
    {...steam,source_game_id:'102',raw_data:{steam_appid:102}},
    {...rawg,raw_data:{id:42}},{...rawg,source_name:'other'}]);
  assert.equal(report.sources.length,3);
  assert.equal(report.lastEnrichedAt,row.last_enriched_at);
  assert.equal(report.sources[0].syncedAt,steam.last_synced_at);
  assert.equal(report.sources[0].snapshotMatchesClaim,null);
  assert.equal(report.sources[1].exactStoredKey,false);
  assert.equal(report.sources[1].snapshotMatchesClaim,true);
  assert.equal(report.sources[2].snapshotMatchesClaim,false);
  assert.equal(report.sources[2].syncedAt,null);
});

test('evidence uses the typed Steam source, deduplicates and separates observation times', async()=>{
  const calls = [];
  const evidence = await readIgdbIdentities((endpoint,body)=>{
    assert.doesNotMatch(body,/category/);
    calls.push(endpoint);
    if (endpoint === 'external_game_sources') return [{id:81,name:'Steam'}];
    if (endpoint === 'external_games') {
      assert.match(body,/external_game_source = 81 & uid = \("101"\)/);
      return [link];
    }
    assert.match(body,/where id = \(204\); limit 1;/);
    return [detail];
  },{...scope,steamIds:[101,101]});
  assert.deepEqual(calls,['external_game_sources','external_games','games']);
  assert.equal(assessIgdbIdentity(game,evidence).status,'corroborated-for-review');
  const row = assessIgdbIdentity(game,saved);
  assert.equal(row.linkObservedAt,saved.reads[0].observedAt);
  assert.equal(row.detailObservedAt,saved.reads[1].observedAt);
  assert.equal(assessIgdbIdentity({...game,steam_app_id:null},saved).status,'no-steam-id');
  assert.equal(assessIgdbIdentity({...game,is_adult:null},saved).status,'safety-hold');
  for (const hold of [{withdrawn:true},{policyHold:true},{withdrawn:undefined},{policyHold:null}])
    assert.deepEqual(assessIgdbIdentity({...game,...hold},saved),{status:'safety-hold'});
});

test('no malformed IDs, unsafe expansion, silent retries or implicit budget', async()=>{
  for (const change of [{steamIds:[0]},{steamIds:['1);']},{igdbIds:[2**31]},{resolveSteamIds:[9]},
    {steamIds:Array(601).fill(2)},{budget:undefined},{budget:13},{budget:2}])
    await assert.rejects(readIgdbIdentities(assert.fail,{...scope,...change}),/Invalid identity/);
  let attempts = 0;
  await assert.rejects(readIgdbIdentities(()=>{ attempts++; throw Error('429'); },scope),/429/);
  assert.equal(attempts,1);
  await assert.rejects(readIgdbIdentities(()=>[{id:1,name:'Other'}],scope),/Ambiguous/);
  await assert.rejects(readIgdbIdentities(()=>[{id:8}],{
    steamIds:[],resolveSteamIds:[],igdbIds:[9],budget:1}),/Mismatched/);
  await assert.rejects(readIgdbIdentities(()=>[{id:9,external_games:[null]}],{
    steamIds:[],resolveSteamIds:[],igdbIds:[9],budget:1}),/Mismatched/);
});

test('out-of-scope or saturated links cannot certify an absent mapping',async()=>{
  for (const links of [[{...link,uid:'201'}],[{...link,external_game_source:7}],
    Array.from({length:500},(_,i)=>({...link,id:i+1}))]) {
    await assert.rejects(readIgdbIdentities(endpoint=>endpoint==='external_game_sources'
      ? [{id:81,name:'Steam'}] : links,scope),/Incomplete or mismatched/);
  }
});

test('reused apps, competing IDs, children, editions and imprecise dates stay in review',()=>{
  const check = (detailChanges={},other={},local={}) =>
    assessIgdbIdentity({...game,...local},{...saved,games:[{...detail,...detailChanges}],...other}).status;
  assert.equal(check({}, {reads:[]}), 'unobserved');
  assert.equal(check({}, {links:[]}), 'no-external-link');
  assert.equal(check({}, {links:[link,{...link,id:16}]}), 'ambiguous-external-link');
  assert.equal(check({}, {links:[link,{...link,id:16,uid:'55'}]}), 'shared-target');
  assert.equal(check({}, {}, {igdb_id:55}), 'stored-id-conflict');
  assert.equal(check({}, {games:[]}), 'detail-unavailable');
  assert.equal(check({game_type:undefined}), 'unknown-type');
  for (const change of [{game_type:11},{game_type:1},{version_parent:13},{parent_game:15}])
    assert.equal(check(change),'separate-product');
  for (const change of [[],[link,link],[{...link,id:99}],[{...link,uid:'102'}]])
    assert.equal(check({external_games:change}),'reverse-link-conflict');
  for (const change of [{name:'Example I'},{involved_companies:[]},{platforms:[]},{cover:null},
    {first_release_date:0},{release_dates:[{...detail.release_dates[0],date_format:{format:'YYYY'}}]}])
    assert.equal(check(change),'metadata-review');
});

test('alias corroboration cannot override an edition name conflict',()=>{
  const result=assessIgdbIdentity(game,{...saved,games:[{...detail,name:'Other',
    alternative_names:[{name:game.title}]}]});
  assert.equal(result.aliasMatch,true);
  assert.equal(result.status,'metadata-review');
});
