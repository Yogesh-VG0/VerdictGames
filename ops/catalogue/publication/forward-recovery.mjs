import assert from 'node:assert/strict';
import { createWithdrawalLedger } from '../database/withdrawal-ledger.mjs';
import { openHostedPublication, matchesCertificate, verifyPublicationSourceSettlement } from './hosted-publication.mjs';
import { migrationDigest as digest } from './reconcile-current-data.mjs';
import { withdrawalDocumentPlan, checkWithdrawalAssets } from './withdrawal-documents.mjs';
import { withdrawalRoute } from './cloudflare-transition.mjs';
import { inspectStagedGateway } from './cloudflare-routing.mjs';
import { verifyScopedWithdrawalReceipt } from './scoped-withdrawal-publication.mjs';
import { verifyPublicationSource, verifyStagedWorker } from './hosted-publication-adapters.mjs';

const check = value => assert.ok(value, 'Forward recovery evidence is incomplete or has changed');

// Read only. Never reinterpret a pending claim as acceptance, and never
// restore the pre-withdrawal certificate. The receipt is not a candidate,
// grant, replacement queue entry or authorization to move traffic.
export async function inspectForwardFence({control,cloud,config,key,candidateId,routePin,clock=Date.now}) {
  const start=clock();
  const queue=()=>control.prepare('SELECT body,signature,candidate_sha256 FROM hosted_publication_candidate WHERE slot=1').bind().first();
  const row=await queue();
  check(row?.candidate_sha256===candidateId);
  const opened=openHostedPublication(row,key);
  const {candidate:c,id}=opened;
  const {active,successor,scopedWithdrawalRecovery:recovery}=c;
  const documentGeneration=withdrawalDocumentPlan(c).generation;
  const recoveryManifest={...c.plan.manifest,withdrawalRecoveryOf:successor.generation};
  check(recovery?.generation===digest(recoveryManifest) && c.source.projectRef===config.sourceProjectRef &&
    config.workerName==='verdictgames-offline-scoped-preview' && /^[a-z]{20}$/.test(c.source.projectRef ?? ''));
  const current=withdrawalRoute(config,opened,routePin,successor,start);
  const staged=withdrawalRoute(config,opened,routePin,recovery,start);
  check(current?.phase==='successor' && staged?.phase==='recovery');
  // This inspection is valid only for the exact acknowledged queue entry.
  async function fence(){
    const claim=await control.prepare(`SELECT claim_utc,accepted_utc,receipt FROM hosted_publication_transition
      WHERE predecessor=? AND target=? AND candidate_sha256=? AND accepted_utc IS NOT NULL
        AND NOT EXISTS(SELECT 1 FROM hosted_publication_transition WHERE predecessor=?)`)
      .bind(active.workerVersion,successor.workerVersion,id,successor.workerVersion).first();
    const claimed=Date.parse(claim?.claim_utc), accepted=Date.parse(claim?.accepted_utc);
    check(claimed>=c.from && claimed<=accepted && accepted<=start);
    const receipt=JSON.parse(claim.receipt);
    check(['accepted','reconciled','withdrawal-activation-recovered'].includes(receipt.outcome) &&
      receipt.workerVersion===successor.workerVersion && receipt.generation===successor.generation &&
      receipt.routingVersion===(current.acceptedRoutingVersion??current.pins.routingVersion));
    await verifyPublicationSourceSettlement(control,c);
    const visible=await createWithdrawalLedger(control).publicationState();
    check(visible.pending===0 && visible.epoch===successor.epoch &&
      digest(visible.denied)===digest([...c.denied].sort()) &&
      matchesCertificate(await cloud.readLedger(),successor) &&
      await cloud.readDeployment()===successor.workerVersion &&
      await cloud.readLatestVersion()===recovery.workerVersion);
    return digest(claim);
  }
  const claim=await fence();
  return {start,claim,queueHash:digest(row),opened,current:current.pins,staged:staged.pins,documentGeneration};
}

export async function prepareForwardRecovery({control,catalogue,cloud,sql,config,key,
  candidateId,routePin,readToken,clock=Date.now,send=fetch}) {
  const inputs={control,cloud,config,key,candidateId,routePin,clock};
  const {start,claim,queueHash,opened,current,staged,documentGeneration}=await inspectForwardFence(inputs);
  const {candidate:c,id}=opened;
  const {successor,scopedWithdrawalRecovery:recovery}=c;
  await verifyPublicationSource(c,sql,control,clock);
  await verifyScopedWithdrawalReceipt(catalogue,control,c);
  await checkWithdrawalAssets(control,c,key);
  for(const release of [successor,recovery])await verifyStagedWorker(cloud,release,config,clock);
  await inspectStagedGateway(withdrawalRoute(config,opened,routePin,recovery,clock()).config,
    withdrawalRoute(config,opened,routePin,successor,clock()).config,readToken,send);
  const final=await inspectForwardFence(inputs);
  check(claim===final.claim && final.queueHash===queueHash);
  const checkedAt=clock();
  check(Number.isSafeInteger(checkedAt) && checkedAt>=start && checkedAt<c.until);
  return {kind:'withdrawal-forward-recovery-review-v1',candidateId:id,routePin,claim,checkedAt,
    until:c.until,documentGeneration,denials:c.plan.manifest.tombstonesSha256,
    current:{...current,workerVersion:successor.workerVersion},
    recovery:{...staged,workerVersion:recovery.workerVersion}};
}
