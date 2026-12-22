import { bridgeWindow } from './bridge-window.mjs';
import { servingCutoverBinding } from './serving-catalogue-cutover.mjs';
import { isMissedWithdrawal } from "./missed-withdrawal.mjs";
import assert from "node:assert/strict";
import {certificateGrant} from './certificate-recovery.mjs';
import { verifiedFrozenControls, cloudflareRouteIdentity, requireIsolatedGatewayVersions } from "./cloudflare-routing.mjs";
import { migrationDigest } from "./reconcile-current-data.mjs";

const phases = ["active", "successor", "recovery"];
const sha = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const requireMatch = ok => assert.ok(ok, "Cloudflare withdrawal transition differs from its reviewed bindings");

// Run only after scopedWithdrawalEnvelope has validated the exact handoff.
// The plan digest defines the successor generation. Embedding that generation's
// route (which includes signedOrigin) in the plan would make it self-referential.
// This detached receipt is for owner review, never a claim or a deployment.
export function buildCloudflareTransition({candidate, id}, configs) {
  const {active,successor,plan,from,until}=candidate;
  const restored=!!candidate.servingRollback?.previousBridge;
  const recovery=restored?candidate.servingRollback.release:candidate.scopedWithdrawalRecovery;
  const manifest = plan?.manifest;
  const releases = {active, successor, recovery};
  if(restored){
    const controls=candidate.source?.controlsSha256;
    requireMatch(sha(id) && migrationDigest(candidate)===id && !candidate.scopedWithdrawalRecovery &&
      !!servingCutoverBinding(candidate) && sha(controls) && candidate.source.kind==='frozen-projection' &&
      candidate.source.complete===true && candidate.source.projectionSha256===manifest.sourceDigest &&
      configs.active.cloudflareRouting.freezeControls===controls &&
      configs.successor.cloudflareRouting.freezeControls===controls &&
      configs.recovery.cloudflareRouting.freezeControls===controls &&
      successor.sourceControlsSha256===controls && bridgeWindow(candidate) && from<until &&
      until<successor.expiresAt && successor.expiresAt===recovery.expiresAt &&
      sha(candidate.recoveryPredecessor) && candidate.denied.length===7);
  }else{
  requireMatch(sha(id) && migrationDigest(candidate) === id && candidate.kind === "generation" &&
    sha(candidate.retireExpiredServing) && !candidate.replacement && candidate.withdrawal?.targets?.length === 1 &&
    manifest?.incumbentWithdrawal?.baseGeneration === active.generation &&
    manifest.withdrawalRoutingHandoff?.to === active.routingVersion &&
    plan.expectedActive === active.generation && plan.generation === successor.generation &&
    plan.manifestSha256 === successor.generation && migrationDigest(manifest) === successor.generation &&
    manifest.artifacts?.static === successor.assetSha256 && successor.epoch === active.epoch + 2 &&
    Number.isSafeInteger(from) && Number.isSafeInteger(until) && from < until &&
    (until < active.expiresAt || isMissedWithdrawal(candidate)) &&
    until < successor.expiresAt && recovery && ["assetSha256", "sitemapSha256", "projectionSha256",
      "sourceControlsSha256", "epoch", "expiresAt"].every(k => recovery[k] === successor[k]));
  const frozen = configs.successor.cloudflareRouting.freezeControls;
  requireMatch(!Object.hasOwn(configs.active.cloudflareRouting,'freezeControls') &&
    frozen === configs.recovery.cloudflareRouting.freezeControls);
  if(frozen!==undefined){
    // Existing verifyPublicationSource separately re-reads the exact database
    // controls at activation. Dirty or incomplete sources are never eligible.
    requireMatch(sha(frozen) && candidate.source?.kind==='frozen-projection' &&
      candidate.source.complete===true && candidate.source.controlsSha256===frozen &&
      successor.sourceControlsSha256===frozen && candidate.source.projectionSha256===successor.projectionSha256 &&
      manifest.sourceDigest===successor.projectionSha256 && !!manifest.bridgeDocuments);
  }
  }
  const routes = {};
  requireMatch(sha(configs.active.applicationBuild));
  requireIsolatedGatewayVersions(phases.map(phase => configs[phase]));
  const {accountId, cloudflareRouting: incumbent} = configs.active;
  for (const phase of phases) {
    const release = releases[phase];
    const config = configs[phase];
    const route = config?.cloudflareRouting;
    // Preserve the signed incumbent CAS pin. Effective route IDs are used only
    // for phase-specific reads and never written back into the candidate.
    requireMatch(config?.accountId === accountId && route?.zoneId === incumbent.zoneId &&
      sha(route?.runtimePin) && sha(release.generation) && route.signedOrigin === release.generation &&
      release.routingVersion === active.routingVersion &&
      typeof release.workerVersion === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(release.workerVersion));
    routes[phase] = { releaseSha256: migrationDigest(release), workerVersion: release.workerVersion,
      generation: release.generation, routingVersion: cloudflareRouteIdentity(config) };
  }
  requireMatch(routes.active.routingVersion === active.routingVersion &&
    ["generation", "workerVersion", "routingVersion"].every(field =>
      new Set(phases.map(phase => routes[phase][field])).size === phases.length));
  return {kind:restored?"cloudflare-serving-recovery-v1":"cloudflare-withdrawal-transition-v1", candidateSha256:id, applicationBuild:configs.active.applicationBuild, from, until, routes};
}

