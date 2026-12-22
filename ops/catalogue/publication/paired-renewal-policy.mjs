import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {bridgeWindow} from './bridge-window.mjs';
import {migrationDigest as digest} from './reconcile-current-data.mjs';
import {reviewWorkerRetirement,workerCapacity} from './worker-retention.mjs';

const sha=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x);
const check=value=>assert.ok(value,'Renewal is outside protected paired policy');
const hour=3600000;
const hash=s=>createHash('sha256').update(s).digest('hex');

// Owner approval is an exact protected environment secret plus a separate
// enable digest. A branch update or any policy edit disarms unattended work.
export function renewalPolicy(env,mode){
  const raw=env.CATALOGUE_PAIR_POLICY;
  check(typeof raw==='string'&&raw.length<8192&&hash(raw)===env.CATALOGUE_PAIR_POLICY_ENABLED&&
    env.GITHUB_ACTIONS==='true'&&env.GITHUB_REPOSITORY==='Yogesh-VG0/VerdictGames'&&env.GITHUB_REF==='refs/heads/main'&&
    env.GITHUB_RUN_ATTEMPT==='1'&&env.GITHUB_TRIGGERING_ACTOR===env.GITHUB_ACTOR&&env.GITHUB_ACTOR&&
    env.CATALOGUE_SCOPED_PUBLICATION_HOLD==='true'&&env.CATALOGUE_PUBLISHER_ENABLED==='false'&&
    !env.CATALOGUE_PAIR_PRIVATE_ONCE&&!env.PRIVATE_PAIR_REQUEST&&!env.PAIR_REUSE_REVIEW&&
    !env.CATALOGUE_PAIR_PUBLIC_ONCE&&!env.PAIR_PUBLIC_REQUEST&&env.RECOVER_CLOSED_PAGES!=='true'&&
    !env.CATALOGUE_GATEWAY_ONCE&&!env.CATALOGUE_HELD_BRIDGE&&!env.CATALOGUE_FROZEN_RESTORE_ONCE&&
    env.CATALOGUE_REVIEWED_STEAM_CORRECTION_ENABLED!=='true'&&mode.full===true&&
    (env.GITHUB_WORKFLOW==='Scheduled maintenance'&&env.GITHUB_EVENT_NAME==='workflow_dispatch'&&
      env.GITHUB_ACTOR_ID==='363931734'&&Number.isSafeInteger(mode.slot)&&
      (mode.leadHours===8&&!mode.feedSlot ||
       mode.leadHours===6&&mode.feedSlot===mode.slot-80*60000&&!mode.continuation)||
     env.GITHUB_WORKFLOW==='Prepare protected paired renewal'&&env.GITHUB_EVENT_NAME==='schedule'&&mode.leadHours===6));
  const p=JSON.parse(raw);
  check(p.kind==='frozen-pair-rotation-v1'&&p.head===env.GITHUB_SHA&&/^[a-f0-9]{40}$/.test(p.head)&&
    [p.application,p.static,p.source,p.controls,p.table,p.denied,p.names].every(sha)&&
    Number.isSafeInteger(p.epoch)&&p.ring.length>=3&&p.ring.length<=6&&
    p.ring.every(pair=>pair.length===2&&pair.every(slot=>/^[a-f0-9]{12}$/.test(slot)))&&
    new Set(p.ring.flat()).size===p.ring.length*2);
  return p;
}

export function checkFrozenRenewal({policy:p,verified,prior,now}){
  const {draft:{candidate:c},runtime,rendered}=verified.result;
  const {active,successor,servingRollback:r}=c;
  check(!Object.hasOwn(c,'closedPages')&&verified.sample===false&&rendered.full===true&&rendered.issued<=now&&
    rendered.expires>c.predecessorPages+hour&&c.predecessorPages>now+65*60000&&
    c.predecessorPages<=now+8*hour&&rendered.expires<=successor.expiresAt&&
    successor.expiresAt<=now+24*hour&&c.recoveryPredecessor===digest(prior)&&
    c.kind==='generation'&&c.plan.expectedActive===prior.successor.generation&&
    c.source.kind==='frozen-projection'&&c.source.complete===true&&digest(c.source)===digest(prior.source)&&
    digest([...c.denied].sort())===p.denied&&digest(c.denied)===digest(prior.denied)&&
    c.denied.length===7&&r.tableGeneration===p.table&&r.tableGeneration===prior.servingRollback.tableGeneration&&
    digest(r.previousBridge)===digest(prior.plan.manifest)&&!c.withdrawal&&!c.replacement&&
    !c.scopedWithdrawalRecovery&&!c.plan.manifest.providerMetadata&&!c.plan.manifest.discovery&&
    runtime.length===2&&runtime.every(l=>l.receipt.build===p.application)&&
    bridgeWindow({...c,from:now,until:now+hour}));
  const expected={...prior.plan.manifest,expiresAt:successor.expiresAt,
    frozenDocumentsSha256:c.plan.manifest.frozenDocumentsSha256};
  assert.deepEqual(expected,c.plan.manifest);
  assert.deepEqual({...prior.successor,routingVersion:active.routingVersion},active);
  for(const release of [active,successor,r.release])check(release.assetSha256===p.static&&
    release.projectionSha256===p.source&&release.sourceControlsSha256===p.controls&&release.epoch===p.epoch);
  check(successor.expiresAt===r.release.expiresAt&&new Set([active.generation,successor.generation,r.release.generation]).size===3);
}

// Rotate complete pairs. Preserve both the current pair and the immediately
// previous pair. The selected routes must have expired independently.
export async function nextRetirement({policy,inventory,staged,read,now}){
  const capacity=workerCapacity(inventory,staged);
  check(digest(inventory.ids)===policy.names&&capacity.used<=100);
  const cursor=policy.ring.findIndex(pair=>pair.every((s,i)=>s===capacity.protectedSlots[i]));
  check(cursor>=0);
  const slots=policy.ring[(cursor+1)%policy.ring.length];
  const retirement=reviewWorkerRetirement({inventory,staged,slots});
  const versions=[];
  for(const group of retirement.groups){
    const groupVersions=[];
    for(const service of group.services){
      const root='/accounts/'+inventory.accountId+'/workers/scripts/'+service;
      const get=async suffix=>{
        const response=await read(root+suffix,{method:'GET',redirect:'error'});
        check(response.success===true);
        return response.result;
      };
      const dep=(await get('/deployments')).deployments[0];
      check(dep.versions.length===1&&dep.versions[0].percentage===100);
      const id=dep.versions[0].version_id;
      check(/^[0-9a-f-]{36}$/.test(id));
      groupVersions.push(id);
      if(service.endsWith('-shell')){
        const version=await get('/versions/'+id);
        const vars=Object.fromEntries(version.resources.bindings.filter(b=>b.type==='plain_text').map(b=>[b.name,b.text]));
        check(version.id===id&&/^\d{13}$/.test(vars.SHELL_LAST_EXPIRES)&&Number(vars.SHELL_LAST_EXPIRES)<now&&
          sha(vars.PUBLIC_CATALOGUE_GENERATION)&&![staged.successor.signedOrigin,staged.recovery.signedOrigin].includes(vars.PUBLIC_CATALOGUE_GENERATION));
      }
    }
    versions.push(groupVersions);
  }
  return {slots,reviewPin:retirement.reviewPin,versionsPin:hash(JSON.stringify(versions))};
}
