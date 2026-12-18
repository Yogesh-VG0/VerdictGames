import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { cloudflareRouteIdentity } from './cloudflare-routing.mjs';
import { withdrawalRoute } from './cloudflare-transition.mjs';
import { matchesCertificate, openHostedPublication, verifyWithdrawalSettlement } from './hosted-publication.mjs';
import { verifyStagedWorker } from './hosted-publication-adapters.mjs';
import { migrationDigest } from './reconcile-current-data.mjs';
import { verifySteamPublicationIncumbent } from './steam-score-publication.mjs';
import { withdrawalDocumentPlan } from './withdrawal-documents.mjs';

const check = ok => assert.ok(ok, 'Post-withdrawal serving predecessor is unverified or changed');
const uuid = s => typeof s === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(s);

// A post-bridge pin must come from the owner-digested private intake. Only
// route manifests may cross this boundary, never accounts or credentials.
// Verification alone cannot displace the acknowledged bridge in the queue.
export async function verifyServingBridgePin({mode, bridge, queue, key, config, serving,
  control, cloud, clock=Date.now}) {
  check(mode==='verify-pin' && bridge?.kind==='acknowledged-withdrawal-v1' &&
    queue?.candidate_sha256===bridge.candidateSha256 && !!queue.accepted && !config.cloudflareWithdrawal);
  const {candidate}=openHostedPublication(queue,key);
  const nested=withdrawalDocumentPlan(candidate);
  const {active,successor,plan,denied}=serving;
  check(isDeepStrictEqual(plan.manifest,nested.manifest) &&
    plan.manifestSha256===nested.generation && plan.generation===nested.generation &&
    plan.expectedActive===active.generation && successor.generation===nested.generation &&
    successor.assetSha256===active.assetSha256 && successor.sitemapSha256===active.sitemapSha256 &&
    successor.sourceControlsSha256===active.sourceControlsSha256 &&
    successor.projectionSha256===nested.manifest.sourceDigest && successor.expiresAt===nested.manifest.expiresAt &&
    successor.epoch===nested.manifest.epoch && successor.routingVersion===active.routingVersion &&
    isDeepStrictEqual([...denied].sort(),[...candidate.denied].sort()) &&
    candidate.scopedWithdrawalRecovery.generation===migrationDigest({...candidate.plan.manifest,
      withdrawalRecoveryOf:candidate.successor.generation}));
  const bridgeConfig={...config,cloudflareRouting:bridge.incumbent,
    cloudflareWithdrawal:{applicationBuild:bridge.applicationBuild,successor:config.cloudflareRouting,
      recovery:bridge.recovery}};
  return verifyBridgePredecessor({control,cloud,key,config,bridgeConfig,active,clock,
    routePin:bridge.routePin,candidateSha256:bridge.candidateSha256,deploymentId:bridge.deploymentId});
}

