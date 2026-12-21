import {pathToFileURL as entryURL} from 'node:url';
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { openAdministrativeReadBudget } from "./administrative-read-budget.mjs";
import { createPublicationD1, openPublicationSource, readPublicationQuota, readRoutingCredential,
  verifyPublicationRouting, verifyPublicationSource, verifyStagedWorker } from "./hosted-publication-adapters.mjs";
import { openHostedPublication, publicationSignature } from "./hosted-publication.mjs";
import { readUploadedModule, verifyStaticCheckpointIntake } from "./hosted-static-provider.mjs";
import { enqueueHostedPublication } from "./prepare-hosted-publication.mjs";
import { createPublicationWriteBudget } from "./publication-write-budget.mjs";
import { assertReplacement } from "./sealed-handoff.mjs";
import { readServingCatalogueCompletion } from "./prepare-serving-catalogue.mjs";
import { migrationDigest } from "./reconcile-current-data.mjs";
import { createScopedRenewalCloudflare } from "./renew-scoped-publication.mjs";
import { readServingCutoverState, servingProjectionBinding, servingCutoverBinding, verifyServingSourceReconciliation } from "./serving-catalogue-cutover.mjs";
import { verifyFullCatalogueStageReceipt } from "./stage-full-catalogue.mjs";
import { expiredSteamUploadPredecessor, verifySteamPublicationIncumbent } from "./steam-score-publication.mjs";
import { liveWindow } from "./bridge-window.mjs";
import { inspectLiveGatewayPair, inspectExpiredGatewayPair, inspectStagedGateway } from './cloudflare-routing.mjs';
import { acceptedBridgeRoutes, verifyServingBridgePin } from "./verified-bridge-predecessor.mjs";

const sha256 = value => createHash("sha256").update(value).digest("hex");
const sha = /^[a-f0-9]{64}$/;
let phase = "exact intake identity";

