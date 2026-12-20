import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {migrationDigest as digest} from './reconcile-current-data.mjs';
import {liveBundlePins} from './build-live-handoff.mjs';
import {prepareFrozenPair} from './prepare-frozen-pair.mjs';
import {offlineRanking} from './offline-ranking.mjs';

const sha=/^[0-9a-f]{64}$/;
const check=value=>assert.ok(value,'Paired renewal evidence mismatch');
const hour=3600000;

// This selects work, never grants authority to stage, sign or promote.
// Both current service clocks must cover the full signing window plus margin.
export function continuationWindow({prior,receipt,staged,shells,meter,now}){
  const {fence,journal,extra}=meter;
  const accepted=JSON.parse(journal.receipt);
  const observed=Date.parse(meter.utc);
  const active=prior.successor;
  check(Number.isSafeInteger(now)&&Date.parse(journal.accepted_utc)<=observed&&
    observed<=now&&now-observed<300000&&journal.candidate_sha256===digest(prior)&&
    fence.queue===journal.candidate_sha256&&fence.generation===active.generation&&
    fence.epoch===active.epoch&&fence.denied===prior.denied.length&&
    fence.claimed===1&&fence.certified===1&&fence.pending===0&&fence.unresolved===0&&extra.pending===0);
  check(['accepted','reconciled','already-accepted'].includes(accepted.outcome)&&
    accepted.generation===active.generation&&accepted.workerVersion===active.workerVersion&&
    accepted.routingVersion===receipt.routingVersion&&receipt.acceptedGeneration===active.generation&&
    receipt.staticCheckpoint==='static-provider-checkpoint-accepted');
  const ends=['successor','recovery'].map(lane=>{
    const vars=shells[lane];
    const expected=lane==='successor'?active:prior.servingRollback.release;
    check(sha.test(vars.APP_BUILD)&&vars.APP_BUILD===shells.successor.APP_BUILD&&
      sha.test(vars.RELEASE_PIN)&&vars.RELEASE_PIN===staged[lane].pin&&
      vars.PUBLIC_CATALOGUE_GENERATION===expected.generation&&staged[lane].signedOrigin===expected.generation&&
      /^\d{13}$/.test(vars.SHELL_FIRST_ISSUED)&&Number(vars.SHELL_FIRST_ISSUED)<=now&&
      /^\d{13}$/.test(vars.SHELL_LAST_EXPIRES)&&Number(vars.SHELL_LAST_EXPIRES)<=expected.expiresAt);
    return Number(vars.SHELL_LAST_EXPIRES);
  });
  const pages=ends[0];
  check(pages===ends[1]&&pages>now+hour+300000);
  const expiresAt=Math.floor((now+24*hour)/60000)*60000;
  check(expiresAt>active.expiresAt+hour);
  return {predecessorPages:pages,expiresAt,due:pages-now<=5*hour};
}

export async function prepareContinuation(input){
  const {predecessorPages,expiresAt,due}=continuationWindow(input);
  if(!due&&!input.rehearsal)return {outcome:'not-due',predecessorPages};
  check(sha.test(input.rankingSha256));
  const rank=(await offlineRanking(input.rankingRoot,input.esbuild,true,input.rankingSha256)).precomputeRelatedRankings;
  const draft=await prepareFrozenPair({...input,rank,expiresAt,predecessorPages});
  const handoff=liveBundlePins(draft,input.previous.release,predecessorPages);
  return {outcome:input.rehearsal?'rehearsal':'prepared-only',draft,handoff};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const [root,ack,source,assembly,rankingRoot,rankingSha256,esbuild,output,mode,...extra]=process.argv.slice(2);
  check(output&&['rehearse','prepare'].includes(mode)&&!extra.length);
  const read=file=>JSON.parse(readFileSync(file,'utf8'));
  const prior=JSON.parse(read(join(root,'intake.json')).body);
  const shells=Object.fromEntries(['successor','recovery'].map(lane=>
    [lane,read(join(root,'renew',lane,'SHELL','wrangler.json')).vars]));
  const result=await prepareContinuation({prior,shells,receipt:read(ack),meter:read(join(root,'meter.json')),
    staged:read(join(root,'routing.json')).staged,previous:read(join(root,'projection.json')),
    hashes:read(join(assembly,'hashes.json')),directory:join(assembly,'assets'),source:read(source),
    rankingRoot,rankingSha256,esbuild,now:Date.now(),rehearsal:mode==='rehearse'});
  if(result.draft)writeFileSync(output,JSON.stringify(result),{flag:'wx',mode:0o600});
  console.log(JSON.stringify({outcome:result.outcome,generation:result.draft?.release.generation}));
}