// ownerSha256 must be an independent protected pin. The caller still verifies
// the signed queue, journal phase, live Worker and public routing separately.
export function verifyCloudflareTransition(opened, configs, ownerSha256, phase, now) {
  const proof = buildCloudflareTransition(opened, configs);
  requireMatch(phases.includes(phase) && sha(ownerSha256) && migrationDigest(proof) === ownerSha256 &&
    Number.isSafeInteger(now) && proof.from <= now && (now < proof.until ||
      (phase!=='active' && certificateGrant(opened.candidate,now)?.route===ownerSha256)));
  const {generation, routingVersion} = proof.routes[phase];
  // Page-gap verification also needs the still-live certificate deadline.
  // The reviewed release digest above binds this value to the predecessor.
  if (phase === 'active' && opened.candidate.closedPages === true) {
    const {expiresAt} = opened.candidate.active;
    requireMatch(Number.isSafeInteger(expiresAt) && expiresAt > now);
    return {generation, routingVersion, expiresAt};
  }
  return {generation, routingVersion};
}

// The protected configuration carries only the two detached routing manifests.
// Never accept account, origin, tokens or source overrides from those manifests.
export function withdrawalRoute(config, opened, ownerSha256, release, now) {
  const {candidate}=opened;
  const {active,successor}=candidate;
  const recovery=candidate.servingRollback?.previousBridge?candidate.servingRollback.release:candidate.scopedWithdrawalRecovery;
  const manifest=candidate.plan?.manifest;
  if (!manifest?.withdrawalRoutingHandoff && !candidate.servingRollback?.previousBridge) return null;
  const detached=config.cloudflareWithdrawal;
  requireMatch(!!detached && !!release);
  const configs={
    active:{...config,applicationBuild:detached.applicationBuild},
    successor:{...config,cloudflareRouting:detached.successor},
    recovery:{...config,cloudflareRouting:detached.recovery}
  };
  const phase=phases.find(name=>migrationDigest({active,successor,recovery}[name])===migrationDigest(release));
  let acceptedRoutingVersion;
  if (Object.hasOwn(detached,'acceptedShells') || Object.hasOwn(detached,'acceptedOrigins')) {
    // Derive the immutable journal identity by changing only SHELL version
    // and etag. Both entire manifests must match the new protected pin.
    const original={...configs};
    for(const [field,role] of [['acceptedShells','SHELL'],['acceptedOrigins','ORIGIN']]){
      const prior=detached[field];
      if(!prior)continue;
      requireMatch(Object.keys(prior).sort().join(',')==='recovery,successor');
      for(const lane of ['successor','recovery']){
        const route=original[lane].cloudflareRouting;
        const worker=route.workers[role],old=prior[lane];
        requireMatch(sha(route.freezeControls) && old && Object.keys(old).sort().join(',')==='etag,version' &&
          old.version!==worker.version && (role==='ORIGIN'?old.etag===worker.etag:old.etag!==worker.etag));
        original[lane]={...original[lane],cloudflareRouting:{...route,workers:{...route.workers,[role]:{...worker,...old}}}};
      }
    }
    const accepted=buildCloudflareTransition(opened,original);
    const renewed=buildCloudflareTransition(opened,configs);
    requireMatch(ownerSha256===(detached.acceptedOrigins?originRenewalPin(accepted,renewed):shellRenewalPin(accepted,renewed)));
    acceptedRoutingVersion=accepted.routes.successor.routingVersion;
    ownerSha256=migrationDigest(renewed);
  }
  const pins=verifyCloudflareTransition(opened,configs,ownerSha256,phase,now);
  const selected=configs[phase];
  if(Object.hasOwn(selected.cloudflareRouting,'freezeControls')){
    selected[verifiedFrozenControls]=selected.cloudflareRouting.freezeControls;
  }
  return {config:selected,pins,phase,...(acceptedRoutingVersion?{acceptedRoutingVersion}:{})};
}