export async function main(env,cursor) {
  const mode = env.SERVING_INTAKE_MODE;
  const raw = env.SERVING_INTAKE ?? "";
  const pairRaw = env.SERVING_EXPIRED_STEAM_PAIR ?? "";
  assert.ok(["verify-pin", "sign-and-queue"].includes(mode) && Buffer.byteLength(raw) <= 45_000 &&
    Buffer.byteLength(pairRaw) <= 45_000 && sha256(raw) === env.SERVING_INTAKE_SHA256);
  const { body, completion, successorModuleSha256, rollbackModuleSha256, expiredSteamPairSha256,
    expiredCandidate, acceptedBridge, expiredPair: historical, livePair } = JSON.parse(raw);
  assert.ok(!historical?.live && (livePair===undefined || (historical===undefined && livePair?.live===true)));
  const expiredPair=livePair??historical;
  const bridgePin = acceptedBridge !== undefined;
  const restore = mode === "sign-and-queue" && !!expiredPair;
  if(restore){
    const permit=JSON.parse(env.CATALOGUE_FROZEN_RESTORE_ONCE ?? "null");
    assert.ok(bridgePin && !acceptedBridge?.forward && env.CATALOGUE_SCOPED_PUBLICATION_HOLD==="true" &&
      env.CATALOGUE_PUBLISHER_ENABLED==="false" && env.GITHUB_RUN_ATTEMPT==="1" &&
      permit?.head===env.GITHUB_SHA && permit.intake===sha256(raw) &&
      Number.isSafeInteger(permit.from) && Number.isSafeInteger(permit.until) &&
      permit.from<=Date.now() && Date.now()<permit.until && permit.until-permit.from<=3600000);
  }
  if (expiredPair !== undefined && !restore) {
    assert.ok(expiredPair && bridgePin && !acceptedBridge?.forward && mode === "verify-pin" &&
      successorModuleSha256 === undefined && rollbackModuleSha256 === undefined);
  } else assert.ok(sha.test(successorModuleSha256) && sha.test(rollbackModuleSha256));
  if (bridgePin) {
    assert.ok((mode === "verify-pin" || restore) && acceptedBridge?.kind === "acknowledged-withdrawal-v1" &&
      expiredCandidate === undefined && expiredSteamPairSha256 === undefined,
    "Acknowledged bridge intake supports independent pin verification only");
  } else assert.equal(sha256(pairRaw), expiredSteamPairSha256);
  const candidate = JSON.parse(body);
  const { active, successor, from, until, servingRollback } = candidate;
  assert.equal(Object.hasOwn(candidate,"predecessorPages"),!!livePair);
  let config = JSON.parse(env.CATALOGUE_PUBLISHER_CONFIG);
  assert.ok(config.workerName === "verdictgames-offline-scoped-preview" && candidate.source.projectRef === config.sourceProjectRef &&
    Number.isSafeInteger(from) && Number.isSafeInteger(until) && until > Date.now() && until > from &&
    until - from <= 86_400_000 && until < successor.expiresAt);
  const key = Buffer.from(env.CATALOGUE_PUBLISHER_SIGNING_KEY ?? "", "base64");
  let budget;
  let sql;
  try {
    const final = mode === "sign-and-queue";
    const binding = historical && !restore ? servingProjectionBinding(candidate) : servingCutoverBinding(candidate, { requireStagedRollback: final });
    assert.ok(binding && candidate.plan.manifest.servingSourceWithdrawal);
    const envelope = final ? { body, signature: publicationSignature(body, key) } : null;
    const opened = final ? openHostedPublication(envelope, key) : null;
    const previous = bridgePin ? null : JSON.parse(pairRaw);
    const latestSteam = bridgePin ? null : expiredSteamUploadPredecessor(openHostedPublication(previous.successor, key).candidate,
      openHostedPublication(previous.recovery, key).candidate, active, Date.now());
    const { accountId, visibilityDatabaseId, catalogueDatabaseId, workerName } = config;
    assert.ok(catalogueDatabaseId !== visibilityDatabaseId);
    const readToken = env.CATALOGUE_PUBLISHER_CF_READ_TOKEN?.trim();
    const writeToken = env.CATALOGUE_PUBLISHER_D1_WRITE_TOKEN?.trim();
    assert.match(readToken ?? "", /^[A-Za-z0-9_-]{20,}$/, "Invalid protected reader");
    assert.match(writeToken ?? "", /^[A-Za-z0-9_-]{20,}$/, "Invalid protected accounting writer");
    const accounting = createPublicationD1({ accountId, databaseId: visibilityDatabaseId, readToken, writeToken });
    const quota = () => readPublicationQuota({ ...config, analyticsToken: readToken, billingToken: readToken });
    phase = "fresh account quota";
    const sample = await quota();
    phase = "administrative admission";
    budget = await openAdministrativeReadBudget({ control: accounting, readUsage: async () => sample, limit: 8_192 });
    const control = createPublicationD1({ accountId, databaseId: visibilityDatabaseId, readToken, writeToken,
      defaultReadRows: 64, readBudget: budget });
    const catalogue = createPublicationD1({ accountId, databaseId: catalogueDatabaseId, readToken,
      defaultReadRows: 64, readBudget: budget });
    const cloud = createScopedRenewalCloudflare({ accountId, workerName, visibilityDatabaseId,
      workerReadToken: readToken, ledgerReadToken: readToken, readBudget: budget });
    phase = "protected route, source, Worker pin and queue verification";
    let fallback;
    if (bridgePin && !Object.hasOwn(config,'cloudflareRouting')) {
      const claim = await control.prepare(`SELECT q.body,q.signature,q.candidate_sha256,h.claim_utc,h.accepted_utc,h.receipt
        FROM hosted_publication_candidate q JOIN hosted_publication_transition h
          ON h.predecessor=q.body->>'$.active.workerVersion' AND h.candidate_sha256=q.candidate_sha256
          AND h.target=q.body->>'$.successor.workerVersion'
        WHERE q.slot=1 AND h.accepted_utc IS NOT NULL AND q.candidate_sha256=?`,16)
        .bind(acceptedBridge.candidateSha256).first();
      const resolved=acceptedBridgeRoutes({mode,expiredPair,base:config,bridge:acceptedBridge,claim,
        opened:openHostedPublication(claim,key),held:JSON.parse(env.CATALOGUE_PRIVATE_ROUTE),
        staged:JSON.parse(env.CATALOGUE_STAGED_ROUTES),routePin:env.CATALOGUE_WITHDRAWAL_ROUTING_SHA256});
      config=resolved.live;
      fallback=resolved.recovery;
      if(!expiredPair) await inspectStagedGateway(fallback,config,readToken);
    }
    if(expiredPair) assert.ok(fallback && (restore || livePair ? servingRollback?.previousBridge &&
      candidate.recoveryPredecessor===acceptedBridge.candidateSha256 && until-from<=3600000 &&
      from<=Date.now() && (livePair ? liveWindow(candidate,livePair,Date.now()) : active.expiresAt<=from) : !final && !servingRollback));
    const vercel = await readRoutingCredential(config, env);
    sql = await openPublicationSource(config, env);
    const [latest, , , , stage, queue] = await Promise.all([
      cloud.readLatestVersion(), verifySteamPublicationIncumbent(cloud, control, active),
      expiredPair ? (livePair ? inspectLiveGatewayPair(config,fallback,active,livePair,until,readToken) : inspectExpiredGatewayPair(config,fallback,active,expiredPair,readToken))
        : verifyPublicationRouting(config, vercel, active), verifyPublicationSource(candidate, sql, control),
      verifyFullCatalogueStageReceipt(catalogue, candidate.plan.manifest, candidate.source),
      control.prepare(`SELECT q.signature,q.body,q.candidate_sha256,
          (EXISTS (SELECT 1 FROM hosted_publication_transition WHERE predecessor=q.body->>'$.active.workerVersion')
           OR EXISTS (SELECT 1 FROM hosted_publication_transition_event WHERE predecessor=q.body->>'$.active.workerVersion')) AS claimed,
          q.body->>'$.successor.workerVersion' AS target,h.accepted_utc AS accepted
        FROM hosted_publication_candidate q LEFT JOIN hosted_publication_transition h
          ON h.predecessor=q.body->>'$.active.workerVersion' AND h.candidate_sha256=q.candidate_sha256
          AND h.target=q.body->>'$.successor.workerVersion' WHERE q.slot=1`, 16).bind().first(),
    ]);
    const replacement = final && expiredCandidate !== undefined && queue?.signature !== envelope.signature;
    if (replacement) {
      phase = "signed expired predecessor and durable seal";
      assertReplacement({ prior: openHostedPublication(queue, key), next: opened, expiredCandidate,
        seal: await readServingCatalogueCompletion(catalogue, binding.stage, binding.plan), completion,
        claimed: queue.claimed, now: Date.now() });
    }
    // A reviewed forward recovery keeps the original signed queue. Require
    // both named hops here and both accepted journal receipts below. Never
    // use this read-only exception for a signing or replacement dispatch.
    const forward = bridgePin && mode === "verify-pin" && acceptedBridge.forward;
    const acknowledged = forward
      ? queue?.target === forward.review?.current?.workerVersion &&
        active.workerVersion === forward.review?.recovery?.workerVersion
      : queue?.target === active.workerVersion;
    assert.ok(queue && (replacement || acknowledged && queue.accepted || final && queue.signature === envelope.signature),
      "The protected queue has a different owner");
    if (!bridgePin) assert.ok(latest === (final ? successor.workerVersion : latestSteam.workerVersion));
    phase = "exact static and staged source intake";
    const [checkpoint, reconciled, scoped] = await Promise.all([
      verifyStaticCheckpointIntake(control, successor.assetSha256, key, candidate.plan.manifest.servingStaticCheckpointSha256),
      verifyServingSourceReconciliation(control, candidate, stage.before),
      catalogue.prepare("SELECT digest FROM next_catalogue_plan WHERE slot=1", 4).bind().first(),
    ]);
    assert.ok(reconciled && scoped?.digest === binding.plan && completion.before === stage.before &&
      completion.projectionDigest === stage.projectionSha256 && completion.visibleIdentitySha256 === stage.visibleIdentitySha256 &&
      completion.servingPlanSha256 === binding.plan && migrationDigest(completion) === candidate.plan.manifest.artifacts.d1);
    assert.equal(checkpoint.checkpoint.hashes["sitemap-catalogue.xml"], successor.sitemapSha256);
    if (bridgePin) {
      phase = "acknowledged withdrawal bridge and current deployment";
      assert.equal(checkpoint.checkpoint.hashes["sitemap.xml"], successor.sitemapSha256);
      const proof = await verifyServingBridgePin({ cursor, mode, expiredPair, bridge: acceptedBridge, queue, key, config,
        serving: candidate, control, cloud });
      assert.equal(latest, proof.latestUpload);
      const prior=openHostedPublication(queue,key).candidate;
      if(prior.servingRollback?.previousBridge){
        const {stage,plan}=servingProjectionBinding(prior);
        const generation=prior.servingRollback.tableGeneration??prior.successor.generation;
        assert.equal(await readServingCutoverState(catalogue,{generation,stage,plan}),'active');
      }
      if(expiredPair && !restore){
        await (livePair ? inspectLiveGatewayPair(config,fallback,active,livePair,until,readToken) : inspectExpiredGatewayPair(config,fallback,active,expiredPair,readToken));
        assert.ok(Date.now()<until);
        console.log(JSON.stringify({outcome:livePair?"live-baseline-only":"expired-baseline-only",intakeSha256:env.SERVING_INTAKE_SHA256,
          generation:successor.generation,stage:binding.stage,plan:binding.plan,predecessor:proof.candidateSha256}));
        return;
      }
      if(!restore){
      if(fallback){
        await inspectStagedGateway(fallback,config,readToken);
        await verifyPublicationRouting(config,vercel,active);
      }
      console.log(JSON.stringify({ outcome: "serving-bridge-pin-verified", intakeSha256: env.SERVING_INTAKE_SHA256,
        latest, stage: binding.stage, plan: binding.plan, predecessor: proof.candidateSha256 }));
      return;
      }
    }
    if (!final) {
      await verifyStagedWorker(cloud, latestSteam, config);
      console.log(JSON.stringify({ outcome: "serving-pin-verified", intakeSha256: env.SERVING_INTAKE_SHA256,
        latest, stage: binding.stage, plan: binding.plan }));
      return;
    }
    phase = "uploaded Worker bytes and signed queue";
    await Promise.all([[successor, successorModuleSha256], [servingRollback.release, rollbackModuleSha256]].map(async ([release, digest]) => {
      await verifyStagedWorker(cloud, release, config);
      assert.equal(sha256(await readUploadedModule(config, release.workerVersion, readToken, fetch)), digest);
    }));
    assert.equal(await cloud.readLatestVersion(), successor.workerVersion);
    if(restore){
      await (livePair ? inspectLiveGatewayPair(config,fallback,active,livePair,until,readToken) : inspectExpiredGatewayPair(config,fallback,active,expiredPair,readToken));
      assert.ok(Date.now()<JSON.parse(env.CATALOGUE_FROZEN_RESTORE_ONCE).until && Date.now()<until);
    }
    await enqueueHostedPublication({ envelope, ...opened, control, cloud, config, expectedPrevious: queue.signature,
      hold: createPublicationWriteBudget(control, quota, { protectedWrites: 25_000 }) });
    console.log(JSON.stringify({ outcome: "serving-candidate-signed-and-queued", intakeSha256: env.SERVING_INTAKE_SHA256,
      stage: binding.stage, plan: binding.plan, candidate: opened.id }));
  } finally {
    key.fill(0);
    await Promise.all([budget?.close(), sql?.end({ timeout: 2 })]);
  }
}

if(process.argv[1]&&import.meta.url===entryURL(process.argv[1]).href)try {
  await main(process.env);
} catch (error) {
  const diagnostic = /^(?:Cloudflare subscriptions|D1 analytics|D1) returned HTTP \d+$/.test(error.message)
    ? error.message : error.reason === "reservation-unavailable" ? error.reason : error.name;
  console.error("Protected serving intake stopped during " + phase + " (" + diagnostic + ")");
  process.exitCode = 1;
}
