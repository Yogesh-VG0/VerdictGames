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
  assert.ok(!env.RETAINED_PACKS || env.RETAINED_PACKS==='inventory-v1');
  if(env.RETAINED_PACKS==='inventory-v1'){
    assert.equal(delivery.client.files+delivery.worker.files,origin.files);
    assert.equal(origin.files,primary.files);
  } else assert.equal(delivery.client.files+2,origin.files);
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
  assert.match(base,/^[a-f0-9-]{36}$/);
  assert.notEqual(candidate,originalVersion);
  assert.match(candidate,/^[a-f0-9-]{36}$/);
  assert.notEqual(base,candidate);
  assert.equal(await active(),base);
  let accepted=false;
  try {
    await confirm('before');
    assert.equal(await active(),base);
    await deploy(candidate);
    assert.equal(await active(),candidate);
    await readback();
    assert.equal(await active(),candidate);
    await confirm('after');
    assert.equal(await active(),candidate);
    accepted=true;
  } finally {
    if(!accepted && await active()===candidate) {
      assert.equal(await active(),candidate);
      await deploy(base);
      assert.equal(await active(),base);
    }
  }
}

// Bind the independent rollback version to a receipt from a completed main
// workflow. The prior private service can be newer after a missed origin run.
export async function originBase(versions,version,lookup,proof,now=Date.now()) {
  assert.equal(versions.length,1);
  const [{version_id:id,percentage}]=versions;
  assert.equal(percentage,100);
  assert.match(id,/^[a-f0-9-]{36}$/);
  if(id===originalVersion)return id;
  const active=await version(id);
  assert.equal(active.id,id);
  const tag=active.annotations?.['workers/tag'];
  const previous=/^origin-check-([1-9][0-9]*)$/.exec(tag)?.[1];
  assert.ok(previous && previous!==proof.run);
  assert.equal(active.env?.LEDGER?.service,'verdictgames-withdrawal-ledger-rehearsal');
  assert.equal(active.env?.ASSETS?.type,'assets');
  assert.equal(active.env?.CATALOGUE_TRIAL_ACCESS?.type,'secret_text');
  const run=await lookup(previous);
  assert.equal(run.head_repository?.full_name,'Yogesh-VG0/VerdictGames');
  assert.equal(run.head_branch,'main');
  assert.equal(run.path,'.github/workflows/catalogue-source.yml');
  assert.equal(run.workflow_id,472136651);
  assert.equal(run.status,'completed');
  assert.equal(run.run_attempt,1);
  assert.equal(String(run.id),previous);
  // A lost runner can leave a candidate without a durable receipt. Never
  // credit or reuse that generation. Once even the latest possible lease
  // has elapsed, allow the next independently verified version to replace
  // this exact, still-owned isolated pointer. Do not deploy during preflight.
  if (active.annotations['workers/message']==='Inactive origin verification' &&
      ['success','failure','cancelled','timed_out'].includes(run.conclusion) &&
      Date.parse(run.created_at)<=Date.parse(run.updated_at) &&
      Date.parse(run.updated_at)+21600000<now) return id;
  assert.equal(run.conclusion,'success');
  const page=await lookup(previous+'/artifacts?per_page=30');
  assert.equal(page.artifacts.length,page.total_count);
  const entries=page.artifacts.filter(x=>x.name.startsWith('origin-qualified-v1-'));
  assert.equal(entries.length,1);
  const [entry]=entries;
  assert.equal(entry.workflow_run.id,run.id);
  assert.equal(entry.expired,false);
  assert.ok(entry.size_in_bytes>0 && Date.parse(entry.expires_at)>now);
  const m=/^origin-qualified-v1-([a-f0-9-]{36})-([a-f0-9]{64})-([0-9]{13})$/.exec(entry.name);
  assert.ok(m && m[1]===id);
  const expires=Number(m[3]);
  assert.ok(expires<proof.expires && expires<=now+21600000);
  assert.ok(expires<=now || [proof.current,proof.previous].includes(m[2]));
  return id;
}
