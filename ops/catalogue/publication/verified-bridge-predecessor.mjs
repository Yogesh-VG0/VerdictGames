import {inactiveVersion} from './inactive-upload.mjs';
import { liveWindow } from './bridge-window.mjs';
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { cloudflareRouteIdentity } from './cloudflare-routing.mjs';
import { attachHeldRoutes, withdrawalRoute } from './cloudflare-transition.mjs';
import { matchesCertificate, openHostedPublication, verifyWithdrawalSettlement } from './hosted-publication.mjs';
import { verifyStagedWorker } from './hosted-publication-adapters.mjs';
import { migrationDigest } from './reconcile-current-data.mjs';
import { verifySteamPublicationIncumbent } from './steam-score-publication.mjs';
import { withdrawalDocumentPlan } from './withdrawal-documents.mjs';

import {servingCutoverBinding} from './serving-catalogue-cutover.mjs';
import {forwardActivationPlan} from './forward-approval.mjs';

const check = ok => assert.ok(ok, 'Post-withdrawal serving predecessor is unverified or changed');
const uuid = s => typeof s === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(s);

// Only reconstruct the binding of an accepted handoff for a read-only pin
// check. The original claim time never supplies authority for a new action.
export function acceptedBridgeRoutes({mode,expiredPair,base,held,staged,routePin,bridge,opened,claim,clock=Date.now}){
  const {successor,servingRollback}=opened.candidate;
  const recovery=servingRollback?.previousBridge?servingRollback.release:opened.candidate.scopedWithdrawalRecovery;
  if(servingRollback)check(expiredPair && !bridge.forward && servingCutoverBinding(opened.candidate));
  const at=Date.parse(claim?.claim_utc), accepted=Date.parse(claim?.accepted_utc);
  const now=clock();
  check((mode==='verify-pin'||(mode==='sign-and-queue'&&expiredPair)) && bridge?.kind==='acknowledged-withdrawal-v1' && !bridge.forward &&
    bridge.routePin===routePin && bridge.candidateSha256===opened.id && opened.id===claim?.candidate_sha256 &&
    at<=accepted && accepted<=now && accepted<successor.expiresAt && accepted<recovery.expiresAt &&
    (expiredPair?.live ? !!servingRollback?.previousBridge && expiredPair.admission===successor.expiresAt &&
      (expiredPair.closedPages===true ? expiredPair.pages<=now && now<Math.min(successor.expiresAt,recovery.expiresAt) :
       now<expiredPair.pages) && expiredPair.pages<=Math.min(successor.expiresAt,recovery.expiresAt) : expiredPair ? now>=successor.expiresAt && now>=recovery.expiresAt &&
      expiredPair.admission===successor.expiresAt : now<successor.expiresAt && now<recovery.expiresAt) &&
    bridge.applicationBuild===held.applicationBuild && isDeepStrictEqual(bridge.incumbent,held.cloudflareRouting) &&
    isDeepStrictEqual(bridge.recovery,staged.recovery) && isDeepStrictEqual(bridge.acceptedShells,staged.acceptedShells) && isDeepStrictEqual(bridge.acceptedOrigins,staged.acceptedOrigins));
  const config=attachHeldRoutes(base,held,staged);
  const current=withdrawalRoute(config,opened,routePin,successor,at);
  const fallback=withdrawalRoute(config,opened,routePin,recovery,at);
  const receipt=JSON.parse(claim.receipt);
  check(current.phase==='successor' && fallback.phase==='recovery' &&
    ['accepted','reconciled'].includes(receipt.outcome) && receipt.workerVersion===successor.workerVersion &&
    receipt.generation===successor.generation && receipt.routingVersion===(current.acceptedRoutingVersion??current.pins.routingVersion));
  const live={...current.config};
  delete live.cloudflareWithdrawal;
  return {live,recovery:fallback.config};
}

