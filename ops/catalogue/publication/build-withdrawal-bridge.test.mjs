import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { planFullCatalogueStage } from './stage-full-catalogue.mjs';
import { projectCurrentPublicGame } from '../database/public-catalogue-projection.mjs';
import { staticRouteIdentityDigest } from './publish-dirty-catalogue.mjs';
import { migrationDigest as hash } from './reconcile-current-data.mjs';
import { prepareGameApiAssets } from './game-api-projections.mjs';
import { prepareWithdrawalBridge,finishWithdrawalBridge } from './build-withdrawal-bridge.mjs';

const uuid = n => '00000000-0000-4000-8000-'+String(n).padStart(12,'0');
function config(generation,n){
  const workers=Object.fromEntries(['GATEWAY','ORIGIN','SHELL','OWNER','SEARCH','EXPLORE'].map((role,i)=>
    [role,{name:'verdictgames-'+role.toLowerCase()+(role==='GATEWAY'?'':'-'+n),version:uuid(n+i),etag:hash(n+i)}]));
  return {accountId:'a'.repeat(32),applicationBuild:hash(111),sourceProjectRef:'a'.repeat(20),
    cloudflareRouting:{zoneId:'b'.repeat(32),workers,signedOrigin:generation,runtimePin:hash(n),pin:hash(n+1)}};
}
function fixture(){
  const origin='https://www.verdict.games',directory=mkdtempSync(join(tmpdir(),'bridge-'));
  const id=uuid(11),game='/game/fixture-title',developer='/developers/fixture-studio';
  const hidden=Array.from({length:6},(_,i)=>({id:uuid(i+1),slug:'retired-'+i}));
  const software={id:'c3517735-1a66-4cd6-82bd-5ab6a375a5a4',slug:'wallpaper-engine'};
  const denied=hidden.map(g=>g.id);
  const active={workerVersion:uuid(9),workerContentEtag:hash(2),generation:hash(1),epoch:2,expiresAt:500,
    routingVersion:'dpl_oldsite',projectionSha256:hash(3),sourceControlsSha256:hash(4),
    assetSha256:hash(5),sitemapSha256:hash(6)};
  const first={before:'2',gameIds:denied,commandId:uuid(8),intentSha256:hash(20),receiptSha256:hash(21),
    currentControlsSha256:hash(4),sealedControlsSha256:hash(7),sourceXid:'3'};
  const prior={kind:'generation',active,denied,source:{controlsSha256:hash(4),projectRef:'a'.repeat(20)},
    successor:{workerVersion:uuid(16),generation:hash(16)},until:85,canaries:{visible:[game,developer],
      denied:hidden.map(g=>'/game/'+g.slug)},servingRollback:{release:{workerVersion:uuid(17),generation:hash(17)}},
    plan:{manifest:{fullCatalogueStage:hash(9),servingSourceWithdrawal:first}}};
  const paths=['/','/about','/calendar','/compare','/deals','/explore','/free-to-play','/lists','/news',
    '/privacy','/reviews','/search','/terms',game,developer];
  const docs=Object.fromEntries(paths.map(p=>[p==='/'?'index.html':p.slice(1)+'.html',
    '<link rel="canonical" href="'+origin+p+'"><p>'+([game,developer].includes(p)?id:p)+'</p>']));
  docs['sitemap.xml']=paths.map(p=>'<loc>'+origin+p+'</loc>').join('');
  docs['sitemap-catalogue.xml']=docs['sitemap.xml'];
  docs['_next/static/site.js']='export {};';
  const projection={schemaVersion:1,before:'2',players:[],mobile:[],games:[projectCurrentPublicGame(
    {id,slug:'fixture-title',developer:'Fixture Studio',cover_image:'example.png',title:'Fixture',is_adult:false})]};
  const seal={before:'2',projectionDigest:hash(projection),visibleIdentitySha256:hash([[id,'fixture-title']]),
    servingPlanSha256:hash(33)};
  const prepared=prepareGameApiAssets({projection,ids:[id],now:99,expiresAt:190,receipt:seal,
    rank:()=>[[id,{all:[],quality:[]}]]});
  Object.assign(docs,Object.fromEntries(prepared.assets));
  const hashes={},manifest={};
  for(const [path,bytes] of Object.entries(docs)){
    const file=join(directory,path);
    mkdirSync(dirname(file),{recursive:true});
    writeFileSync(file,bytes);
    hashes[path]=createHash('sha256').update(bytes).digest('hex');
    manifest['/'+path]={hash:hashes[path].slice(0,32),size:Buffer.byteLength(bytes)};
  }
  const stage=planFullCatalogueStage({projection,d1Receipt:seal,source:{kind:'frozen-projection',complete:true,
    controlsSha256:first.sealedControlsSha256,projectionSha256:hash(projection)}}).receipt;
  const receipt={id:uuid(77),actorId:uuid(88),automated:false,outcome:'committed',sourceXid:'4',digest:hash(40),
    result:[{id:software.id,catalogueHidden:true}],targets:{games:[software.id]},deletedGames:[]};
  const barrier={command_id:receipt.id,outcome:'committed',source_xid:'4',receipt_sha256:hash(receipt),
    intent_sha256:receipt.digest,hidden_games_json:JSON.stringify([software.id]),deleted_games_json:'[]',automation_intent:null};
  const state={epoch:4,generation:active.generation,manifestSha256:null,pending:0,denied:[...denied,software.id].sort()};
  const inventory={origin,games:[...projection.games,...hidden,software],projection,aliases:{}};
  return {directory,previous:{id:hash(prior),candidate:prior},held:config(active.generation,10),
    controls:{restricted:true,sha256:hash(44)},fields:{stage,seal,projectionDigest:hash(projection),
      deniedIdentitiesSha256:hash([...hidden,software].map(g=>[g.id,g.slug]).sort()),aliasOwners:[],
      staticRouteIdentitySha256:staticRouteIdentityDigest(projection.games,[]),gameApiAssets:prepared.receipt},
    incumbent:{baseGeneration:active.generation,kind:'scoped-incumbent-withdrawal-v1',projectionDigest:active.projectionSha256,
      incumbentIdentitySha256:hash(inventory.games.map(g=>[g.id,g.slug]).sort()),visibleIdentitySha256:seal.visibleIdentitySha256,
      targetsSha256:hash([software]),deniedSha256:hash(state.denied)},
    from:100,until:150,expiresAt:200,sealedAt:99,inventory,checkpoint:{hashes,manifest},state,receipt,
    barrier,commandId:receipt.id,actorId:receipt.actorId,hiddenCount:1};
}

