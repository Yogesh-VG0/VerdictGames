import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {workerInventory,reviewWorkerRetirement,inspectWorkerIsolation} from './worker-retention.mjs';
import {planStagingBindings,releasePairConfigs} from './stage-private-bindings.mjs';

const hash=data=>createHash('sha256').update(JSON.stringify(data)).digest('hex');

// This read-only check binds the retained gateway history and the 12 old
// private versions to the proposed replacement. It grants no write authority.
export async function reviewPairReuse({verified,accountId,read,staged,readQueue,approval,clock=Date.now}){
  const gateway=staged.successor.workers.GATEWAY.name;
  const inventory=await workerInventory({read,gateway,accountId});
  const {slots,reviewPin,versionsPin}=approval;
  const review=reviewWorkerRetirement({inventory,staged,slots});
  assert.equal(review.reviewPin,reviewPin);
  const evidence=await inspectWorkerIsolation({read,inventory,staged,slots,readQueue,clock});
  assert.equal(hash(evidence.isolated.map(group=>group.versions)),versionsPin);
  const pair=releasePairConfigs(verified);
  const input={pair,inventory,staged,...evidence};
  const plan=planStagingBindings(input);
  assert.ok(plan.allocation.additional===0&&plan.priorVersions.length===12&&
    plan.allocation.jobs.every(job=>job.reuse)&&new Set(plan.allocation.jobs.map(job=>job.service)).size===12);
  const validUntil=Math.min(...evidence.isolated.map(group=>group.validUntil));
  assert.ok(clock()<validUntil);
  return {input,plan,report:{reviewPin,versionsPin,planPin:plan.planPin,validUntil,
    occupied:inventory.ids.length,additional:plan.allocation.additional,used:plan.priorVersions.length,
    retired:plan.allocation.retiredVersions.length}};
}

export function readIsolationApi(accountId,token,progress){
  assert.match(accountId,/^[a-f0-9]{32}$/);
  return async(path,opts)=>{
    assert.ok(opts.method==='GET'&&opts.redirect==='error'&&
      (path.startsWith('/accounts/'+accountId+'/workers/')||path==='/zones?account.id='+accountId+'&per_page=50'||
        /^\/zones\/[a-f0-9]{32}\/workers\/routes$/.test(path))&&!path.includes('..'));
    const step=path.startsWith('/zones')?'zones':path.split('?')[0].split('/').at(-1);
    const label=/^[a-z]+$/.test(step)?step:'version';
    progress(label);
    const response=await fetch('https://api.cloudflare.com/client/v4'+path,{method:'GET',redirect:'error',
      headers:{Authorization:'Bearer '+token},signal:AbortSignal.timeout(15000)});
    if(!response.ok){
      await response.body?.cancel();
      progress('request '+response.status+' on '+label);
      throw Error('Isolation read unavailable');
    }
    return response.json();
  };
}
