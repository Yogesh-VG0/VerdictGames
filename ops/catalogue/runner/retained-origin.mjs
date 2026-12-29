import assert from 'node:assert/strict';
import {verifyPair} from './freshness.mjs';
import {verifyHydration} from './browser-gate.mjs';
import {authorizeSlot} from './trial-policy.mjs';

export const originSlot='verdictgames-free-opennext-poc';
export const originalVersion='61242eff-12a8-4e43-a25a-84615a9ee2c1';

// This qualification has no public route. It must not race another update,
// reuse an older source check, or promote on a successful upload alone.
export function verifiedOriginInput(env,input,now=Date.now()) {
  authorizeSlot(env);
  assert.equal(env.RETAINED_ORIGIN,'paired-v1');
  assert.equal(env.SERVICE_RUN,'true');
  const {primary,origin,freshness,service,receipt,delivery}=input;
  const bound=verifyPair(primary,origin,freshness,now);
  assert.equal(bound.run,env.GITHUB_RUN_ID);
  assert.equal(bound.commit,env.GITHUB_SHA);
  assert.match(bound.projection,/^[a-f0-9]{64}$/);
  assert.equal(service.projection,bound.projection);
  assert.equal(service.id,receipt.candidate);
  assert.match(service.id,/^[a-f0-9-]{36}$/);
  assert.equal(receipt.id,primary.id);
  assert.equal(receipt.serving,true);
  assert.equal(receipt.public,false);
  assert.equal(receipt.restored,null);
  assert.equal(receipt.binding,origin.generation);
  assert.deepEqual(receipt.freshness,freshness);
  for(const field of ['run','commit','generation','current','expires','capturedAt']) {
    assert.equal(service[field],origin[field]);
    assert.equal(receipt[field],origin[field]);
  }
  assert.equal(delivery.active,false);
  assert.equal(delivery.client.current,origin.current);
  assert.equal(delivery.client.previous,origin.previous);
  assert.equal(delivery.client.files+2,origin.files);
  assert.equal(delivery.generation,origin.generation);
  assert.equal(delivery.expires,origin.expires);
  assert.equal(delivery.capturedAt,origin.capturedAt);
  assert.equal(origin.expires-origin.capturedAt,21600000);
  assert.deepEqual(receipt.documents.map(x=>x.path),['/game/portal-2','/developers/wooden-crow']);
  verifyHydration(receipt.browser.hydration,origin.generation);
  return bound;
}

export function compareOriginReadback(input,readback) {
  const {receipt,origin}=input;
  assert.equal(readback.binding,origin.generation);
  assert.equal(readback.browser.generation,origin.generation);
  assert.deepEqual(readback.rows.map(({path,length,generation,expires})=>({path,length,generation,expires})),
    receipt.documents.map(({path,length})=>({path,length,generation:origin.generation,expires:origin.expires})));
  for(const field of ['files','bytes','digest','history'])
    assert.deepEqual(readback.browser[field],receipt.browser[field]);
  verifyHydration(readback.browser.hydration,origin.generation);
}

export async function qualifyOrigin({active,deploy,readback,confirm,base,candidate}) {
  assert.equal(base,originalVersion);
  assert.match(candidate,/^[a-f0-9-]{36}$/);
  assert.notEqual(base,candidate);
  assert.equal(await active(),base);
  let accepted=false;
  try {
    await confirm();
    assert.equal(await active(),base);
    await deploy(candidate);
    assert.equal(await active(),candidate);
    await readback();
    assert.equal(await active(),candidate);
    await confirm();
    accepted=true;
  } finally {
    if(!accepted && await active()===candidate) {
      assert.equal(await active(),candidate);
      await deploy(base);
      assert.equal(await active(),base);
    }
  }
}
