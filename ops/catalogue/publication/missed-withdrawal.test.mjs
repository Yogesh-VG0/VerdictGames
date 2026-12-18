import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cloudflareRouteIdentity } from './cloudflare-routing.mjs';
import { migrationDigest as digest } from './reconcile-current-data.mjs';
import { buildMissedWithdrawal, isMissedWithdrawal, verifyMissedWithdrawal } from './missed-withdrawal.mjs';

function fixture() {
  const workers = Object.fromEntries(['GATEWAY','ORIGIN','SHELL','OWNER','SEARCH','EXPLORE'].map((role,i) =>
    [role,{name:'verdictgames-test-'+i,version:'01234567-0123-4567-89ab-01234567890'+i,etag:digest(i)}]));
  const config = { accountId:'a'.repeat(32),cloudflareRouting:{zoneId:'b'.repeat(32),pin:digest(1),
    signedOrigin:digest(2),runtimePin:digest(3),workers} };
  const active = { generation:digest(2),routingVersion:cloudflareRouteIdentity(config),expiresAt:300,epoch:5 };
  const target = { id:'c3517735-1a66-4cd6-82bd-5ab6a375a5a4',slug:'wallpaper-engine' };
  const denied = ['1','2','3','4','5','6',target.id];
  const tombstonesSha256 = digest(denied);
  const settlement = {commandId:'command',receiptSha256:digest(4)};
  const manifest = { tombstonesSha256, incumbentWithdrawal:{deniedSha256:tombstonesSha256,targetsSha256:digest([target])},
    withdrawalRoutingHandoff:{to:active.routingVersion}, bridgeDocuments:{servingSourceWithdrawal:{...settlement,gameIds:denied}} };
  const successor = {epoch:7,expiresAt:5000000,generation:digest(manifest)};
  const candidate = {kind:'generation',retireExpiredServing:digest(10),from:100,until:200,active,successor,
    scopedWithdrawalRecovery:{...successor,generation:digest({...manifest,withdrawalRecoveryOf:successor.generation})},
    source:{kind:'frozen-projection',complete:true,sealedAt:92},plan:{generation:successor.generation,manifest},
    denied,withdrawal:{...settlement,targets:[target]}};
  const previous = {candidate,id:digest(candidate)};
  return {config,previous,next:buildMissedWithdrawal(previous,301,400)};
}

test('one new clock window after the revoked incumbent expiry preserves both certificates and original seal',()=>{
  const {config,previous,next}=fixture();
  verifyMissedWithdrawal(previous,next,301,config);
  assert.ok(isMissedWithdrawal(JSON.parse(JSON.stringify(next))));
  assert.equal(next.source.sealedAt,92);
  assert.equal(next.retireExpiredServing,previous.id);
  assert.throws(()=>buildMissedWithdrawal({candidate:next,id:digest(next)},500,600));
  for (const now of [300,400,401]) assert.throws(()=>verifyMissedWithdrawal(previous,next,now,config));
  for (const times of [[200,300],[100,199],[301,301],[301,3600302],[4999999,5000000]])
    assert.throws(()=>buildMissedWithdrawal(previous,...times));
});

test('reject modified proof, route, settlement, identity, prior digest and recovery',()=>{
  for (const mutate of [x=>x.denied.pop(),x=>x.source.sealedAt++,x=>x.withdrawal.commandId='other',
    x=>x.scopedWithdrawalRecovery.expiresAt++,x=>x.missedWithdrawal.from++,x=>x.plan.extra=true,
    x=>x.retireExpiredServing=digest('wrong'),x=>x.active.epoch++,x=>x.successor.generation=digest(5)]) {
    const {config,previous,next}=fixture();
    mutate(next);
    assert.equal(isMissedWithdrawal(next),false);
    assert.throws(()=>verifyMissedWithdrawal(previous,next,301,config));
  }
  const {config,previous,next}=fixture();
  assert.throws(()=>verifyMissedWithdrawal({...previous,id:digest(0)},next,301,config));
  config.cloudflareRouting.workers.GATEWAY.etag=digest(55);
  assert.throws(()=>verifyMissedWithdrawal(previous,next,301,config));
});