export function originRenewalPin(accepted,renewed){
  return migrationDigest({kind:'frozen-origin-credential-renewal-v1',accepted,renewed});
}

export function shellRenewalPin(accepted,renewed){
  return migrationDigest({kind:'frozen-shell-renewal-v1',accepted,renewed});
}

// Only called for an exact held dispatch. Do not replace the stored legacy
// configuration or allow the transition to supply a credential or data source.
export function attachHeldRoutes(base,held,staged) {
  const keys=(obj,names)=>obj && Object.keys(obj).sort().join(',')===names;
  requireMatch(keys(held,'accountId,applicationBuild,cloudflareRouting,sourceProjectRef') &&
    (['recovery,successor','acceptedShells,recovery,successor','acceptedOrigins,recovery,successor','acceptedOrigins,acceptedShells,recovery,successor'].includes(Object.keys(staged??{}).sort().join(','))) && sha(held.applicationBuild) &&
    base.accountId===held.accountId && /^[a-z]{20}$/.test(held.sourceProjectRef) &&
    base.sourceProjectRef===held.sourceProjectRef && base.workerName==='verdictgames-offline-scoped-preview' &&
    !Object.hasOwn(base,'cloudflareRouting') && !Object.hasOwn(base,'cloudflareWithdrawal'));
  const routes=[held.cloudflareRouting,staged.successor,staged.recovery];
  const isolated=Object.hasOwn(staged.successor?.workers??{},'PRIVATE_APPLICATION');
  const restored=isolated && sha(routes[0].freezeControls);
  if(restored)requireMatch(routes.every(route=>route.freezeControls===routes[0].freezeControls));
  requireMatch(staged.successor.clientAssets===staged.recovery.clientAssets);
  for(const [index,route] of routes.entries()) {
    const frozen=(restored||index>0)&&isolated&&sha(route.freezeControls);
    const direct=Object.hasOwn(route,'clientAssets');
    if(direct)requireMatch(restored&&frozen&&sha(route.clientAssets));
    const fields=(direct?'clientAssets,':'')+(frozen?'freezeControls,':'')+'pin,runtimePin,signedOrigin,workers,zoneId';
    requireMatch(keys(route,fields) &&
      keys(route.workers,(restored||index>0)&&isolated?'EXPLORE,GATEWAY,ORIGIN,OWNER,PRIVATE_APPLICATION,SEARCH,SHELL':'EXPLORE,GATEWAY,ORIGIN,OWNER,SEARCH,SHELL') &&
      Object.values(route.workers).every(worker=>keys(worker,'etag,name,version')));
  }
  requireMatch(new Set(routes.map(r=>r.signedOrigin)).size===3);
  requireIsolatedGatewayVersions(routes.map(cloudflareRouting=>({accountId:base.accountId,cloudflareRouting})));
  return {...base,cloudflareRouting:held.cloudflareRouting,
    cloudflareWithdrawal:{applicationBuild:held.applicationBuild,...staged}};
}