test('draft and detached upload readback preserve both generations without signing',async()=>{
  const input=fixture();
  const {candidate,releases,parts}=await prepareWithdrawalBridge(input,101);
  assert.equal(parts[0][3],candidate.plan.manifest.bridgeDocuments.servingStaticCheckpointSha256);
  const pins={configs:{active:input.held,successor:config(releases.successor.generation,20),
      recovery:config(releases.recovery.generation,30)},
    successor:{workerVersion:uuid(45),workerContentEtag:hash(45),generation:releases.successor.generation},
    recovery:{workerVersion:uuid(46),workerContentEtag:hash(46),generation:releases.recovery.generation}};
  const result=await finishWithdrawalBridge(input,pins,102);
  assert.equal(hash(JSON.parse(result.body)),result.id);
  assert.equal(createHash('sha256').update(result.body).digest('hex'),result.stagedRelease);
  assert.equal(result.signature,undefined);
  await assert.rejects(finishWithdrawalBridge(input,{...pins,recovery:pins.successor},102));
  await assert.rejects(finishWithdrawalBridge(input,pins,150));
});

test('refuse stale, incomplete, conflicting or uncommitted readbacks',async()=>{
  const f=fixture();
  for(const change of [x=>x.controls.restricted=false,x=>x.state.pending=1,x=>x.hiddenCount=0,
    x=>x.barrier.deleted_games_json='["foreign"]',x=>x.barrier.receipt_sha256=hash('wrong'),
    x=>x.fields.stage.games++,x=>x.fields.seal.before='9',x=>x.previous.id=hash('other'),
    x=>x.incumbent.visibleIdentitySha256=hash('wrong'),x=>x.incumbent.incumbentIdentitySha256=hash('old'),
    x=>x.actorId=uuid(99),x=>x.until=500]){
    const next=structuredClone(f);change(next);
    await assert.rejects(prepareWithdrawalBridge(next,101));
  }
});
