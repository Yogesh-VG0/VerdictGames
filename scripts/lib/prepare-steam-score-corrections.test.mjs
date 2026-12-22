import assert from 'node:assert/strict';
import { test } from 'node:test';
import { prepareSteamScoreCorrections, resumeSteamScorePreparation } from './prepare-steam-score-corrections.mjs';

const now = Date.parse('2026-12-07T00:00:00Z');
const row = { id: '10000000-0000-4000-8000-000000000001', slug: 'example-game',
  title: 'Example Game', developer: 'Studio', steam_app_id: 1234, app_owner_count: 1,
  is_adult: false, release_date: '2026-01-01', steam_positive_count: 100, review_count: 120, steam_total_count: 130,
  igdb_rating: 80, rawg_metacritic: null };
const identity = { steam_appid: 1234, name: 'Example Game', developers: ['Studio'],
  type: 'game', release_date: { coming_soon: false } };
const summary = { total_positive: 160, total_negative: 40, total_reviews: 200 };
const read = (row, official = identity, votes = summary) => prepareSteamScoreCorrections([row], {
  clock: () => now, readIdentity: async () => official, readReviews: async () => ({ query_summary: votes }),
});

test('packages one same-AppID observation and computes all score fields from that pair', async () => {
  const [result] = await read(row);
  assert.equal(result.status, 'prepared');
  assert.equal(result.observation.positive, 160);
  assert.equal(result.observation.total, 200);
  assert.equal(result.proposed.steam_total_count, result.proposed.review_count);
  assert.equal(result.proposed.user_score, 80);
  assert.equal(result.proposed.score, result.proposed.verdict_score);
  assert.match(result.sourceRowSha256, /^[a-f0-9]{64}$/);
});

test('defers ambiguous identities, manual targets and unusable observations', async () => {
  assert.equal((await read({ ...row, app_owner_count: 2 }))[0].status, 'identity-conflicted');
  assert.equal((await read(row, { ...identity, developers: ['Other'] }))[0].status, 'identity-conflicted');
  assert.equal((await read({ ...row, manual_score: 90 }))[0].status, 'insufficient-evidence');
  assert.equal((await read(row, null))[0].status, 'unavailable');
  assert.equal((await read(row, identity, { ...summary, total_negative: 39 }))[0].status, 'insufficient-evidence');
  await assert.rejects(read({ ...row, steam_total_count: row.review_count }), /discrepancy queue/);
});

test('accepts the reviewed Peggle Nights storefront spelling for its exact AppID only', async () => {
  const peggle = { ...row, slug: 'peggle-nights', title: 'Peggle Nights', developer: 'PopCap Games', steam_app_id: 3540 };
  const storefront = { ...identity, steam_appid: 3540, name: 'Peggle™ Nights', developers: ['PopCap Games, Inc.'] };
  assert.equal((await read(peggle, storefront))[0].status, 'prepared');
  assert.equal((await read({ ...peggle, slug: 'peggle-deluxe' }, storefront))[0].status, 'identity-conflicted');
  assert.equal((await read({ ...peggle, steam_app_id: 9999 }, { ...storefront, steam_appid: 9999 }))[0].status, 'identity-conflicted');
  assert.equal((await read(peggle, { ...storefront, type: 'demo' }))[0].status, 'identity-conflicted');
});

test('resumes the exact cohort and leaves a provider-deferred row pending without repeating recorded rows', async () => {
  const rows = [row, { ...row, id: '10000000-0000-4000-8000-000000000002', steam_app_id: 2345 }]
    .map(source => ({ ...source, source_revision: '2026-12-06T23:00Z' }));
  const requests = [];
  let paused = true;
  let saved;
  const opts = {
    clock: () => now, delay: async () => {}, save: journal => { saved = structuredClone(journal); },
    async fetcher(url) {
      const addr = new URL(url);
      const appId = Number(addr.searchParams.get('appids') ?? JSON.parse(addr.searchParams.get('input_json')).appid);
      requests.push(appId);
      if (appId === 2345 && paused) return new Response(null, { status: 429 });
      return Response.json(addr.pathname.endsWith('appdetails')
        ? { [appId]: { success: true, data: { ...identity, steam_appid: appId } } }
        : { response: { query_summary: summary, reviews: [] } });
    },
  };
  const first = await resumeSteamScorePreparation(rows, undefined, opts);
  assert.equal(first.providerDeferred, true);
  assert.deepEqual(saved.results.map(evidence => evidence.status), ['prepared']);
  paused = false;
  const second = await resumeSteamScorePreparation(rows, saved, opts);
  assert.deepEqual(second.journal.results.map(evidence => evidence.status), ['prepared', 'prepared']);
  assert.deepEqual(requests, [1234, 1234, 2345, 2345, 2345]);
  await assert.rejects(resumeSteamScorePreparation(rows.toReversed(), saved, opts), /differs from the exact source cohort/);
});

test('aligned local counters can be stale without authorizing a queue write', async () => {
  const {auditAlignedSteamCounts,verifyPreparedSteamCorrection} = await import('./prepare-steam-score-corrections.mjs');
  const aligned = {...row,steam_total_count:row.review_count,source_revision:'v1'};
  const inspect = async (source,votes) => (await auditAlignedSteamCounts([source], {
    clock:()=>now, readIdentity:async()=>identity, readReviews:async()=>({query_summary:votes})
  }))[0];
  const stale=await inspect(aligned,summary);
  assert.equal(stale.status,'counts-stale');
  assert.equal(stale.proposed.review_count,200);
  assert.throws(()=>verifyPreparedSteamCorrection(aligned,stale,now));
  const current={total_positive:100,total_negative:20,total_reviews:120};
  assert.equal((await inspect(aligned,current)).status,'counts-current');
  assert.equal((await inspect({...aligned,steam_positive_count:99},current)).status,'counts-stale');
  assert.equal((await inspect({...aligned,app_owner_count:2},current)).status,'identity-conflicted');
  await assert.rejects(inspect(row,current),/matching local/);
});