// A post-bridge pin must come from the owner-digested private intake. Only
// route manifests may cross this boundary, never accounts or credentials.
// Verification alone cannot displace the acknowledged bridge in the queue.
export async function verifyServingBridgePin({cursor,mode, expiredPair, bridge, queue, key, config, serving,
  control, cloud, clock=Date.now}) {
  if(cursor)check(mode==='verify-pin'&&expiredPair?.live===true);
  const restore=mode==='sign-and-queue' && !!expiredPair;
  check((mode==='verify-pin'||restore) && bridge?.kind==='acknowledged-withdrawal-v1' &&
    queue?.candidate_sha256===bridge.candidateSha256 && !!queue.accepted && !config.cloudflareWithdrawal);
  const {candidate}=openHostedPublication(queue,key);
  const repeat=!!candidate.servingRollback?.previousBridge;
  if(repeat)check(expiredPair && !bridge.forward && servingCutoverBinding(candidate) &&
    (!(restore || expiredPair.live) || serving.servingRollback?.tableGeneration===(candidate.servingRollback.tableGeneration??candidate.successor.generation)));
  const nested=repeat?candidate.plan:withdrawalDocumentPlan(candidate);
  const {active,successor,plan,denied}=serving;
  if(expiredPair){
    const m=plan.manifest;
    const expected={...nested.manifest,expiresAt:m.expiresAt,
      servingStaticCheckpointSha256:m.servingStaticCheckpointSha256,
      frozenDocumentsSha256:m.frozenDocumentsSha256,artifacts:{...nested.manifest.artifacts,static:m.artifacts.static}};
    if(restore || expiredPair.live)check(serving.recoveryPredecessor===bridge.candidateSha256 &&
      isDeepStrictEqual(serving.servingRollback?.previousBridge,candidate.plan.manifest) &&
      isDeepStrictEqual(serving.canaries,candidate.canaries) &&
      isDeepStrictEqual(serving.source,{...candidate.source,projectionSha256:nested.manifest.sourceDigest}) &&
      (!restore || (uuid(successor.workerVersion) && uuid(serving.servingRollback.release.workerVersion))));
    check(!bridge.forward && (restore || expiredPair.live || !serving.servingRollback) && active.expiresAt===expiredPair.admission &&
      (expiredPair.live ? repeat && liveWindow(serving,expiredPair,clock()) : active.expiresAt<=clock()) && Number.isSafeInteger(m.expiresAt) && m.expiresAt>clock() &&
      isDeepStrictEqual(m,expected) && migrationDigest(m)===plan.generation &&
      plan.manifestSha256===plan.generation && plan.expectedActive===active.generation &&
      successor.generation===plan.generation && successor.expiresAt===m.expiresAt &&
      successor.assetSha256===m.artifacts.static && successor.sitemapSha256===active.sitemapSha256 &&
      successor.projectionSha256===m.sourceDigest && successor.sourceControlsSha256===active.sourceControlsSha256 &&
      successor.routingVersion===active.routingVersion && successor.epoch===m.epoch &&
      isDeepStrictEqual([...denied].sort(),[...candidate.denied].sort()) &&
      (repeat || candidate.scopedWithdrawalRecovery.generation===migrationDigest({...candidate.plan.manifest,
        withdrawalRecoveryOf:candidate.successor.generation})));
  }else check(isDeepStrictEqual(plan.manifest,nested.manifest) &&
    plan.manifestSha256===nested.generation && plan.generation===nested.generation &&
    plan.expectedActive===active.generation && successor.generation===nested.generation &&
    successor.assetSha256===active.assetSha256 && successor.sitemapSha256===active.sitemapSha256 &&
    successor.sourceControlsSha256===active.sourceControlsSha256 &&
    successor.projectionSha256===nested.manifest.sourceDigest && successor.expiresAt===nested.manifest.expiresAt &&
    successor.epoch===nested.manifest.epoch && successor.routingVersion===active.routingVersion &&
    isDeepStrictEqual([...denied].sort(),[...candidate.denied].sort()) &&
    candidate.scopedWithdrawalRecovery.generation===migrationDigest({...candidate.plan.manifest,
      withdrawalRecoveryOf:candidate.successor.generation}));
  const forward=bridge.forward;
  if(forward!==undefined)check(forward?.successor && isDeepStrictEqual(bridge.recovery,config.cloudflareRouting));
  const bridgeConfig={...config,cloudflareRouting:bridge.incumbent,
    cloudflareWithdrawal:{applicationBuild:bridge.applicationBuild,successor:forward?.successor??config.cloudflareRouting,
      recovery:bridge.recovery,...(bridge.acceptedShells?{acceptedShells:bridge.acceptedShells}:{}),
      ...(bridge.acceptedOrigins?{acceptedOrigins:bridge.acceptedOrigins}:{})}};
  return inspectPredecessor({control,cloud,key,config,bridgeConfig,active,clock,forward,
    routePin:bridge.routePin,candidateSha256:bridge.candidateSha256,deploymentId:bridge.deploymentId,live:expiredPair?.live===true},!!expiredPair,restore?successor.workerVersion:
      cursor?inactiveVersion(cursor,active,queue.candidate_sha256).workerVersion:undefined);
}

