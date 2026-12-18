import { createHash } from 'node:crypto';
import { requireShellOverlap, shellRefreshDue } from './stage-shell-refresh.mjs';
import { verifyQueryPair, queryRoles } from './partition-queries.mjs';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const hex = /^[a-f0-9]{64}$/;
export function shellIdentity(receipt) {
  const {source,application,catalogue,queries}=receipt;
  return hash([source.generation,source.build,source.revision,source.epoch,source.certificateExpires,
    application.pin,application.expires,catalogue.pin,catalogue.expires,queries,...queryRoles(source).slice(2)]);
}

// One bounded invocation. The private authority must independently verify the
// signed generation, current routing, quota and journal. No DNS, first
// activation, certificate extension, visibility change or cross-source switch.
// The journal CAS and serving pointer must use one durable transaction.
export async function renewQueryShell({publisher,clock=Date.now,expectedPrevious}) {
  const prepared=await prepareQueryRenewal({publisher,clock,expectedPrevious});
  if(prepared.state==='current')return prepared;
  const {previous,target,incumbent,commit}=prepared;
  if(incumbent===previous) {
    // On a lost acknowledgement, read the authoritative pointer. Never
    // blindly issue a second write or switch back to a stale incumbent.
    try { await publisher.compareAndPublish(commit); }
    catch { /* authoritative readback below */ }
  }
  const live=await publisher.readVerifiedActive();
  if(shellIdentity(live)!==target || clock()>=live.catalogue.expires || clock()>=live.application.expires)
    throw Error('Unconfirmed publication');
  return {state:'renewed',target,due:shellRefreshDue(live)};
}

// Stop before the serving CAS so paired publication can commit both or neither.
export async function prepareQueryRenewal({publisher,clock=Date.now,expectedPrevious}) {
  const active=await publisher.readVerifiedActive();
  if(typeof active.queries!=='string'||!hex.test(active.queries))throw Error('Missing current query pair');
  const previous=shellIdentity(active);
  if(expectedPrevious!==undefined && expectedPrevious!==previous)throw Error('Armed pointer changed');
  const due=shellRefreshDue(active);
  if(clock()<due)return {state:'current',due};
  const cutoff=due+60000;
  if(clock()>=cutoff)throw Error('Renewal overlap exhausted');
  // Immutable first-writer checkpoints. A duplicate runner resumes the same
  // exact stage even if the first died after writing one of the two bundles.
  const key='renew/'+previous;
  let staged=await publisher.readCheckpoint(key);
  if(!staged) {
    const candidate=await publisher.stageShell(active);
    requireShellOverlap(active,candidate,clock());
    await publisher.putCheckpointIfAbsent(key,candidate);
    staged=await publisher.readCheckpoint(key);
  }
  requireShellOverlap(active,staged,clock());
  const parts=await publisher.readVerifiedQueries(staged);
  const receipts={};
  for(const name of queryRoles(active.source)) {
    const part=parts[name];
    if(!Number.isSafeInteger(part.value.issued)||!Number.isSafeInteger(part.value.expires)||
       part.value.expires<=part.value.issued||part.value.expires-part.value.issued>300000||
       part.value.expires!==staged.catalogue.expires || part.value.generation!==active.source.generation ||
       part.value.issued>clock() || part.value.issued<due || !hex.test(part.pin))
      throw Error('Invalid staged lease');
    const path=key+'/'+name+'/'+part.pin;
    if(!await publisher.hasBundle(path))await publisher.stageBundleIfAbsent(path,part);
    receipts[name]=await publisher.verifyBundle(path,part);
    requireShellOverlap(active,staged,clock());
  }
  const queries=verifyQueryPair(parts,receipts,active.source);
  const next={...staged,queries};
  const target=shellIdentity(next);
  const incumbent=shellIdentity(await publisher.readVerifiedActive());
  if(incumbent!==previous && incumbent!==target)throw Error('Serving state changed');
  const deadline=requireShellOverlap(active,next,clock());
  return {previous,target,incumbent,commit:{previous,target,deadline,next,receipts,parts}};
}