test('reviewed Steam company suffixes bind one game, title, AppID and exact pair of studio names', async () => {
  const game = { ...row, slug: 'monster-hunter-wilds', title: 'Monster Hunter Wilds',
    developer: 'Capcom', steam_app_id: 2246340 };
  const listing = { ...identity, steam_appid: game.steam_app_id, name: game.title, developers: ['CAPCOM Co., Ltd.'] };
  assert.equal((await read(game, listing))[0].status, 'prepared');
  for (const [local, remote] of [
    [{ slug: 'monster-hunter' }, {}],
    [{ steam_app_id: 123 }, { steam_appid: 123 }],
    [{ developer: 'Capcom UK' }, {}],
    [{ app_owner_count: 2 }, {}],
    [{}, { name: 'Monster Hunter Wilds Deluxe' }],
    [{}, { developers: ['CAPCOM Co., Ltd.', 'Other'] }],
    [{}, { developers: ['Capcom Games LLC'] }],
    [{}, { type: 'dlc' }],
  ]) assert.equal((await read({ ...game, ...local }, { ...listing, ...remote }))[0].status, 'identity-conflicted');
});

test('reviewed store developer corrections require the exact edition, source and current studio', async () => {
  const game = {...row, id:'1dd9ef7e-3348-42f6-abcb-cacee60e2684', slug:'going-medieval',
    steam_app_id:1029780, title:'Going Medieval', developer:'Eipix Entertainment'};
  const listing = {...identity,steam_appid:1029780,name:game.title,developers:['Foxy Voxel']};
  assert.equal((await read(game,listing))[0].status,'prepared');
  for (const change of [{id:row.id},{slug:row.slug},{developer:'Other'},{app_owner_count:2}])
    assert.equal((await read({...game,...change},listing))[0].status,'identity-conflicted');
  for (const change of [{type:'dlc'},{name:'Going Medieval Deluxe'},{steam_appid:1234},
      {developers:['Other']},{developers:['Foxy Voxel','Other']}])
    assert.equal((await read(game,{...listing,...change}))[0].status,'identity-conflicted');
});

test('studio review tolerates storefront capitalization only and refuses a missing source developer',async()=>{
  const game={...row,id:'849c948b-a85d-42c3-8ad3-0c46da3a3304',slug:'tales-of-arise',steam_app_id:740130,
    title:'Tales of Arise',developer:'Bandai Namco Entertainment'};
  const store={...identity,steam_appid:740130,name:'Tales of ARISE',developers:['Bandai Namco Studios Inc.']};
  assert.equal((await read(game,store))[0].status,'prepared');
  for (const name of ['Tales of ARISE Deluxe','Tales of ARISE!'])
    assert.equal((await read(game,{...store,name}))[0].status,'identity-conflicted');
  assert.equal((await read({...game,developer:''},store))[0].status,'identity-conflicted');
});

test('preserves exact collection and co-developer credits without treating publishers as global aliases',async()=>{
  for (const [id,slug,app,title,developer,credits] of [
    ['4e101686-0892-4775-97f1-5b1608bf5ab7','monster-loves-you',226740,'Monster Loves You!',
      'Radial Games',['Radial Games Corp','Dejobaan Games, LLC']],
    ['7f1a292a-7c7f-4293-9727-5cabd8cd770a','castlevania-anniversary-collection',1018010,
      'Castlevania Anniversary Collection','Konami Digital Entertainment',['KONAMI']],
  ]) {
    const game={...row,id,slug,title,developer,steam_app_id:app};
    const listing={...identity,steam_appid:app,name:title,developers:credits};
    assert.equal((await read(game,listing))[0].status,'prepared');
    for (const change of [{id:row.id},{slug:'other'},{developer:'Other'},{app_owner_count:2}])
      assert.equal((await read({...game,...change},listing))[0].status,'identity-conflicted');
    for (const change of [{type:'dlc'},{name:title+' II'},{developers:credits.slice(1)},{developers:[...credits,'Other']}])
      assert.equal((await read(game,{...listing,...change}))[0].status,'identity-conflicted');
  }
});
test('reviewed renamed PC listing requires the exact owner, title and edition', async () => {
  const source = {...row, id:'01eec4e0-f16c-4e0c-bc84-0d98702d1a0a', slug:'fall-guys-ultimate-knockout',
    title:'Fall Guys: Ultimate Knockout', developer:'Mediatonic', steam_app_id:1097150};
  const store = {...identity, steam_appid:1097150, name:'Fall Guys', developers:['Mediatonic']};
  assert.equal((await read(source, store))[0].status, 'prepared');
  for (const change of [{app_owner_count:2}, {slug:'fall-guys'}, {developer:'Other'}, {title:'Fall Guys'}])
    assert.equal((await read({...source,...change}, store))[0].status, 'identity-conflicted');
  for (const change of [{name:'Fall Guys VR'}, {developers:['Other']}, {steam_appid:1097151}])
    assert.equal((await read(source, {...store,...change}))[0].status, 'identity-conflicted');
});