// Read-only pre-upload qualification. The queue and prior deployment ID must
// be independently pinned by protected intake. Never infer acceptance from
// the presence of a Worker, a private rehearsal or a past owner window.
export function verifyBridgePredecessor(input){
  return inspectPredecessor(input,false);
}

async function inspectPredecessor({control, cloud, key, config, bridgeConfig,
  routePin, candidateSha256, deploymentId, active, forward, live:overlap=false, clock=Date.now},historical,uploaded) {
  const recovered=forward!==undefined;
  if(recovered)check(forward?.approvalPin && isDeepStrictEqual(forward.successor,bridgeConfig.cloudflareWithdrawal.successor));
  const snapshot = async () => {
    const [row,history,latest] = await Promise.all([
      control.prepare(`SELECT q.body,q.signature,q.candidate_sha256,h.claim_utc,h.accepted_utc,h.receipt,
          (SELECT json_group_array(game_id) FROM (SELECT game_id FROM visibility_denied_games LIMIT 8)) AS denied
        FROM hosted_publication_candidate q JOIN hosted_publication_transition h
        ON h.predecessor=q.body->>'$.active.workerVersion' AND h.candidate_sha256=q.candidate_sha256
        AND h.target=q.body->>'$.successor.workerVersion'
        WHERE q.slot=1 AND q.candidate_sha256=? AND h.accepted_utc IS NOT NULL
        ${recovered ? '' : `AND NOT EXISTS(SELECT 1 FROM hosted_publication_transition WHERE predecessor=h.target)
        AND NOT EXISTS(SELECT 1 FROM hosted_publication_transition_event WHERE predecessor=h.target)`}
        AND (SELECT count(*) FROM hosted_publication_transition_event e WHERE
          e.predecessor=h.predecessor AND e.target=h.target AND e.candidate_sha256=h.candidate_sha256
          AND e.claim_utc=h.claim_utc AND e.event IN ('claimed','promotion-intent','activation-intent'))=3
        AND NOT EXISTS(SELECT 1 FROM hosted_publication_transition_event e WHERE
          e.predecessor=h.predecessor AND e.claim_utc=h.claim_utc AND e.event IN ('recovered','rollback-intent'))`,512)
        .bind(candidateSha256).first(),
      cloud.readDeploymentHistory(), cloud.readLatestVersion(),
    ]);
    check(row && uuid(deploymentId) && history[0]?.id===deploymentId);
    if(!recovered)return {row,history,latest};
    const hop=await control.prepare(`SELECT h.claim_utc,h.accepted_utc,h.receipt,
        (SELECT e.proof FROM hosted_publication_transition_event e WHERE e.predecessor=h.predecessor
          AND e.claim_utc=h.claim_utc AND e.event='promotion-intent') AS proof
      FROM hosted_publication_transition h JOIN hosted_publication_candidate q
        ON q.slot=1 AND q.candidate_sha256=h.candidate_sha256
      WHERE h.predecessor=? AND h.target=? AND h.candidate_sha256=? AND h.accepted_utc IS NOT NULL
        AND NOT EXISTS(SELECT 1 FROM hosted_publication_transition WHERE predecessor=h.target)
        AND NOT EXISTS(SELECT 1 FROM hosted_publication_transition_event WHERE predecessor=h.target)
        AND (SELECT count(*) FROM hosted_publication_transition_event e WHERE e.predecessor=h.predecessor
          AND e.target=h.target AND e.candidate_sha256=h.candidate_sha256 AND e.claim_utc=h.claim_utc
          AND e.event IN ('claimed','promotion-intent','activation-intent'))=3
        AND NOT EXISTS(SELECT 1 FROM hosted_publication_transition_event e WHERE e.predecessor=h.predecessor
          AND e.claim_utc=h.claim_utc AND e.event IN ('recovered','rollback-intent'))`,128)
      .bind(forward.review.current.workerVersion,active.workerVersion,candidateSha256).first();
    check(hop && history.length===3);
    return {row,history,latest,hop};
  };
  const before=await snapshot();
  const {row,history,latest,hop}=before;
  const [deployed,previous]=recovered ? history.slice(1) : history;
  const opened=openHostedPublication(row,key);
  const {candidate:c}=opened;
  const {active:old,successor,plan,denied}=c;
  const repeat=!!c.servingRollback?.previousBridge;
  const recovery=repeat?c.servingRollback.release:c.scopedWithdrawalRecovery;
  const m=plan?.manifest;
  const receipt=JSON.parse(row.receipt);
  const claim=Date.parse(row.claim_utc), accepted=Date.parse(row.accepted_utc);
  check(opened.id===candidateSha256 && c.kind==='generation' && !c.replacement &&
    denied.length===7 && isDeepStrictEqual([...denied].sort(),JSON.parse(row.denied).sort()));
  if(repeat){
    check(historical && !recovered && servingCutoverBinding(c) && !c.scopedWithdrawalRecovery &&
      m.tombstonesSha256===migrationDigest([...denied].sort()) &&
      m.sourceDigest===successor.projectionSha256 && c.source.projectionSha256===m.sourceDigest &&
      m.artifacts.static===successor.assetSha256 && m.artifacts.sitemap===successor.sitemapSha256 &&
      m.expiresAt===successor.expiresAt && m.epoch===successor.epoch &&
      successor.generation===plan.generation && plan.generation===plan.manifestSha256);
  }else check(c.withdrawal?.targets?.length===1 &&
    m?.incumbentWithdrawal?.baseGeneration===old.generation &&
    !m.fullCatalogueStage && !m.dirtySource && plan.expectedActive===old.generation &&
    plan.generation===successor.generation && plan.manifestSha256===successor.generation &&
    migrationDigest(m)===successor.generation && m.sourceDigest===old.projectionSha256 &&
    successor.projectionSha256===old.projectionSha256 && m.artifacts.static===successor.assetSha256 &&
    c.source.projectionSha256===successor.projectionSha256 &&
    m.artifacts.d1===migrationDigest(m.incumbentWithdrawal) && m.epoch===successor.epoch &&
    m.expiresAt===successor.expiresAt && m.tombstonesSha256===migrationDigest([...denied].sort()) &&
    m.incumbentWithdrawal.deniedSha256===m.tombstonesSha256 &&
    m.incumbentWithdrawal.targetsSha256===migrationDigest(c.withdrawal.targets) &&
    m.incumbentWithdrawal.visibleIdentitySha256===m.visibleIdentitySha256 &&
    m.incumbentWithdrawal.projectionDigest===m.sourceDigest);
  check(claim>=c.from && claim<c.until && accepted>=claim && accepted<=clock() && accepted<successor.expiresAt &&
    (overlap ? historical && repeat && !recovered && clock()<Math.min(successor.expiresAt,recovery.expiresAt) : historical ? !recovered && clock()>=successor.expiresAt && clock()>=recovery.expiresAt : clock()<successor.expiresAt) &&
    ['accepted','reconciled'].includes(receipt.outcome) && receipt.generation===successor.generation &&
    receipt.workerVersion===successor.workerVersion && (uploaded ? historical && latest===uploaded && recovery.workerVersion!==uploaded : (repeat ? successor : recovery)?.workerVersion===latest) &&
    deployed.version===successor.workerVersion && deployed.createdAt>=claim && deployed.createdAt<=accepted &&
    deployed.operation==='Promote the certified catalogue generation' &&
    previous?.version===old.workerVersion && previous.createdAt<claim && previous.id!==deployed.id);
  // Reconstruct the historical binding only. This neither extends nor
  // authorizes execution in the expired window.
  const route=withdrawalRoute(bridgeConfig,opened,routePin,successor,claim);
  check(route?.phase==='successor' && receipt.routingVersion===(route.acceptedRoutingVersion??route.pins.routingVersion));
  let live=successor,routing=route.pins.routingVersion;
  if(recovered){
    const {review,approval,approvalPin}=forward;
    const started=Date.parse(hop.claim_utc),ended=Date.parse(hop.accepted_utc);
    const recoveryRoute=withdrawalRoute(bridgeConfig,opened,routePin,recovery,started);
    const proof=JSON.parse(hop.proof),ack=JSON.parse(hop.receipt);
    const event=history[0], nested=withdrawalDocumentPlan(c);
    check(isDeepStrictEqual(approval,forwardActivationPlan(review,approval)) &&
      approvalPin===migrationDigest(approval) && approval.catalogueDeployment===deployed.id &&
      review.checkedAt>=accepted && review.checkedAt<=started && review.until===c.until &&
      review.candidateId===opened.id && review.routePin===routePin &&
      review.claim===migrationDigest({claim_utc:row.claim_utc,accepted_utc:row.accepted_utc,receipt:row.receipt}) &&
      review.documentGeneration===nested.generation && review.denials===m.tombstonesSha256 &&
      isDeepStrictEqual(review.current,{...route.pins,workerVersion:successor.workerVersion}) &&
      isDeepStrictEqual(review.recovery,{...recoveryRoute.pins,workerVersion:recovery.workerVersion}) &&
      recovery.generation===migrationDigest({...m,withdrawalRecoveryOf:successor.generation}) &&
      approval.from>=c.from && approval.until<=c.until && started>=approval.from &&
      started<=event.createdAt && event.createdAt<=ended && ended<approval.until && ended<=clock() &&
      event.version===latest && event.operation==='Promote the certified catalogue generation' &&
      new Set(history.map(item=>item.id)).size===3 && history.every(item=>uuid(item.id)) &&
      isDeepStrictEqual(proof,{forwardApproval:approvalPin}) && ack.forwardApproval===approvalPin &&
      ['accepted','reconciled'].includes(ack.outcome) && ack.generation===recovery.generation &&
      ack.workerVersion===recovery.workerVersion && ack.routingVersion===recoveryRoute.pins.routingVersion);
    live=recovery;
    routing=ack.routingVersion;
  }
  check(routing===cloudflareRouteIdentity(config) &&
    uuid(config.visibilityDatabaseId) && config.visibilityDatabaseId===bridgeConfig.visibilityDatabaseId &&
    uuid(config.catalogueDatabaseId) && config.catalogueDatabaseId!==config.visibilityDatabaseId &&
    config.catalogueDatabaseId===bridgeConfig.catalogueDatabaseId &&
    config.workerName==='verdictgames-offline-scoped-preview' && bridgeConfig.workerName===config.workerName &&
    config.sourceProjectRef===c.source.projectRef && config.sourceProjectRef===bridgeConfig.sourceProjectRef &&
    isDeepStrictEqual(active,{...live,routingVersion:routing}));
  await Promise.all([verifyWithdrawalSettlement(control,c),verifySteamPublicationIncumbent(cloud,control,active),
    verifyStagedWorker(cloud,active,config,clock),verifyStagedWorker(cloud,recovered?successor:recovery,config,clock)]);
  const [after,ledger]=await Promise.all([snapshot(),cloud.readLedger()]);
  check(isDeepStrictEqual(before,after) && matchesCertificate(ledger,live) && (historical && !overlap ? clock()>=successor.expiresAt : clock()<successor.expiresAt));
  return {candidateSha256:opened.id, deploymentId, latestUpload:latest, generation:active.generation};
}
