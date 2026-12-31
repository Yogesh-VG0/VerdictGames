import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {verifySteamDiscoveryReceipt} from './vercel-discovery-readiness.mjs';

const now = Date.parse('2026-12-22T15:00:00Z');
function proposal(patch = {}) {
  const mappings = [['igdb','123'],['steam','456']];
  const record = {
    slug:'fixture-game', title:'Fixture Game', rawg_id:null, igdb_id:123, steam_app_id:456,
    steam_url:'https://store.steampowered.com/app/456', release_date:'2026-12-09', release_status:'released',
    is_free:false, developer:'Fixture Studio', publisher:'Fixture Studio',
    header_image:'https://images.igdb.com/igdb/image/upload/t_screenshot_big/sc123.jpg',
    cover_image:'https://images.igdb.com/igdb/image/upload/t_cover_big_2x/co123.jpg',
    description:'Game description', tags:[], genres:['Strategy'], platforms:['PC'], ...patch,
  };
  const digest = createHash('sha256').update(JSON.stringify({mappings,record})).digest('hex');
  return {id:'fixture', finished_at:new Date(now-1000), proof:{mappings,digest,
    record:Object.fromEntries(Object.entries(record).reverse()), observedAt:new Date(now-2000).toISOString()}};
}

test('rebuild qualified digest across jsonb ordering and either canonical store spelling',()=>{
  const first=verifySteamDiscoveryReceipt(proposal(),now);
  const second=verifySteamDiscoveryReceipt(proposal({steam_url:'https://store.steampowered.com/app/456/'}),now);
  assert.equal(first.game.id,second.game.id);
  assert.equal(first.game.steam_app_id,456);
});
test('reject changed provider evidence, unconfirmed release and unrelated store',()=>{
  const row=proposal();
  row.proof.record.developer='Other';
  assert.throws(()=>verifySteamDiscoveryReceipt(row,now),/drift/);
  for(const patch of [{release_date:'2027-01-02'}, {steam_url:'https://store.steampowered.com/app/457/'},
    {platforms:['PS5']},{cover_image:null},{rawg_id:3}])
    assert.throws(()=>verifySteamDiscoveryReceipt(proposal(patch),now));
});
test('reject expired evidence even with a more recent successful job',()=>{
  const row=proposal();
  row.proof.observedAt=new Date(now-86400000).toISOString();
  assert.throws(()=>verifySteamDiscoveryReceipt(row,now),/Stale/);
});

test('admit verified future dates and preserve the Nintendo digest order',()=>{
  const upcoming=proposal({release_date:'2027-01-02',release_status:'upcoming'});
  assert.equal(verifySteamDiscoveryReceipt(upcoming,now).game.is_provisional,true);
  const row=proposal();
  const {slug,title,rawg_id,igdb_id,release_date,release_status,is_free,developer,publisher,header_image,cover_image,description,tags,genres}=row.proof.record;
  const store={provider:'nintendo',id:'70010000000012',url:'https://www.nintendo.com/us/store/products/fixture-game-switch/',releaseDate:release_date,platform:'Nintendo Switch'};
  const record={slug,title,rawg_id,igdb_id,steam_app_id:null,steam_url:null,release_date,release_status,is_free,
    developer,publisher,header_image,cover_image,platforms:[store.platform],description,tags,genres,console_store:store};
  const mappings=[['igdb','123'],['nintendo',store.id]];
  const digest=createHash('sha256').update(JSON.stringify({mappings,record})).digest('hex');
  row.proof={...row.proof,mappings,digest,record:{...record,console_store:Object.fromEntries(Object.entries(store).reverse())}};
  assert.equal(verifySteamDiscoveryReceipt(row,now).game.steam_app_id,null);
  row.proof.record.console_store.id='70010000000013';
  assert.throws(()=>verifySteamDiscoveryReceipt(row,now));
});
