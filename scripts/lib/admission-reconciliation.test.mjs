import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSteamReviewsUrl } from '../../src/lib/external/steam-reviews-api.mjs';
import { identityIndex, reviewQueue, reviewNextRawg, sourceObservation } from './admission-reconciliation.mjs';
import { completeSteamLinks } from './qualified-discovery-identity.mjs';

const now = Date.parse('2026-12-26T12:30:00Z');
const game = { id:'a',title:'Small & Brave',developer:'Studio',release_date:'2026-01-01',
  platforms:['PC'],release_status:'released',created_at:'2026-01-02',updated_at:'2026-01-03',
  rawg_id:null,steam_app_id:21,igdb_id:31,withdrawn:false,policyHold:false,is_adult:false,baseConfirmed:true };
const claims = g => ['steam','igdb'].map((source_name,i)=>({game_id:g.id,source_name,
  source_game_id:String(i ? g.igdb_id : g.steam_app_id)}));
const page = (...results)=>({results,count:results.length,previous:null,next:null});
const link = {store_id:1,url:'https://store.steampowered.com/app/21/Small/'};
const hit = {id:41,name:game.title};
const info = {...hit,released:game.release_date,developers:[{name:'Studio'}],
  platforms:[{platform:{name:'PC'}}],parents_count:0,tba:false};
const setup = (games=[game])=>({games,index:identityIndex(games,games.flatMap(claims)),receipts:[],now,budget:3});
async function review(data,overrides={}) {
  return reviewNextRawg({...setup(),read:async (path,options)=>{
    assert.equal(options.attempts,1);
    assert.ok(path.startsWith('/games'));
    if (path.includes('?')) assert.match(path,/Small%20%26%20Brave/);
    return data.shift();
  },...overrides});
}

test('only a complete single edition with a reverse Steam link reaches human review', async()=>{
  const result=await review([page(hit),info,page(link)]);
  assert.equal(result.status,'candidate-for-review');
  assert.equal(result.rawgId,41);
  assert.equal(result.fullRefresh,false);
  assert.equal(result.reads.length,3);
  assert.equal(result.reads[0].endpoint,'/games');
  assert.ok(result.reads.every(r=>r.sha256.length===64));
  assert.equal(await review([],{budget:2}),null);
  assert.equal((await review([page()])).status,'no-match');
  assert.equal((await review([page(hit,hit)])).status,'ambiguous-search');
  assert.equal((await review([{...page(hit),next:'more'}])).status,'incomplete-response');
  for (const change of [{parents_count:1},{tba:true},{id:42},{released:null},{developers:[]},{platforms:[]}])
    assert.equal((await review([page(hit),{...info,...change}])).status,'edition-review');
  assert.equal((await review([page(hit),info,page()])).status,'no-store-link');
  assert.equal((await review([page(hit),info,page(link,{...link,url:link.url.replace('21','22')})])).status,'store-conflict');
});

test('malformed or incomplete links never turn into absent evidence for admission',()=>{
  for (const missing of ['count','next','previous']) {
    const incomplete=page();
    delete incomplete[missing];
    assert.equal(completeSteamLinks(incomplete,41),null);
  }
  for (const bad of [{...page(link),count:2},{...page(link),next:'more'},page(null),
    page({...link,game_id:42}),page({...link,store_id:2}),page(link,{...link,url:'invalid'}),
    ...['http://store.steampowered.com/app/21','https://x@store.steampowered.com/app/21',
      'https://store.steampowered.com.invalid/app/21','https://store.steampowered.com/app/21a']
      .map(url=>page({...link,url}))]) assert.equal(completeSteamLinks(bad,41),null);
});

test('withheld siblings, stale claims, missing policy and other owners veto review',async()=>{
  for (const change of [{withdrawn:true},{is_adult:null},{policyHold:undefined},{baseConfirmed:false},
    {release_status:'upcoming'},{rawg_id:42},{steam_app_id:null}])
    assert.equal(await review([],setup([{...game,...change}])),null);
  assert.equal(await review([],{index:identityIndex([game],claims(game).slice(1))}),null);
  const other={...game,id:'b',withdrawn:true,steam_app_id:22,igdb_id:32,rawg_id:41};
  assert.equal((await review([page(hit)],setup([game,other]))).status,'ownership-conflict');
  for (const change of [{igdb_id:31},{steam_app_id:21}])
    assert.equal(await review([],setup([game,{...other,...change}])),null);
});

test('retries rotate, survive activity and never retry disputes blindly',async()=>{
  const other={...game,id:'b',steam_app_id:22,igdb_id:32};
  const failed=await reviewNextRawg({...setup(),read:async()=>{throw Error('temporary');}});
  assert.equal(failed.status,'provider-failure');
  assert.equal(failed.reads.length,1);
  const {games,index}=setup([{...game,updated_at:'2026-12-26'},other]);
  assert.deepEqual(reviewQueue(games,index,[failed],now).map(r=>r.game.id),['b']);
  assert.deepEqual(reviewQueue(games,index,[failed],now+86400000).map(r=>r.game.id),['b','a']);
  assert.equal(reviewQueue(games,index,[{...failed,status:'store-conflict'}],now+90*86400000).length,1);
  assert.throws(()=>reviewQueue(games,index,[{...failed,at:now+1}],now));
});

test('source evidence binds the exact request, revision and counts with no full credit',()=>{
  const {index}=setup();
  const q={total_positive:6,total_negative:4,total_reviews:10,review_score_desc:'Mixed'};
  const obs={id:'a',revision:game.updated_at,at:now,source:'steam-reviews',appId:21,
    url:buildSteamReviewsUrl(21,{languages:['all'],limit:1}),payload:{query_summary:q,reviews:[]}};
  const verify=change=>sourceObservation(game,index,{...obs,...change},now);
  const result=verify({});
  assert.equal(result.fields.total,10);
  assert.equal(result.fullRefresh,false);
  assert.equal(result.fields.score,undefined);
  assert.equal(result.last_enriched_at,undefined);
  for (const change of [{revision:'old'},{appId:1},{at:now+1},{at:now-3600001},{url:buildSteamReviewsUrl(21)},
    {payload:{reviews:[],query_summary:{...q,total_negative:3}}}]) assert.equal(verify(change),null);
  const player={source:'steam-players',payload:{result:1,player_count:0}};
  const url='https://api.steampowered.com/ISteamUserStats/GetNumberOfCurrentPlayers/v1/?appid=21';
  assert.equal(verify(player),null);
  for (const bad of [url+'&appid=22',url+'0',url.replace('https://','https://user@')])
    assert.equal(verify({...player,url:bad}),null);
  assert.deepEqual(verify({...player,url}).fields,{current_players:0});
});

test('invalid calendar dates are never rolled forward into eligibility',()=>{
  const {games,index}=setup([{...game,release_date:'2026-02-30'}]);
  assert.deepEqual(reviewQueue(games,index,[],now),[]);
});