// Read-only pre-upload qualification. The queue and prior deployment ID must
// be independently pinned by protected intake. Never infer acceptance from
// the presence of a Worker, a private rehearsal or a past owner window.
export async function verifyBridgePredecessor({control, cloud, key, config, bridgeConfig,
  routePin, candidateSha256, deploymentId, active, clock=Date.now}) {
  const snapshot = async () => {
    const [row,history,latest] = await Promise.all([
      control.prepare(`SELECT q.body,q.signature,q.candidate_sha256,h.claim_utc,h.accepted_utc,h.receipt,
          (SELECT json_group_array(game_id) FROM (SELECT game_id FROM visibility_denied_games LIMIT 8)) AS denied
        FROM hosted_publication_candidate q JOIN hosted_publication_transition h
        ON h.predecessor=q.body->>'$.active.workerVersion' AND h.candidate_sha256=q.candidate_sha256
        AND h.target=q.body->>'$.successor.workerVersion'
        WHERE q.slot=1 AND q.candidate_sha256=? AND h.accepted_utc IS NOT NULL
        AND NOT EXISTS(SELECT 1 FROM hosted_publication_transition WHERE predecessor=h.target)
        AND NOT EXISTS(SELECT 1 FROM hosted_publication_transition_event WHERE predecessor=h.target)
        AND (SELECT count(*) FROM hosted_publication_transition_event e WHERE
          e.predecessor=h.predecessor AND e.target=h.target AND e.candidate_sha256=h.candidate_sha256
          AND e.claim_utc=h.claim_utc AND e.event IN ('claimed','promotion-intent','activation-intent'))=3
        AND NOT EXISTS(SELECT 1 FROM hosted_publication_transition_event e WHERE
          e.predecessor=h.predecessor AND e.claim_utc=h.claim_utc AND e.event IN ('recovered','rollback-intent'))`,512)
        .bind(candidateSha256).first(),
      cloud.readDeploymentHistory(), cloud.readLatestVersion(),
    ]);
    check(row && uuid(deploymentId) && history[0]?.id===deploymentId);
    return {row,history,latest};
  };
  const before=await snapshot();
  const {row,history:[deployed,previous],latest}=before;
  const opened=openHostedPublication(row,key);
  const {candidate:c}=opened;
  const {active:old,successor,scopedWithdrawalRecovery:recovery,plan,denied}=c;
  const m=plan?.manifest;
  const receipt=JSON.parse(row.receipt);
  const claim=Date.parse(row.claim_utc), accepted=Date.parse(row.accepted_utc);
  check(c.kind==='generation' && !c.replacement && c.withdrawal?.targets?.length===1 &&
    denied.length===7 && isDeepStrictEqual([...denied].sort(),JSON.parse(row.denied).sort()) &&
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
    m.incumbentWithdrawal.projectionDigest===m.sourceDigest &&
    claim>=c.from && claim<c.until && accepted>=claim && accepted<=clock() && clock()<successor.expiresAt &&
    ['accepted','reconciled'].includes(receipt.outcome) && receipt.generation===successor.generation &&
    receipt.workerVersion===successor.workerVersion && recovery?.workerVersion===latest &&
    deployed.version===successor.workerVersion && deployed.createdAt>=claim && deployed.createdAt<=accepted &&
    deployed.operation==='Promote the certified catalogue generation' &&
    previous?.version===old.workerVersion && previous.createdAt<claim && previous.id!==deploymentId);
  // Reconstruct the historical binding only. This neither extends nor
  // authorizes execution in the expired window.
  const route=withdrawalRoute(bridgeConfig,opened,routePin,successor,claim);
  check(route?.phase==='successor' && receipt.routingVersion===route.pins.routingVersion &&
    receipt.routingVersion===cloudflareRouteIdentity(config) &&
    uuid(config.visibilityDatabaseId) && config.visibilityDatabaseId===bridgeConfig.visibilityDatabaseId &&
    uuid(config.catalogueDatabaseId) && config.catalogueDatabaseId!==config.visibilityDatabaseId &&
    config.catalogueDatabaseId===bridgeConfig.catalogueDatabaseId &&
    config.workerName==='verdictgames-offline-scoped-preview' && bridgeConfig.workerName===config.workerName &&
    config.sourceProjectRef===c.source.projectRef && config.sourceProjectRef===bridgeConfig.sourceProjectRef &&
    isDeepStrictEqual(active,{...successor,routingVersion:receipt.routingVersion}));
  await Promise.all([verifyWithdrawalSettlement(control,c),verifySteamPublicationIncumbent(cloud,control,active),
    verifyStagedWorker(cloud,active,config,clock),verifyStagedWorker(cloud,recovery,config,clock)]);
  const [after,ledger]=await Promise.all([snapshot(),cloud.readLedger()]);
  check(isDeepStrictEqual(before,after) && matchesCertificate(ledger,successor) && clock()<successor.expiresAt);
  return {candidateSha256:opened.id, deploymentId, latestUpload:latest, generation:active.generation};
}
