import {hasPairAuthority} from './paired-rollout-authority.mjs';
import {verifyRetainedDelivery} from './retained-delivery.mjs';
import {bindCertificateGrant,certificateGrant} from './certificate-recovery.mjs';
import {pathToFileURL as entryURL} from 'node:url';
import {sealAcceptedRoutes} from './accepted-pair-routes.mjs';
import {cloudflareRouteIdentity as routeIdentityForSeal} from './cloudflare-routing.mjs';
import {recoveryDispatch,runForwardDispatch} from './forward-dispatch.mjs';
import { heldDispatch, checkHeldBody } from './held-dispatch.mjs';
import { buildGatewayApproval, switchWithdrawalGateway } from './cloudflare-gateway-switch.mjs';
import { attachHeldRoutes, withdrawalRoute } from "./cloudflare-transition.mjs";
import { verifyPageGapIngress, verifyClosedPredecessor, cloudflareRouteIdentity, verifyHeldWithdrawalIngress, verifyPairIngress, inspectStagedGateway } from "./cloudflare-routing.mjs";
import assert from "node:assert/strict";
import { eligibleHandoff, replacementId } from './sealed-handoff.mjs';
import { sealRecoverySlot, assertSealRecovery } from "./seal-recovery.mjs";
import { createHash } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { createWithdrawalLedger } from "../database/withdrawal-ledger.mjs";
import { IdleDayProbeError, checkPublicationSitemap, createPublicationD1, createPublicationProjectionReservation, openPublicationSource, publicationCanaries, publicationSourceAddress, readCertifiedComparison, readPublicationProjectionCapacity, readPublicationQuota, readPublicationSourceControls, readRoutingCredential,
  verifyPublicationRouting, verifyPublicationSource, verifyStagedWorker, waitForPublicationReadback } from "./hosted-publication-adapters.mjs";
import { renewalWarning } from './observe-renewal.mjs';
import { matchesPublicationPredecessor, openHostedPublication, publicationSignature, runHostedPublication,
  verifyPublicationDeployment, verifyPublicationSourceSettlement } from "./hosted-publication.mjs";
import { publicationEventsAvailable, unrecoveredPublicationClaim } from "./publication-transition-journal.mjs";
import { createRenewalStager, nextRenewalWindow, prepareRecurringRenewal, renewalFallbackAction } from "./hosted-recurring-renewal.mjs";
import { enqueueHostedPublication } from "./prepare-hosted-publication.mjs";
import { createPublicationWriteBudget, servingWriteHeadroom } from "./publication-write-budget.mjs";
import { migrationDigest } from "./reconcile-current-data.mjs";
import { createScopedRenewalCloudflare, recurringRenewalLeadMs, verifyScopedRenewal } from "./renew-scoped-publication.mjs";
import { collectSteamActivity, readSteamActivityCohort } from "./regenerate-steam-activity.mjs";
import { collectRegenerationEvidence } from "./regenerate-provider-evidence.mjs";
import { initialRenewalWindow, prepareInitialHostedRenewal } from "./bootstrap-hosted-renewal.mjs";
import { readPlayerWriterFence, runHostedPlayerObservations } from "./hosted-player-observations.mjs";
import { certifiedPlayerVisibilityFence, mirrorPlayerObservations, readCommittedObservations,
  recoverDeferredPlayerObservations, retireMismatchedPlayerOverlays } from './mirror-player-observations.mjs';
import { nextReviewedPresentation } from './reviewed-presentation-queue.mjs';
import { pruneAcknowledgedPlayerReceipts, verifyArchivedMirrorCheckpoint, verifyPlayerArchiveProof } from './player-mirror-retention.mjs';
import { createBrowseOrderReader, publishHostedBrowse } from './hosted-browse-generation.mjs';
import { refreshHostedPortrait, refreshHostedProviders } from './hosted-provider-regeneration.mjs';
import { acceptStaticCheckpoint, verifyStaticCheckpointIntake, prepareHostedStaticProvider, readHostedStaticCheckpoint } from "./hosted-static-provider.mjs";
import { applyProviderStaticRating, providerStaticCandidate, verifyProviderStaticReceipt } from "./provider-static-generation.mjs";
import { acceptDiscoverySource, materializeDiscoverySource, verifyDiscoveryPlan } from './prepare-discovery-release.mjs';
import { publishDiscoveryIndexes } from './publish-discovery-indexes.mjs';
import { prepareHostedDiscovery } from './hosted-discovery-release.mjs';
import { applyMetadataReceipt, metadataEntries, metadataRolloverWindow, revalidateMetadataCanaries, verifyMetadataReceipt } from './provider-metadata-generation.mjs';
import { hourlyPlayersCron, isFreshSlot, isRoutinePublicationSlot, matchesSlot, parseUtcMinute } from '../../maintenance-cron/slots.mjs';
import { fullCatalogueStageSchema, installFullCatalogueStage, planFullCatalogueStage,
  readFullCatalogueStage } from "./stage-full-catalogue.mjs";
import { servingInitialState, archiveServingSuspension, matchesServingSuspension, readServingCutoverState, reserveServingCutover,
  servingCutoverBinding, suspendServingCertificate, switchServingCutover, verifyServingCutoverReceipt } from "./serving-catalogue-cutover.mjs";
import { installServingCatalogueStage, maxServingBatchesPerSlot, prepareServingCatalogue, validateServingChartDay,
  readServingCatalogueCompletion, runServingCatalogueStaging, sealServingCatalogueCompletion,
  servingCompletionReadLimit, servingPassReadLimit } from "./prepare-serving-catalogue.mjs";
import { installWithdrawalVisibility } from "./install-withdrawal-visibility.mjs";
import { checkWithdrawalAssets } from "./withdrawal-documents.mjs";
import { sameScopedWithdrawalWithNewRouting, scopedWithdrawalEnvelope, verifyScopedWithdrawalReceipt } from "./scoped-withdrawal-publication.mjs";

import { applyScopedSteamIndexes, readScopedSteamIndexProof, scopedSteamIndexesMatch } from "./scoped-steam-indexes.mjs";

import { accountReadStop, D1ReadBudgetError, openAdministrativeReadBudget, steamActivationReadLimit } from "./administrative-read-budget.mjs";

const workerName = "verdictgames-offline-scoped-preview";
const sourceMaxMs = 5 * 60_000;
let phase = "hosted identity";
// Report only fixed labels, never provider errors, URLs or queued data.
export function publicationPhase() { return phase; }

function publicationRoute(config, opened, env, release, token, held=false) {
  const route=withdrawalRoute(config,opened,env.CATALOGUE_WITHDRAWAL_ROUTING_SHA256,release,Date.now());
  if (!route) return verifyPublicationRouting(config,token,release);
  if(route.phase==='active' && opened.candidate.closedPages===true)
    return verifyPageGapIngress(route.config,token,route.pins,opened.candidate.predecessorPages);
  if(route.phase==='active' && opened.candidate.predecessorPages) return verifyPublicationRouting(route.config,token,route.pins);
  if(route.phase==='active' && opened.candidate.servingRollback?.previousBridge)
    return verifyClosedPredecessor(route.config,token,route.pins);
  if (held && route.phase==='active')
    return verifyHeldWithdrawalIngress(route.config,token,route.pins,route.config.applicationBuild);
  return verifyPublicationRouting(route.config,token,route.pins);
}

function unpackConfig(value) {
  if (!value?.trim()) throw new Error("Protected publisher configuration is missing");
  try { return JSON.parse(value.replace(/^\uFEFF/, "").trim()); }
  catch { throw new Error("Protected publisher configuration is invalid JSON"); }
}

async function openSource(config, env) {
  phase = "restricted source connection";
  return openPublicationSource(config, env);
}

async function openDiscoverySource(config, env, verifyOnly = false) {
  assert.ok(verifyOnly || env.CATALOGUE_HOSTED_DISCOVERY_WRITES === 'true', 'Production discovery writes are disabled');
  const url = new URL(env.CATALOGUE_DISCOVERY_SOURCE_URL ?? '');
  assert.ok(url.protocol === 'postgres:' || url.protocol === 'postgresql:', 'Discovery requires the protected PostgreSQL source');
  const decoded = decodeURIComponent(url.username);
  const direct = url.hostname === `db.${config.sourceProjectRef}.supabase.co` && decoded === 'postgres';
  const pooled = url.hostname === config.sourceSessionPoolerHost && decoded === `postgres.${config.sourceProjectRef}`;
  const sslmode = url.searchParams.get('sslmode');
  assert.ok((direct || pooled) && (!url.port || url.port === '5432') && url.pathname === '/postgres' &&
    [...url.searchParams.keys()].every(key => key === 'sslmode') && (!sslmode || ['require', 'verify-full'].includes(sslmode)) &&
    !url.hash && url.password &&
    env.CATALOGUE_PUBLISHER_SOURCE_CA, 'Discovery source is outside the exact protected TLS project');
  url.search = '';
  const { default: postgres } = await import('postgres');
  return postgres(url.href, { max: 1, connect_timeout: 4, idle_timeout: 2, prepare: false,
    ssl: { rejectUnauthorized: true, ca: env.CATALOGUE_PUBLISHER_SOURCE_CA },
    connection: { application_name: 'verdict-discovery-publication' } });
}

async function prunePlayerSource(config, env, replay, through, point) {
  const url = new URL(env.CATALOGUE_PLAYER_MIRROR_PRUNER_URL ?? '');
  const role = 'catalogue_player_mirror_pruner';
  const user = decodeURIComponent(url.username);
  const direct = url.hostname === `db.${config.sourceProjectRef}.supabase.co` && user === role;
  const pooled = url.hostname === config.sourceSessionPoolerHost && user === `${role}.${config.sourceProjectRef}`;
  const mode = url.searchParams.get('sslmode');
  assert.ok((direct || pooled) && ['postgres:', 'postgresql:'].includes(url.protocol) &&
    (!url.port || url.port === '5432') && url.pathname === '/postgres' && !url.hash && url.password &&
    [...url.searchParams.keys()].every(key => key === 'sslmode') && (!mode || mode === 'verify-full') &&
    env.CATALOGUE_PUBLISHER_SOURCE_CA, 'Player pruning requires its dedicated pinned TLS role');
  url.search = '';
  const { default: postgres } = await import('postgres');
  const sql = postgres(url.href, { max: 1, connect_timeout: 4, idle_timeout: 2, prepare: false,
    ssl: { rejectUnauthorized: true, ca: env.CATALOGUE_PUBLISHER_SOURCE_CA },
    connection: { application_name: 'verdict-player-mirror-retention' } });
  try {
    return await sql.begin(async tx => {
      await tx.unsafe("SET LOCAL lock_timeout='250ms'; SET LOCAL statement_timeout='1500ms'; SET LOCAL transaction_timeout='4500ms'").simple();
      const [receipt] = await tx`SELECT catalogue_player_mirror.prune_exact_replays(${tx.json(replay)},${through}::bigint,
        ${point}::timestamptz) AS removed`;
      return receipt?.removed;
    });
  } finally { await sql.end({ timeout: 1 }); }
}

export async function run(env, allowPreparation = true, readBudget, admissionSample) {
  const mode = env.CATALOGUE_PUBLISHER_MODE;
  const providerGeneration = mode === "verify-provider-generation" || mode === "publish-provider-generation";
  assert.ok(["verify", "verify-config", "verify-staged", "verify-provider-evidence", "verify-renewal-intent", "verify-renewal-readiness", "apply", "collect-players",
    "verify-browse", "verify-extra-browse", "publish-browse", "verify-providers", "verify-provider-rotation", "publish-providers",
    "verify-provider-generation", "publish-provider-generation", "verify-static-provider", "accept-static-checkpoint",
    'verify-discovery', 'prepare-discovery', 'attest-player-retention', 'install-full-catalogue-stage',
    'install-withdrawal-visibility', 'verify-serving-plan', 'stage-serving-catalogue', 'queue-scoped-withdrawal'].includes(mode) &&
    env.GITHUB_ACTIONS === "true" &&
    env.GITHUB_REPOSITORY === "Yogesh-VG0/VerdictGames" && env.GITHUB_REF === "refs/heads/main" &&
    env.GITHUB_RUN_ATTEMPT === "1", "Publisher requires a first-attempt canonical hosted job");
  const dispatch = heldDispatch(env);
  if (dispatch) allowPreparation = false;
  phase = "protected configuration";
  const base = unpackConfig(env.CATALOGUE_PUBLISHER_CONFIG);
  const config = dispatch && !Object.hasOwn(base,'cloudflareRouting') ?
    attachHeldRoutes(base,unpackConfig(env.CATALOGUE_PRIVATE_ROUTE),unpackConfig(env.CATALOGUE_STAGED_ROUTES)) : base;
  assert.ok(config && config.visibilityDatabaseId !== config.catalogueDatabaseId &&
    config.workerName === workerName, "Missing exact production bindings");
  const { accountId, visibilityDatabaseId, catalogueDatabaseId } = config;
  const readToken = env.CATALOGUE_PUBLISHER_CF_READ_TOKEN?.trim();
  assert.match(readToken ?? "", /^[A-Za-z0-9_-]{20,}$/, "Protected Cloudflare read credential has an invalid format");
  const writeToken = ['apply', 'collect-players', 'publish-browse', 'publish-providers', 'publish-provider-generation', 'prepare-discovery',
    'accept-static-checkpoint', 'install-full-catalogue-stage', 'install-withdrawal-visibility', 'stage-serving-catalogue',
    'queue-scoped-withdrawal'].includes(mode) ?
    env.CATALOGUE_PUBLISHER_D1_WRITE_TOKEN?.trim() : undefined;
  const quota = () => readPublicationQuota({ ...config, idleDayProbe: undefined, analyticsToken: readToken, billingToken: readToken });
  if (!readBudget) {
    phase = 'account administrative read admission';
    const accounting = createPublicationD1({ accountId, databaseId: visibilityDatabaseId, readToken,
      writeToken: env.CATALOGUE_PUBLISHER_D1_ACCOUNTING_TOKEN?.trim() ?? writeToken });
    const scheduledStage = mode === 'stage-serving-catalogue' && env.CATALOGUE_SERVING_STAGE_SLOT;
    if (scheduledStage && env.CATALOGUE_PUBLISHER_STAGED_RELEASE?.includes('"delta"')) {
      const window = JSON.parse(env.CATALOGUE_PUBLISHER_STAGED_RELEASE);
      const stamp = Date.parse(env.CATALOGUE_SERVING_STAGE_SLOT);
      if (!Array.isArray(window.slots) || !window.slots.includes(stamp) ||
          Date.now() < window.from || Date.now() >= window.until) return {outcome:'inactive-slot-not-approved'};
    }
    const usage = scheduledStage ? readPublicationQuota({ ...config, analyticsToken: readToken, billingToken: readToken,
      idleDayProbe: { databaseId: visibilityDatabaseId, readToken } }) : quota();
    const sample = await usage.catch(error => {
      if (error instanceof IdleDayProbeError) {
        console.log(JSON.stringify({ outcome: 'waiting-for-account-analytics', probeRowsRead: 1 }));
      }
      throw new D1ReadBudgetError('Fresh account read capacity is unavailable');
    });
    if (sample.rowsRead >= accountReadStop) throw new D1ReadBudgetError();
    let limit = mode === 'verify-renewal-readiness' ? (env.CATALOGUE_PUBLISHER_STAGED_RELEASE ? 32_000 : 12_000) : mode === 'apply' ? 500_000 : mode === 'stage-serving-catalogue' ? 325_000 : 150_000;
    // One indexed row classifies the protected transition before leasing the
    // larger budget. The regular publisher still authenticates the full body.
    if (mode === 'apply') {
      const queue = await accounting.prepare(`SELECT body->>'$.plan.manifest.steamScoreCorrection.indexesSha256' IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM hosted_publication_transition
          WHERE predecessor=body->>'$.active.workerVersion'
          AND candidate_sha256=candidate.candidate_sha256 AND accepted_utc IS NOT NULL) AS scoped
        FROM hosted_publication_candidate AS candidate WHERE slot=1`).bind().first();
      if (queue?.scoped === 1) limit = steamActivationReadLimit;
    }
    const staging = mode === 'stage-serving-catalogue';
    // Checkpointing rebooks each batch before starting its write hold. A
    // partial lease only needs room to open the immutable stage and start work.
    try {
      readBudget = await openAdministrativeReadBudget({ control: accounting, readUsage: async () => sample, limit,
        minimum: staging ? 30_000 : limit });
    } catch (error) {
      if (staging && env.CATALOGUE_SERVING_STAGE_SLOT && error instanceof D1ReadBudgetError &&
          error.reason === 'reservation-unavailable') return { outcome: 'serving-stage-read-quota-deferred' };
      throw error;
    }
    try {
      const result = await run(env, allowPreparation, readBudget, sample);
      return staging || mode === 'verify-renewal-readiness' ? { ...result, administrativeReads: readBudget.usage() } : result;
    } finally {
      await readBudget.close();
    }
  }
  const control = createPublicationD1({ accountId, databaseId: visibilityDatabaseId, readToken, writeToken,
    readBudget, defaultReadRows: 4_096 });
  const catalogue = createPublicationD1({ accountId, databaseId: catalogueDatabaseId, readToken, writeToken, readBudget,
    stagingReads: mode === 'stage-serving-catalogue' && Boolean(env.CATALOGUE_SERVING_STAGE_SLOT) });
  if (mode === 'verify-serving-plan' || mode === 'stage-serving-catalogue') {
    phase = 'authoritative serving stage';
    const deadline = Date.now() + 5 * 60_000;
    const slot = env.CATALOGUE_SERVING_STAGE_SLOT;
    const automatic = mode === 'stage-serving-catalogue' && Boolean(slot);
    const sealOnly = automatic && slot === sealRecoverySlot;
    const operator = env.GITHUB_ACTOR_ID === '175027490' && env.GITHUB_EVENT_NAME === 'workflow_dispatch';
    const scheduled = automatic && env.GITHUB_WORKFLOW === 'Scheduled maintenance' &&
      /^\d+$/.test(env.CATALOGUE_EXTERNAL_CRON_ACTOR_ID ?? '') &&
      env.GITHUB_ACTOR_ID === env.CATALOGUE_EXTERNAL_CRON_ACTOR_ID &&
      isFreshSlot(slot) && (matchesSlot(hourlyPlayersCron, Date.parse(slot)) || sealOnly);
    assert.ok((automatic ? scheduled : operator) &&
      catalogueDatabaseId === '1426deb1-88c9-49b3-9aa4-90e59df13f3e' &&
      env.CATALOGUE_PUBLISHER_STAGED_RELEASE?.length < 400,
    'Serving stage requires the protected owner and the exact catalogue binding');
    const input = JSON.parse(env.CATALOGUE_PUBLISHER_STAGED_RELEASE);
    if (Object.hasOwn(input, 'chartBlocks') || Object.hasOwn(input, 'delta')) {
      const delta = Object.hasOwn(input, 'delta');
      const windowInput = { ...input };
      if (delta) {
        assert.ok(!Object.hasOwn(input,'chartBlocks'));
        if (automatic) {
          assert.ok(Array.isArray(input.slots) && input.slots.length > 0 && input.slots.length <= 6 &&
            input.slots.every((t,i)=>Number.isSafeInteger(t) && t>=input.from && t<input.until &&
              (!i || input.slots[i-1]<t) && matchesSlot(hourlyPlayersCron,t)) &&
            input.slots.includes(Date.parse(slot)), 'Missing exact inactive stage slot');
          delete windowInput.slots;
        }
        windowInput.chartBlocks = input.delta;
        delete windowInput.delta;
      }
      const { checkChartWindow, stageChartBlocks } = await import('./isolated-chart-stage.mjs');
      assert.ok(mode === 'stage-serving-catalogue' && !sealOnly && writeToken &&
        env.CATALOGUE_SCOPED_PUBLICATION_HOLD === 'true' && env.CATALOGUE_PUBLISHER_ENABLED === 'false');
      if (!checkChartWindow(windowInput,Date.now(),slot)) return { outcome:'isolated-chart-outside-window' };
      if (readBudget.remaining() < (delta ? 300000 : 65000)) return { outcome:'isolated-chart-read-deferred' };
      if (delta) {
        if (automatic) {
          const { skipCompletedPrivateScan } = await import('./inactive-transition.mjs');
          if (await skipCompletedPrivateScan(catalogue,input.stage)) {
            return {outcome:'inactive-private-receipt-present-no-action'};
          }
        }
        const capacity = await servingWriteHeadroom(control,admissionSample,25000);
        if (!capacity || capacity.available < 1100) return {outcome:'inactive-write-admission-deferred'};
      }
      phase = 'isolated chart preflight';
      const observer = createScopedRenewalCloudflare({ accountId, workerName, visibilityDatabaseId,
        workerReadToken: readToken, ledgerReadToken: readToken, readBudget });
      const observePrivateQueue = () => control.prepare('SELECT candidate_sha256,body,signature FROM hosted_publication_candidate WHERE slot=1',4).bind().first();
      const queued = await observePrivateQueue();
      const scope = { stage:input.stage, plan:input.plan, chartDay:input.chartDay, recovered:true };
      let plan, parent;
      const checked = await readRenewalState(queued, observer, control, config,
        { ...env, CATALOGUE_PUBLISHER_STAGED_RELEASE:JSON.stringify(scope) }, catalogue, undefined,
        (value, base) => { plan = value; parent = base; }, delta);

      assert.ok(plan && checked.replacement?.recovered && checkChartWindow(windowInput,Date.now(),slot));
      phase = 'isolated chart staging';
      let sample;
      const hold = createPublicationWriteBudget(control, async () => {
        if (!sample || Date.now() - Date.parse(sample.observedAt) >= 45000) sample = await quota();
        return sample;
      }, { protectedWrites: 25000 });
      if (delta) {
        phase = 'private replacement checkpoint';
        const { chartStage, verifyChartBlocks, compactServingPlan } = await import('./isolated-chart-stage.mjs');
        const { planInactiveTransition, resumeInactiveTransition } = await import('./inactive-transition.mjs');
        const blocks = chartStage(plan).digest;
        await verifyChartBlocks(catalogue,plan,blocks);
        const target = compactServingPlan(plan,blocks);
        const transition = planInactiveTransition(parent,target);
        assert.equal(transition.digest,input.delta);
        // A verified scope can be observed repeatedly without a second sweep.
        const currentScope = await catalogue.prepare('SELECT digest FROM next_catalogue_plan WHERE slot=1',4).bind().first();
        const until = Math.min(deadline + (automatic ? 300000 : 60000), input.until - 60000);
        if (currentScope?.digest === target.servingPlanSha256) {
          const prior = await readServingCatalogueCompletion(catalogue,target.stage,target.servingPlanSha256);
          if (prior) {
            assert.deepEqual(prior,{...target.d1Receipt,servingPlanSha256:target.servingPlanSha256});
            return { outcome:'inactive-delta-already-sealed', physical:target.servingPlanSha256 };
          }
          const { verifyServingCatalogueStage, servingVerificationReadLimit } = await import('./prepare-serving-catalogue.mjs');
          if (readBudget.remaining() < servingVerificationReadLimit(target)+servingCompletionReadLimit ||
              until-Date.now() < 180000) return { outcome:'inactive-delta-needs-verification-window' };
          phase = 'independent inactive replacement readback';
          const receipt = await verifyServingCatalogueStage(catalogue,target,plan);
          assert.ok(Date.now()<until && checkChartWindow(windowInput,Date.now(),slot));
          assert.deepEqual(await observePrivateQueue(),queued);
          const sealed = await sealServingCatalogueCompletion(catalogue, target, receipt, async request => {
            if (Date.now()>=until) return null;
            const permit = await hold(request);
            return permit ? { ...permit,deadline:Math.min(until,permit.deadline) } : null;
          });
          return { outcome:sealed?'inactive-delta-sealed':'inactive-delta-seal-deferred', physical:target.servingPlanSha256 };
        }
        // Bound the first day independently of provider metric lag. The same
        // absolute prefix is enforced by every same-day continuation.
        const firstDay = Math.floor(input.from / 86400000) === Math.floor(Date.now() / 86400000);
        const result = await resumeInactiveTransition({ db:catalogue,transition,expected:input.delta,hold,
          maxPrefixWrites:firstDay && automatic ? 12000 : Infinity,
          remaining:()=>readBudget.remaining(),deadline:until });
        return { ...result, physical:target.servingPlanSha256 };
      }
      return stageChartBlocks({ db:catalogue, plan, input, hold, remaining:() => readBudget.remaining(),
        deadline:Math.min(deadline + 60000,input.until - 60000) });
    }
    if (input.restrictedSource === true) {
      const { restrictedStageWindow, stageRestrictedSource } = await import('./stage-full-catalogue.mjs');
      const scope = restrictedStageWindow(input, env);
      assert.ok(operator && !automatic && writeToken && readBudget.allowance === 325_000);
      const observer = createScopedRenewalCloudflare({ accountId, workerName, visibilityDatabaseId,
        workerReadToken: readToken, ledgerReadToken: readToken, readBudget });
      const queued = await control.prepare('SELECT candidate_sha256,body,signature FROM hosted_publication_candidate WHERE slot=1', 4).bind().first();
      let plan;
      const checked = await readRenewalState(queued, observer, control, config,
        { ...env, CATALOGUE_PUBLISHER_STAGED_RELEASE: JSON.stringify(scope) }, catalogue, value => { plan = value; });
      assert.ok(plan && checked.replacement?.stage === scope.stage && checked.replacement.plan === scope.plan);
      restrictedStageWindow(input, env);
      phase = 'isolated restricted source staging';
      let sample;
      const hold = createPublicationWriteBudget(control, async () => {
        if (!sample || Date.now() - Date.parse(sample.observedAt) >= 45_000) sample = await quota();
        return sample;
      }, { protectedWrites: 25_000 });
      return stageRestrictedSource({ db: catalogue, plan, hold, approval: input,
        deadline: Math.min(deadline, input.until - 60_000), remaining: () => readBudget.remaining() });
    }
    const fields = mode === 'verify-serving-plan' ? ['plan', 'stage'] : ['limit', 'plan', 'stage'];
    if (sealOnly) assertSealRecovery(env, input, Date.now());
    if (automatic) fields.push('until');
    if (Object.hasOwn(input, 'discoveryFacets')) {
      assert.equal(input.discoveryFacets, true, 'Discovery facets require explicit activation in a new serving plan');
      fields.push('discoveryFacets');
    }
    if (Object.hasOwn(input, 'chartDay')) {
      validateServingChartDay(input.chartDay, input.discoveryFacets === true);
      fields.push('chartDay');
    }
    assert.deepEqual(Object.keys(input).sort(), fields.sort());
    assert.ok([input.plan, input.stage].every(value => /^[a-f0-9]{64}$/.test(value ?? '')));
    if (automatic) {
      const now = Date.now();
      const until = Date.parse(input.until);
      if (!(until > now && until <= now + 14 * 86_400_000)) return { outcome: 'serving-stage-intent-outside-window' };
      const utcStart = Date.parse(new Date(now).toISOString().slice(0, 10) + 'T00:00:00Z');
      if (now - utcStart < 30 * 60_000) return { outcome: 'serving-stage-awaits-protected-window' };
    }
    if (mode === 'stage-serving-catalogue') {
      assert.ok(Number.isSafeInteger(input.limit) && input.limit > 0 && input.limit <= maxServingBatchesPerSlot);
      const fence = await control.prepare(`SELECT EXISTS (SELECT 1 FROM source_mutation_barrier
          INDEXED BY one_pending_source_mutation WHERE outcome IS NULL)
        OR EXISTS (SELECT 1 FROM visibility_command
          INDEXED BY pending_visibility_cursor WHERE source_revision IS NULL) AS pending`, 8).bind().first();
      if (fence?.pending !== 0) return { outcome: 'serving-stage-awaits-source-settlement' };
    }
    async function markServingActivation(result) {
      const raw = automatic && env.CATALOGUE_SERVING_ACTIVATION_INTENT;
      if (!raw) return result;
      assert.ok(raw.length < 512, 'Serving activation intent is too large');
      const intent = JSON.parse(raw);
      assert.deepEqual(Object.keys(intent).sort(), ['candidate', 'plan', 'stage']);
      if (intent.plan !== input.plan || intent.stage !== input.stage || !/^[a-f0-9]{64}$/.test(intent.candidate ?? '')) return result;
      const queued = await control.prepare(`SELECT 1 AS ready, q.body->>'$.from' AS starts,
        q.body->>'$.until' AS ends FROM hosted_publication_candidate AS q WHERE q.slot=1
        AND q.candidate_sha256=? AND NOT EXISTS (SELECT 1 FROM hosted_publication_transition h
          WHERE h.predecessor=q.body->>'$.active.workerVersion' AND h.candidate_sha256=q.candidate_sha256
          AND (h.accepted_utc IS NOT NULL AND NOT EXISTS (SELECT 1 FROM hosted_static_asset_checkpoint a
            WHERE a.asset_sha256=q.body->>'$.successor.assetSha256' AND a.ordinal=0
              AND a.payload_sha256=q.body->>'$.plan.manifest.servingStaticCheckpointSha256')
            OR EXISTS (SELECT 1 FROM hosted_publication_transition_event e
              WHERE e.predecessor=h.predecessor AND e.claim_utc=h.claim_utc AND e.event='recovered'
              AND e.candidate_sha256=h.candidate_sha256 AND e.target=h.target)))`, 32).bind(intent.candidate).first();
      if (!queued || !eligibleHandoff({ candidate: intent.candidate, slot, attempt: env.GITHUB_RUN_ATTEMPT,
        from: queued.starts, until: queued.ends, now: Date.now() })) return result;
      return queued.ready === 1 ? { ...result, activationPlan: input.plan } : result;
    }
    const protectedWrites = automatic ? 25_000 : 10_000;
    if (mode === 'stage-serving-catalogue') {
      phase = 'serving stage completion lookup';
      const complete = await readServingCatalogueCompletion(catalogue, input.stage, input.plan);
      if (complete) {
        const result=await markServingActivation({ outcome:'serving-stage-already-sealed',receipt:complete });
        if(!automatic || result.activationPlan)return result;
        // Use the settled stage's existing metered read allowance. Never
        // dispatch or enqueue anything from the observer.
        try {
          if(readBudget.remaining()<5000)throw Error('No observation capacity');
          const observer=createScopedRenewalCloudflare({accountId,workerName,visibilityDatabaseId,
            workerReadToken:readToken,ledgerReadToken:readToken,readBudget});
          const queued=await control.prepare('SELECT candidate_sha256,body,signature FROM hosted_publication_candidate WHERE slot=?').bind(1).first();
          const renewal=await readRenewalState(queued,observer,control,config,env);
          return {...result,renewal};
        }catch{
          return {...result,renewal:{outcome:'renewal-observation-unavailable'}};
        }
      }
      if (automatic) {
        phase = 'serving stage write admission';
        const capacity = await servingWriteHeadroom(control, admissionSample, protectedWrites);
        // Even the smallest nonempty batch needs a row, checkpoint and hold.
        if (!capacity || capacity.available < 3) return { outcome: 'serving-stage-write-deferred', capacity, spent: 0 };
      }
    }
    phase = 'serving stage frozen projection readback';
    const row = await catalogue.prepare('SELECT receipt FROM full_catalogue_stage_receipt WHERE stage=?').bind(input.stage).first();
    assert.ok(row?.receipt, 'The authoritative stage has no hosted receipt');
    const receipt = JSON.parse(row.receipt);
    assert.equal(receipt.stage, input.stage);
    const projection = await readFullCatalogueStage(catalogue, receipt);
    const source = { kind: 'frozen-projection', complete: true, controlsSha256: receipt.sourceControlsSha256,
      projectionSha256: receipt.projectionSha256 };
    const d1Receipt = { before: receipt.before, projectionDigest: receipt.projectionSha256,
      visibleIdentitySha256: receipt.visibleIdentitySha256 };
    const plan = prepareServingCatalogue(planFullCatalogueStage({ source, projection, d1Receipt }), input.stage,
      input.discoveryFacets ? new Map() : undefined, input.chartDay);
    assert.equal(plan.servingPlanSha256, input.plan, 'Hosted serving plan differs from the exact dispatch approval');
    if (mode === 'verify-serving-plan') return { outcome: 'serving-plan-verified', plan: input.plan,
      batches: plan.batches.length, counts: plan.counts,
      sealed: await readServingCatalogueCompletion(catalogue, input.stage, input.plan) };
    let usage;
    const hold = createPublicationWriteBudget(control, async () => {
      if (!usage || Date.now() - Date.parse(usage.observedAt) >= 45_000) {
        usage = await readPublicationQuota({ ...config, analyticsToken: readToken, billingToken: readToken });
      }
      return usage;
    }, { protectedWrites, settleMeasured: true });
    const fullBudget = readBudget.allowance === 325_000;
    phase = 'serving stage installation check';
    const installed = await installServingCatalogueStage(catalogue, plan, hold, Date.now, { allowInstall: fullBudget && !sealOnly });
    if (installed.outcome === 'serving-install-awaits-full-read-budget') return installed;
    if (installed.outcome === 'quota-deferred') return installed;
    // The first hosted run measures one real batch before raising the slot limit.
    phase = 'serving stage first checkpoint pass';
    const remainingReads = () => readBudget.remaining();
    let result = await runServingCatalogueStaging(catalogue, plan, hold, { limit: installed.outcome === 'installed' ? 1 : input.limit,
      deadline, remainingReads, verify: fullBudget, sealOnly });
    // The second pass uses the same sealed plan and read lease. The batch
    // runner checks the remaining read budget and books each write separately.
    if (automatic && isFreshSlot(slot) && installed.outcome !== 'installed' &&
        result.outcome === 'checkpointed' && result.spent > 0 && remainingReads() >= servingPassReadLimit(plan)) {
      phase = 'serving stage second checkpoint pass';
      const next = await runServingCatalogueStaging(catalogue, plan, hold, { limit: input.limit,
        deadline: Date.now() + 5 * 60_000, remainingReads, verify: fullBudget });
      const releasedWrites = (result.releasedWrites ?? 0) + (next.releasedWrites ?? 0);
      result = { ...next, spent: result.spent + next.spent, ...(releasedWrites && { releasedWrites }) };
    }
    if (result.outcome !== 'serving-stage-verified') return result;
    phase = 'serving stage completion seal';
    const sealed = readBudget.remaining() >= servingCompletionReadLimit &&
      await sealServingCatalogueCompletion(catalogue, plan, result.receipt, hold);
    if (!sealed) return { ...result, outcome: 'serving-stage-awaits-receipt-budget' };
    return markServingActivation({ ...result, outcome: 'serving-stage-sealed' });
  }
  if (mode === 'install-withdrawal-visibility') {
    phase = 'metered withdrawal visibility installer';
    assert.ok(env.GITHUB_ACTOR_ID === '175027490' && env.GITHUB_EVENT_NAME === 'workflow_dispatch' &&
      visibilityDatabaseId === 'd78646ce-9923-4f2f-8904-cb9c7b1bc9ef' && env.CATALOGUE_PUBLISHER_STAGED_RELEASE?.length < 350,
    'Withdrawal visibility requires the exact owner workflow and binding');
    const input = JSON.parse(env.CATALOGUE_PUBLISHER_STAGED_RELEASE);
    assert.deepEqual(Object.keys(input).sort(), ['epoch', 'generation', 'schemaSha256']);
    const cloud = createScopedRenewalCloudflare({ accountId, workerName, visibilityDatabaseId,
      workerReadToken: readToken, ledgerReadToken: readToken, readBudget });
    const live = await cloud.readLedger();
    assert.ok(live.epoch === input.epoch && live.generation === input.generation &&
      live.manifestSha256 === input.generation && live.pending === 0,
    'Withdrawal installer requires the exact settled incumbent certificate');
    return installWithdrawalVisibility(control, input, createPublicationWriteBudget(control,
      () => readPublicationQuota({ ...config, analyticsToken: readToken, billingToken: readToken }), { protectedWrites: 5_000 }));
  }
  if (mode === 'install-full-catalogue-stage') {
    assert.ok(env.GITHUB_ACTOR_ID === '175027490' && env.GITHUB_EVENT_NAME === 'workflow_dispatch' &&
      catalogueDatabaseId === '1426deb1-88c9-49b3-9aa4-90e59df13f3e' &&
      migrationDigest(fullCatalogueStageSchema) === env.CATALOGUE_PUBLISHER_STAGED_RELEASE,
    'Full catalogue schema installation requires the exact owner-reviewed binding and schema');
    phase = 'metered full catalogue stage schema';
    return installFullCatalogueStage(catalogue, createPublicationWriteBudget(control,
      () => readPublicationQuota({ ...config, analyticsToken: readToken, billingToken: readToken }), { protectedWrites: 5_000 }));
  }
  if (mode === 'attest-player-retention') {
    assert.ok(env.GITHUB_ACTOR_ID === '175027490' && env.GITHUB_EVENT_NAME === 'workflow_dispatch',
      'Only the protected owner can attest an independently restored checkpoint');
    const body = env.CATALOGUE_PLAYER_MIRROR_VERIFIED_CHECKPOINT;
    assert.ok(typeof body === 'string' && Buffer.byteLength(body) <= 4096, 'The private checkpoint receipt is required');
    const receiptSha256 = createHash('sha256').update(body).digest('hex');
    assert.equal(receiptSha256, env.CATALOGUE_PUBLISHER_STAGED_RELEASE, 'The exact reviewed checkpoint receipt is required');
    const key = Buffer.from(env.CATALOGUE_PUBLISHER_SIGNING_KEY ?? '', 'base64');
    try {
      const signature = publicationSignature(body, key);
      await verifyArchivedMirrorCheckpoint(catalogue, verifyPlayerArchiveProof({ body, signature }, key, config));
      return { outcome: 'player-retention-archive-attested', receiptSha256, signature };
    } finally { key.fill(0); }
  }
  const cloud = createScopedRenewalCloudflare({ accountId, workerName, visibilityDatabaseId,
    workerToken: mode === "apply" ? env.CATALOGUE_PUBLISHER_WORKER_WRITE_TOKEN?.trim() : undefined, workerReadToken: readToken,
    ledgerReadToken: readToken, readBudget });
  if (mode === "queue-scoped-withdrawal") {
    phase = "verify and queue the settled scoped withdrawal";
    assert.ok(env.GITHUB_ACTOR_ID === '175027490' && env.GITHUB_EVENT_NAME === 'workflow_dispatch',
      "Only the protected owner can queue the exact settled withdrawal");
    const key = Buffer.from(env.CATALOGUE_PUBLISHER_SIGNING_KEY ?? '', 'base64');
    let sql;
    try {
      const current = await control.prepare("SELECT body,signature,candidate_sha256 FROM hosted_publication_candidate WHERE slot=1").bind().first();
      const prior = current && openHostedPublication(current, key);
      checkHeldBody(env, env.CATALOGUE_SCOPED_WITHDRAWAL_BODY);
      const opened = scopedWithdrawalEnvelope(env.CATALOGUE_SCOPED_WITHDRAWAL_BODY, env.CATALOGUE_PUBLISHER_STAGED_RELEASE, key, Date.now(), prior, config);
      const { candidate, recovery } = opened;
      if (dispatch) {
        phase = "verify both staged gateway versions before queue replacement";
        const incumbent = withdrawalRoute(config,opened,dispatch.route,candidate.active,Date.now());
        assert.equal(incumbent?.phase,'active');
        for (const release of [candidate.successor,recovery]) {
          const route = withdrawalRoute(config,opened,dispatch.route,release,Date.now());
          await inspectStagedGateway(route.config,incumbent.config,readToken);
        }
      }
      if (Object.hasOwn(candidate.plan.manifest, "bridgeDocuments")) await checkWithdrawalAssets(control, candidate, key);
      const vercelToken = await readRoutingCredential(config, env);
      sql = await openPublicationSource(config, env);
      const ledger = createWithdrawalLedger(control);
      const [fence, visibility, latest] = await Promise.all([
        cloud.readLedger(), ledger.publicationState(), cloud.readLatestVersion(),
        publicationRoute(config, opened, env, candidate.active, vercelToken, true),
        verifyPublicationDeployment(cloud, candidate), verifyPublicationSourceSettlement(control, candidate),
        verifyPublicationSource(candidate, sql, control), verifyScopedWithdrawalReceipt(catalogue, control, candidate),
        verifyStagedWorker(cloud, candidate.successor, config), verifyStagedWorker(cloud, recovery, config),
      ]);
      const previous = prior?.candidate;
      assert.ok(matchesPublicationPredecessor(fence, candidate) && visibility.pending === 0 &&
        visibility.epoch === candidate.successor.epoch && latest === recovery.workerVersion &&
        (candidate.retireExpiredServing !== undefined || previous?.successor.generation === candidate.active.generation || current?.signature === opened.envelope.signature ||
          (previous && sameScopedWithdrawalWithNewRouting(previous, candidate))),
      "The current withdrawal fence, recovery upload or protected queue changed");
      assert.deepEqual([...visibility.denied].sort(), [...candidate.denied].sort());
      checkHeldBody(env, opened.envelope.body);
      return enqueueHostedPublication({ ...opened, control, cloud, config,
        hold: createPublicationWriteBudget(control, quota), expectedPrevious: current.signature });
    } finally {
      key.fill(0);
      if (sql) await sql.end({ timeout: 2 });
    }
  }
  const hostedSchedule = !hasPairAuthority(env) && mode === 'apply' &&
    env.GITHUB_WORKFLOW === 'Scheduled maintenance' && env.GITHUB_ACTOR_ID === env.CATALOGUE_EXTERNAL_CRON_ACTOR_ID;
  const servingActivationPlan = env.CATALOGUE_SERVING_ACTIVATION_PLAN;
  if (servingActivationPlan) {
    assert.ok(hostedSchedule && /^\d+$/.test(env.CATALOGUE_EXTERNAL_CRON_ACTOR_ID ?? '') &&
      /^[a-f0-9]{64}$/.test(servingActivationPlan) && !allowPreparation,
    'Automatic serving activation requires the protected hosted stage');
  }
  const scheduled = hostedSchedule && allowPreparation;
  const renewalOnly = Boolean(env.CATALOGUE_RENEWAL_SLOT);
  if (renewalOnly) {
    assert.ok(mode === 'apply' && env.GITHUB_WORKFLOW === 'Scheduled maintenance' &&
      /^\d+$/.test(env.CATALOGUE_EXTERNAL_CRON_ACTOR_ID ?? '') &&
      env.GITHUB_ACTOR_ID === env.CATALOGUE_EXTERNAL_CRON_ACTOR_ID &&
      isFreshSlot(env.CATALOGUE_RENEWAL_SLOT) && matchesSlot(hourlyPlayersCron, Date.parse(env.CATALOGUE_RENEWAL_SLOT)),
    'Renewal fallback requires a fresh owned player slot');
  }
  const scheduledBrowse = scheduled && !renewalOnly && env.CATALOGUE_HOSTED_BROWSE_ENABLED === 'true';
  const providerSlot = parseUtcMinute(env.CATALOGUE_PUBLICATION_SLOT);
  const scheduledProviders = scheduled && !renewalOnly && env.CATALOGUE_HOSTED_PROVIDER_ENABLED === 'true' &&
    Number.isFinite(providerSlot) && matchesSlot(hourlyPlayersCron, providerSlot);
  const holdUntil = Date.parse(env.CATALOGUE_PROTECTED_PUBLICATION_UNTIL ?? "");
  const clock = Date.now();
  const protectedPublication = holdUntil > clock && holdUntil - clock <= 36 * 3_600_000;
  // A protected source release owns the inactive upload until its window closes.
  const scheduledStatic = scheduled && !renewalOnly && !protectedPublication && env.CATALOGUE_HOSTED_STATIC_UPDATES === "true";
  const scheduledRoutine = scheduledStatic && isRoutinePublicationSlot(env.CATALOGUE_PUBLICATION_SLOT);
  const portraitSlug = allowPreparation ? env.CATALOGUE_PUBLISHER_PORTRAIT_SLUG : undefined;
  const presentationSlug = allowPreparation ? env.CATALOGUE_PUBLISHER_PRESENTATION_SLUG : undefined;
  const repairSlug = portraitSlug || presentationSlug;
  if (repairSlug) {
    assert.ok(!(portraitSlug && presentationSlug) && /^[a-z0-9-]{1,100}$/.test(repairSlug) && mode === 'apply' &&
      env.GITHUB_WORKFLOW === 'Catalogue publication' && env.GITHUB_EVENT_NAME === 'workflow_dispatch' &&
      env.GITHUB_ACTOR_ID === '175027490' && env.CATALOGUE_HOSTED_STATIC_UPDATES === 'true' &&
      env.CATALOGUE_HOSTED_METADATA_UPDATES === 'true' && (!portraitSlug || env.CATALOGUE_HOSTED_STEAM_AGGREGATES === 'true'),
    'A targeted repair requires the protected owner publication workflow');
  }
  const scheduledDiscovery = scheduledStatic && env.CATALOGUE_DISCOVERY_SLOT === 'true' &&
    env.CATALOGUE_HOSTED_DISCOVERY_WRITES === 'true';
  const readPlayerVisibilityFence = async () => {
    const [certificate, state] = await Promise.all([cloud.readLedger(), createWithdrawalLedger(control).publicationState()]);
    return certifiedPlayerVisibilityFence(certificate, state);
  };
  const readGenerationFence = async () => {
    const { generation, epoch, denied } = await readPlayerVisibilityFence();
    return { generation, epoch, denied };
  };
  if (scheduled && !renewalOnly && env.CATALOGUE_PLAYER_MIRROR_ENABLED === 'true') {
    phase = 'committed player observation mirror';
    let playerSource;
    let stage = 'source-connection';
    try {
      playerSource = await openSource(config, env);
      stage = 'visibility-and-checkpoint';
      const hold = createPublicationWriteBudget(control, quota);
      const recordRecovery = env.CATALOGUE_PLAYER_MIRROR_RECOVERY === 'true';
      const result = await mirrorPlayerObservations({ catalogue, readVisibility: readPlayerVisibilityFence,
        readSource: async after => {
          stage = 'committed-source-read';
          const rows = await readCommittedObservations(playerSource, after);
          stage = 'overlay-admission-and-write';
          return rows;
        }, hold, recordDispositions: env.CATALOGUE_PLAYER_MIRROR_DISPOSITIONS === 'true', recordRecovery });
      console.log(JSON.stringify(result));
      stage = 'overlay-cleanup';
      const cleanup = await retireMismatchedPlayerOverlays({ catalogue, readVisibility: readPlayerVisibilityFence, hold });
      if (cleanup) console.log(JSON.stringify(cleanup));
      if (recordRecovery) {
        stage = 'deferred-player-recovery';
        const recovery = await recoverDeferredPlayerObservations({ catalogue, sql: playerSource, readVisibility: readPlayerVisibilityFence, hold });
        if (recovery) console.log(JSON.stringify(recovery));
      }
      if (env.CATALOGUE_PLAYER_MIRROR_ARCHIVE_PROOF) {
        stage = 'archived-player-receipt-retention';
        const key = Buffer.from(env.CATALOGUE_PUBLISHER_SIGNING_KEY ?? '', 'base64');
        try {
          const proof = verifyPlayerArchiveProof(JSON.parse(env.CATALOGUE_PLAYER_MIRROR_ARCHIVE_PROOF), key, config);
          const retained = await pruneAcknowledgedPlayerReceipts({ catalogue, proof, hold,
            prune: (rows, through, point) => prunePlayerSource(config, env, rows, through, point) });
          if (retained) console.log(JSON.stringify(retained));
        } finally { key.fill(0); }
      }
    } catch (error) {
      const code = ['42501', '42P01', '55P03', '57014', '25P04', 'CONNECT_TIMEOUT', 'ERR_ASSERTION'].includes(error?.code)
        ? error.code : undefined;
      console.error(JSON.stringify({ outcome: 'player-mirror-failed', stage, code }));
      process.exitCode = 1;
    } finally {
      await playerSource?.end({ timeout: 1 });
    }
  }
  if (mode === 'verify-providers' || mode === 'verify-provider-rotation' || mode === 'publish-providers' || scheduledProviders) {
    phase = 'hosted provider regeneration';
    const verify = mode.startsWith('verify-');
    assert.ok(verify || env.CATALOGUE_HOSTED_PROVIDER_ENABLED === 'true', 'Hosted provider regeneration is disabled');
    try {
      const result = await refreshHostedProviders({ db: catalogue, readFence: readGenerationFence, quota,
        hold: createPublicationWriteBudget(control, quota), env, apply: !verify,
        ...(scheduledProviders && { slotTime: providerSlot }),
        ratingCoverage: mode === 'verify-provider-rotation' || scheduledProviders && env.CATALOGUE_HOSTED_IGDB_ROTATION_ENABLED === 'true' });
      if (mode === 'verify-provider-rotation') assert.ok(result.igdb > 0, 'The exact IGDB rating shard yielded no qualified evidence');
      if (!scheduledProviders) return result;
      console.log(JSON.stringify(result));
    } catch (error) {
      if (!scheduledProviders) throw error;
      const reason = error?.code === 'ERR_ASSERTION' ? error.message.split('\n')[0] : 'provider operation failed';
      console.error(`Hosted provider regeneration: ${reason}`);
      process.exitCode = 1;
    }
  }
  if (mode === 'verify-browse' || mode === 'verify-extra-browse' || mode === 'publish-browse' || scheduledBrowse) {
    phase = 'hosted Browse generation';
    const verify = mode.startsWith('verify-');
    assert.ok(verify || env.CATALOGUE_HOSTED_BROWSE_ENABLED === 'true', 'Hosted Browse publication is disabled');
    try {
      const includeExtra = mode === 'verify-extra-browse' || (env.CATALOGUE_HOSTED_EXTRA_BROWSE_ENABLED === 'true' &&
        mode !== 'verify-browse');
      const result = await publishHostedBrowse({ db: catalogue, readFence: readGenerationFence, quota,
        hold: createPublicationWriteBudget(control, quota), apply: !verify,
        providerRatings: env.CATALOGUE_HOSTED_PROVIDER_ENABLED === 'true',
        readOrder: includeExtra ? sort => createBrowseOrderReader(env.CATALOGUE_BROWSE_ORDER_KEY)(sort) : undefined });
      if (!scheduledBrowse) return result;
      console.log(JSON.stringify(result));
    } catch (error) {
      if (!scheduledBrowse) throw error;
      const reason = error?.code === 'ERR_ASSERTION' ? error.message.split('\n')[0] : 'provider operation failed';
      console.error(`Hosted Browse generation: ${reason}`);
      process.exitCode = 1;
    }
  }
  if (mode === "collect-players") {
    phase = "exclusive hosted player collection";
    assert.ok(env.GITHUB_WORKFLOW === "Scheduled maintenance" && env.GITHUB_ACTOR_ID === env.CATALOGUE_EXTERNAL_CRON_ACTOR_ID,
      "Player collection requires the trusted automatic scheduler");
    const fence = unpackConfig(env.CATALOGUE_EDGE_PLAYER_FENCE);
    const ledger = createWithdrawalLedger(control);
    const sql = await openSource(config, env);
    try {
      return await runHostedPlayerObservations({ slot: env.AUTOMATIC_SLOT, expectedFence: fence, catalogue,
        readFence: () => readPlayerWriterFence(sql), hold: createPublicationWriteBudget(control, quota),
        async readVisibility() {
          const [certificate, state] = await Promise.all([cloud.readLedger(), ledger.publicationState()]);
          assert.ok(certificate.generation === certificate.manifestSha256 && certificate.epoch === state.epoch &&
            certificate.pending === 0 && state.pending === 0, "Catalogue visibility changed before player collection");
          return { generation: certificate.generation, epoch: certificate.epoch, pending: 0, denied: state.denied };
        } });
    } finally {
      await sql.end({ timeout: 1 });
    }
  }
  if (mode === "verify-provider-evidence") {
    phase = "read-only provider evidence regeneration";
    const ledger = createWithdrawalLedger(control);
    const [certificate, state, usage] = await Promise.all([cloud.readLedger(), ledger.publicationState(), quota()]);
    assert.ok(certificate.generation && certificate.manifestSha256 === certificate.generation && state.pending === 0 &&
      certificate.pending === 0 && state.epoch === certificate.epoch, "Current visibility certificate is unavailable");
    const cohort = await readSteamActivityCohort(catalogue, state.denied, Date.now());
    const [activity, providers] = await Promise.all([collectSteamActivity(cohort), collectRegenerationEvidence(cohort, { env })]);
    const [checkedCertificate, checkedState] = await Promise.all([cloud.readLedger(), ledger.publicationState()]);
    assert.ok(checkedCertificate.generation === certificate.generation && checkedCertificate.manifestSha256 === certificate.manifestSha256 &&
      checkedCertificate.epoch === certificate.epoch && checkedCertificate.pending === 0, "Certificate changed during provider regeneration");
    assert.deepEqual(checkedState, state, "Visibility changed during provider regeneration");
    assert.ok(activity.successfulApps > 0 && !activity.throttled, "Steam activity cohort did not pass provider readback");
    return { outcome: "provider-evidence-readback", mappedGames: cohort.length, steamRequests: activity.requests,
      successfulApps: activity.successfulApps, observations: activity.observations.length,
      zeroMeasurements: activity.observations.filter(row => row.player_count === 0).length,
      rawgMatches: providers.rawg.length, rawgCandidates: providers.rawgCandidates,
      igdbMatches: providers.igdb.length, igdbCandidates: providers.igdbCandidates,
      accountWrites: usage.rowsWritten, epoch: certificate.epoch };
  }
  if (mode === "verify-config" || mode === "verify-staged") {
    phase = "protected publisher credentials";
    const key = Buffer.from(env.CATALOGUE_PUBLISHER_SIGNING_KEY ?? "", "base64");
    try { publicationSignature("credential-format-check", key); } finally { key.fill(0); }
    phase = "Protected routing readback";
    const vercelToken = await readRoutingCredential(config, env);
    const sql = await openSource(config, env);
    try {
      phase = "protected publisher connection readback";
      const [source, routing, certificate, usage] = await Promise.all([readPublicationSourceControls(sql),
        verifyPublicationRouting(config, vercelToken), cloud.readLedger(), quota()]);
      assert.ok(source.restricted && certificate.generation &&
        certificate.generation === certificate.manifestSha256 && certificate.pending === 0,
      "The protected source controls or visibility certificate did not verify");
      const proof = { routingVersion: routing.routingVersion, accountWrites: usage.rowsWritten, epoch: certificate.epoch };
      if (mode === "verify-config") return { outcome: "protected-read-connections-verified", ...proof };
      phase = "inactive Worker and live sitemap verification";
      const input = env.CATALOGUE_PUBLISHER_STAGED_RELEASE;
      assert.ok(input && input.length <= 1024, "An exact staged release receipt is required");
      const staged = JSON.parse(input);
      assert.ok(staged && Object.keys(staged).length === 7 &&
        /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(staged.workerVersion ?? "") &&
        ["generation", "workerContentEtag", "assetSha256", "sitemapSha256"].every(key => /^[0-9a-f]{64}$/.test(staged[key] ?? "")) &&
        Number.isSafeInteger(staged.expiresAt) && staged.expiresAt > Date.now() &&
        staged.generation === certificate.generation && staged.epoch === certificate.epoch,
      "The inactive renewal receipt differs from the live visibility certificate");
      const incumbent = await cloud.readDeployment();
      assert.notEqual(incumbent, staged.workerVersion, "The supplied Worker version is already active");
      const [, sitemap] = await Promise.all([verifyStagedWorker(cloud, staged, config), checkPublicationSitemap(staged)]);
      const [checkedRouting, checkedWorker, checkedCertificate] = await Promise.all([
        verifyPublicationRouting(config, vercelToken, routing), cloud.readDeployment(), cloud.readLedger(),
      ]);
      assert.ok(sitemap && checkedWorker === incumbent && checkedRouting.origin === routing.origin &&
        checkedCertificate.generation === certificate.generation && checkedCertificate.manifestSha256 === certificate.manifestSha256 &&
        checkedCertificate.epoch === certificate.epoch && checkedCertificate.pending === 0,
      "The live sitemap, routing or visibility certificate drifted during inactive verification");
      return { outcome: "inactive-renewal-verified", workerVersion: staged.workerVersion, ...proof };
    } finally {
      await sql.end({ timeout: 1 });
    }
  }
  phase = "D1 candidate readback";
  const queued = await control.prepare("SELECT candidate_sha256,body,signature FROM hosted_publication_candidate WHERE slot=?").bind(1).first();
  checkHeldBody(env, queued?.body);
  if (mode === 'verify-renewal-readiness') {
    phase = 'read-only renewal reconciliation';
    assert.ok(env.GITHUB_ACTOR_ID === '175027490' && env.GITHUB_EVENT_NAME === 'workflow_dispatch' && !writeToken);
    return readRenewalState(queued,cloud,control,config,env,catalogue);
  }
  if (providerGeneration) {
    phase = "provider static generation intake";
    assert.ok(env.GITHUB_ACTOR_ID === "175027490" && !queued, "Provider intake requires the owner and an empty initial queue");
    const input = env.CATALOGUE_PROVIDER_STATIC_INTENT;
    assert.ok(input && input.length <= 16_384, "Missing protected provider publication intent");
    const intent = JSON.parse(input);
    const base = JSON.parse(env.CATALOGUE_BOOTSTRAP_RENEWAL_INTENT);
    const vercelToken = await readRoutingCredential(config, env);
    const sql = await openSource(config, env);
    try {
      const ledger = createWithdrawalLedger(control);
      const source = await prepareInitialHostedRenewal({ intent: base, config, cloud, ledger, sql, vercelToken });
      const candidate = providerStaticCandidate(intent, source);
      await Promise.all([verifyStagedWorker(cloud, candidate.successor, config),
        verifyProviderStaticReceipt(catalogue, candidate), quota()]);
      const key = Buffer.from(env.CATALOGUE_PUBLISHER_SIGNING_KEY ?? "", "base64");
      try {
        const body = JSON.stringify(candidate);
        const envelope = { body, signature: publicationSignature(body, key) };
        const opened = openHostedPublication(envelope, key);
        if (mode === "verify-provider-generation") return { outcome: "provider-generation-intent-verified", candidateSha256: opened.id };
        await enqueueHostedPublication({ envelope, ...opened, control, cloud, config,
          hold: createPublicationWriteBudget(control, quota), expectedPrevious: null });
      } finally { key.fill(0); }
    } finally { await sql.end({ timeout: 1 }); }
    return run({ ...env, CATALOGUE_PUBLISHER_MODE: "apply" }, false, readBudget);
  }
  if (renewalOnly && allowPreparation && queued && env.CATALOGUE_AUTO_RENEWAL !== "true") {
    return { outcome: "existing-candidate-awaits-qualified-dispatch" };
  }
  const verifyIntent = mode === "verify-renewal-intent";
  if (verifyIntent || (!queued && mode === "apply" && allowPreparation && env.CATALOGUE_BOOTSTRAP_RENEWAL === "true" &&
      env.GITHUB_WORKFLOW === "Scheduled maintenance")) {
    phase = "initial hosted renewal intent";
    assert.ok(!queued, "A signed candidate already occupies the initial renewal queue");
    const raw = env.CATALOGUE_BOOTSTRAP_RENEWAL_INTENT;
    assert.ok(raw && raw.length <= 16_384, "The protected initial renewal intent is missing or too large");
    const intent = JSON.parse(raw);
    const window = initialRenewalWindow(intent);
    if (!verifyIntent && (Date.now() < window.from || Date.now() >= window.until)) return { outcome: "initial-renewal-outside-window" };
    const vercelToken = await readRoutingCredential(config, env);
    const sql = await openSource(config, env);
    try {
      phase = "initial renewal source and route acceptance";
      const ledger = createWithdrawalLedger(control);
      const candidate = await prepareInitialHostedRenewal({ intent, config, cloud, ledger, sql, vercelToken });
      const key = Buffer.from(env.CATALOGUE_PUBLISHER_SIGNING_KEY ?? "", "base64");
      try {
        const body = JSON.stringify(candidate);
        const envelope = { body, signature: publicationSignature(body, key) };
        const opened = openHostedPublication(envelope, key);
        if (verifyIntent) return { outcome: "initial-renewal-intent-verified", routingVersion: candidate.active.routingVersion,
          from: new Date(candidate.from).toISOString(), until: new Date(candidate.until).toISOString(), epoch: candidate.active.epoch };
        phase = "queue the initial signed renewal";
        await enqueueHostedPublication({ envelope, ...opened, control, cloud, config, hold: createPublicationWriteBudget(control, quota),
          expectedPrevious: null });
      } finally {
        key.fill(0);
      }
    } finally {
      await sql.end({ timeout: 1 });
    }
    return run(env, false, readBudget);
  }
  if (!queued) {
    if (mode === "apply") return { outcome: servingActivationPlan ? "serving-cutover-awaits-signed-candidate" : "no-candidate" };
    phase = "Cloudflare deployment, certificate and quota readback";
    const [version, certificate, usage] = await Promise.all([cloud.readDeployment(), cloud.readLedger(), quota()]);
    assert.ok(version && certificate.generation && certificate.generation === certificate.manifestSha256 && certificate.pending === 0,
      "The incumbent deployment or certificate cannot be verified");
    const deployed = await cloud.readVersion(version);
    assert.ok(deployed.resources?.script?.handlers?.includes("fetch"), "Incumbent Worker version is unavailable");
    return { outcome: "provider-readback-verified", workerVersion: version, epoch: certificate.epoch, accountWrites: usage.rowsWritten };
  }
  phase = "signed candidate verification";
  const key = Buffer.from(env.CATALOGUE_PUBLISHER_SIGNING_KEY ?? "", "base64");
  let opened;
  try { opened = openHostedPublication(queued, key); } finally { key.fill(0); }
  const { candidate, id } = opened;
  const { active, successor, kind } = candidate;
  const steamIndexes = readScopedSteamIndexProof(candidate);
  const serving = servingCutoverBinding(candidate);
  if (id === replacementId && mode === 'apply' && (servingActivationPlan || !hostedSchedule)) {
    assert.ok(servingActivationPlan && eligibleHandoff({ candidate: id, slot: env.CATALOGUE_PUBLICATION_SLOT,
      attempt: env.GITHUB_RUN_ATTEMPT, from: candidate.from, until: candidate.until, now: Date.now() }),
    'Sealed handoff requires the sole approved hosted slot');
  }
  if (servingActivationPlan) {
    const raw = env.CATALOGUE_SERVING_ACTIVATION_INTENT ?? '';
    assert.ok(raw.length > 0 && raw.length < 512, 'Automatic serving activation needs its exact protected intent');
    const intent = JSON.parse(raw);
    assert.deepEqual(Object.keys(intent).sort(), ['candidate', 'plan', 'stage']);
    if (!serving || id !== intent.candidate || serving.plan !== servingActivationPlan ||
        serving.plan !== intent.plan || serving.stage !== intent.stage) return { outcome: 'serving-cutover-awaits-exact-signed-candidate' };
  } else if (serving && hostedSchedule) {
    const accepted = await control.prepare(`SELECT 1 AS accepted FROM hosted_publication_transition
      WHERE predecessor=? AND candidate_sha256=? AND target=? AND accepted_utc IS NOT NULL`, 8)
      .bind(active.workerVersion, id, successor.workerVersion).first();
    if (!accepted) return { outcome: 'serving-cutover-awaits-exact-automatic-intent' };
  }
  assert.ok(Object.hasOwn(config, "cloudflareRouting") || config.vercelProjectId?.startsWith("prj_"), "Candidate verification needs a pinned routing identity");
  assert.equal(candidate.source?.projectRef, config.sourceProjectRef, "Candidate belongs to a different source project");
  if (mode === "apply" && Date.now() < candidate.from) return { outcome: "outside-window" };
  if (renewalOnly) {
    const action = await renewalFallbackAction(candidate, id, control);
    if (!action || action === 'prepare' && (!allowPreparation || await cloud.readDeployment() !== successor.workerVersion)) {
      return { outcome: 'renewal-only-outside-window-or-awaits-accepted-release' };
    }
  }
  const ledger = createWithdrawalLedger(control);
  const hold = createPublicationWriteBudget(control, quota);
  phase = "Protected routing readback";
  const vercelToken = await readRoutingCredential(config, env);
  const sql = await openSource(config, env);
  let discoverySql;
  try {
    // After acceptance the protected config is rebound to the accepted
    // successor. Routine reads must not depend on an expired cutover window.
    const restored=!!candidate.servingRollback?.previousBridge;
    if(restored && mode==='apply')assert.ok(heldDispatch(env) && env.CATALOGUE_GATEWAY_ONCE && !hostedSchedule);
    const transitionRouting = Boolean(candidate.plan?.manifest?.withdrawalRoutingHandoff || restored);
    const rebound = transitionRouting && config.cloudflareRouting?.signedOrigin===successor.generation;
    if (rebound) {
      const accepted=await control.prepare(`SELECT 1 AS accepted FROM hosted_publication_transition
        WHERE predecessor=? AND target=? AND candidate_sha256=? AND accepted_utc IS NOT NULL
          AND receipt->>'$.routingVersion'=? AND receipt->>'$.generation'=?`,8)
        .bind(active.workerVersion,successor.workerVersion,id,cloudflareRouteIdentity(config),successor.generation).first();
      assert.ok(accepted?.accepted===1 && await cloud.readDeployment()===successor.workerVersion,
        'Cloudflare routing rebind requires the accepted successor');
    }
    if (heldDispatch(env)) assert.ok(transitionRouting && !rebound, 'Expected the unaccepted withdrawal handoff');
    const handoff = transitionRouting && !rebound;
    // Consume only a separately pinned owner dispatch. Never arm a switch
    // through renewal, a routine schedule or a read-only verification.
    let gateway, reconcileUntil, resumeCertificate=false;
    async function pendingIngress(){
      const route=withdrawalRoute(config,opened,env.CATALOGUE_WITHDRAWAL_ROUTING_SHA256,successor,Date.now());
      const ingress=certificateGrant(candidate,Date.now())
        ? await verifyHeldWithdrawalIngress(route.config,readToken,route.pins,config.cloudflareWithdrawal.applicationBuild)
        : await verifyPairIngress(route.config,readToken,route.pins,config.cloudflareWithdrawal.applicationBuild,candidate,Date.now());
      if(route.config.cloudflareRouting.clientAssets){
        const pin=route.config.cloudflareRouting.clientAssets;
        if(hasPairAuthority(env)) await env.verifyDirect(pin);
        else {
          assert.ok(resumeCertificate && config.cloudflareRouting.clientAssets===pin);
          await verifyRetainedDelivery(config.cloudflareWithdrawal.applicationBuild,pin);
        }
      }
      return ingress;
    }
    if (handoff && mode === 'apply' && env.CATALOGUE_GATEWAY_ONCE) {
      assert.ok(!hostedSchedule && (hasPairAuthority(env) || env.GITHUB_ACTOR_ID === '175027490' &&
        env.GITHUB_EVENT_NAME === 'workflow_dispatch') && env.GITHUB_RUN_ATTEMPT === '1' &&
        env.GITHUB_REF === 'refs/heads/main' && env.CATALOGUE_GATEWAY_ONCE.length < 512,
      'Gateway activation requires the protected owner dispatch');
      if(recoveryDispatch(env)){
        phase='Protected forward recovery';
        checkHeldBody(env,queued.body);
        return await runForwardDispatch(env,{control,catalogue,cloud,sql,config,hold,readToken,
          candidateId:id,routePin:env.CATALOGUE_WITHDRAWAL_ROUTING_SHA256});
      }
      assert.ok(!config.cloudflareWithdrawal?.acceptedShells && !config.cloudflareWithdrawal?.acceptedOrigins, 'Renewed pages require an already accepted handoff');
      const { priorDeploymentId, from, until, pin, reconcileDeployment } = JSON.parse(env.CATALOGUE_GATEWAY_ONCE);
      const routePin = env.CATALOGUE_WITHDRAWAL_ROUTING_SHA256;
      const certificateOnly=until>candidate.until;
      if(certificateOnly){
        assert.ok(!hasPairAuthority(env) && reconcileDeployment && restored && candidate.predecessorPages);
        bindCertificateGrant(opened,heldDispatch(env),JSON.parse(env.CATALOGUE_GATEWAY_ONCE),Date.now());
      }
      const approval = buildGatewayApproval(opened, config, routePin, priorDeploymentId,
        certificateOnly?candidate.from:from,certificateOnly?candidate.until:until);
      assert.ok(migrationDigest(approval) === pin && from <= Date.now() && Date.now() < until,
        'Gateway approval differs from the signed deployment or window');
      // Before reserving a transition or moving the catalogue, ensure
      // primary and recovery pages cover the entire approved switch.
      const reconciling = reconcileDeployment !== undefined;
      if (reconciling) {
        assert.equal(heldDispatch(env)?.reconcileDeployment, reconcileDeployment);
        reconcileUntil = until;
        const guard=JSON.parse(env.CATALOGUE_GATEWAY_ONCE);
        if(Object.hasOwn(guard,'resumeCertificate')){
          assert.ok(guard.resumeCertificate===true && heldDispatch(env)?.resumeCertificate===true &&
            restored && candidate.predecessorPages && !hasPairAuthority(env) && env.CATALOGUE_PAIR_STORAGE_KEY);
          resumeCertificate=true;
          await pendingIngress();
        }else {
          if (certificateOnly) {
            assert.ok(certificateGrant(candidate,Date.now())?.acknowledgeOnly && env.CATALOGUE_PAIR_STORAGE_KEY);
            const route=withdrawalRoute(config,opened,routePin,successor,Date.now());
            const pin=route.config.cloudflareRouting.clientAssets;
            assert.ok(pin && config.cloudflareRouting.clientAssets===pin);
            await verifyRetainedDelivery(config.cloudflareWithdrawal.applicationBuild,pin);
          }
          await publicationRoute(config, opened, env, successor, vercelToken);
        }
      }
      const incumbent=withdrawalRoute(config,opened,routePin,reconciling ? successor : candidate.active,Date.now());
      const standby = restored ? candidate.servingRollback.release : candidate.scopedWithdrawalRecovery;
      const staged = reconciling ? [standby] : [successor,standby];
      for(const release of staged){
        const target=withdrawalRoute(config,opened,routePin,release,Date.now());
        await inspectStagedGateway(target.config,incumbent.config,readToken,fetch,until);
      }
      assert.ok(Date.now()<until,'Activation window closed during routing readback');
      gateway = () => switchWithdrawalGateway({ opened, config, routePin, approval, approvalPin: pin,
        control, hold, cloud, readToken, reconcileDeployment, resumeCertificate,
        writeToken: reconciling ? undefined : env.CATALOGUE_PUBLISHER_WORKER_WRITE_TOKEN?.trim() });
    }
    async function activateGateway(release) {
      if (gateway && release === successor) {
        await gateway();
        gateway = undefined;
      }
    }
    const routing = (release, held=false) => handoff
      ? publicationRoute(config,opened,env,release,vercelToken,held)
      : verifyPublicationRouting(config,vercelToken,release);
    async function checkRoutes(release, check, held=false) {
      const before = await routing(release,held);
      const routeConfig=handoff ? withdrawalRoute(config,opened,env.CATALOGUE_WITHDRAWAL_ROUTING_SHA256,release,Date.now()).config : config;
      // The rollback carries the incumbent bytes under its own certificate.
      const rollback = serving && release.generation === candidate.servingRollback.release.generation;
      let canaries = rollback ? { ...candidate.canaries, changedDocuments: undefined } : candidate.canaries;
      let runtimeHashes;
      if (candidate.servingRollback?.previousBridge && release.generation === successor.generation) {
        // A replacement frozen catalogue can regenerate documents from the predecessor.
        // Use the complete inventory bound by the signed replacement, including the
        // exact bytes of these same canary paths.
        const checkpointKey = Buffer.from(env.CATALOGUE_PUBLISHER_SIGNING_KEY ?? "", "base64");
        try {
          const { checkpoint } = await verifyStaticCheckpointIntake(control, successor.assetSha256,
            checkpointKey, candidate.plan.manifest.servingStaticCheckpointSha256);
          const changedDocuments = Object.fromEntries(Object.keys(canaries.changedDocuments ?? {}).map(path => {
            const digest = checkpoint.hashes[path.slice(1) + ".html"];
            assert.match(digest ?? "", /^[a-f0-9]{64}$/, "Missing frozen canary document in signed inventory");
            return [path, digest];
          }));
          canaries = { ...canaries, changedDocuments };
          if (routeConfig.cloudflareRouting?.clientAssets) runtimeHashes = checkpoint.hashes;
        } finally { checkpointKey.fill(0); }
      }
      const result = await check(publicationCanaries(routeConfig, before, canaries, fetch,
        { runtimeHashes, maxChangedDocuments: steamIndexes?.ids.length ?? 3 }));
      assert.deepEqual(await routing(release,held), before, "Production routing changed during publication canaries");
      return result;
    }
    function publishCurrentBrowse() {
      phase = "certified Browse refresh";
      return publishHostedBrowse({ db: catalogue, readFence: readGenerationFence, quota, hold, apply: true,
        stage: label => { phase = 'certified Browse / ' + label; },
        providerRatings: env.CATALOGUE_HOSTED_PROVIDER_ENABLED === 'true',
        readOrder: env.CATALOGUE_HOSTED_EXTRA_BROWSE_ENABLED === 'true'
          ? sort => createBrowseOrderReader(env.CATALOGUE_BROWSE_ORDER_KEY)(sort) : undefined });
    }
    async function publicRead(path, headers) {
      const response = await fetch('https://www.verdict.games' + path, {
        cache: 'no-store', redirect: 'manual', signal: AbortSignal.timeout(6500), headers,
      });
      if (response.ok && (!headers || response.headers.get('x-verdict-projection-admission') === 'reserved')) {
        return response.json();
      }
      await response.body?.cancel();
      return null;
    }
    const metadataRefresh = candidate.plan?.manifest.providerMetadata?.refresh;
    const metadataPair = metadataRefresh?.kind === 'steam-metadata-pair' ? metadataEntries(metadataRefresh) : null;
    const ratingRefresh = env.CATALOGUE_HOSTED_BROWSE_ENABLED === 'true' ? candidate.plan?.manifest.providerRefresh?.receipt : null;
    const metadataPatch = metadataRefresh?.patch;
    const compareTarget = ratingRefresh
      ? { slug: ratingRefresh.slug, gameId: ratingRefresh.gameId }
      : metadataPair
        ? { slug: metadataPair[0].slug, gameId: metadataPair[0].id, peer: metadataPair[1].slug, peerId: metadataPair[1].id }
        : (metadataPatch?.cover_image || metadataPatch?.steam_review_summary)
        ? { slug: metadataRefresh.slug, gameId: metadataRefresh.id } : null;
    const protectedProjection = compareTarget && mode === 'apply' && env.CATALOGUE_PUBLICATION_PROJECTION_PROOF
      ? createPublicationProjectionReservation(env.CATALOGUE_PUBLICATION_PROJECTION_ORIGIN, env.CATALOGUE_PUBLICATION_PROJECTION_PROOF,
        id, { ...compareTarget, active: active.generation, successor: successor.generation })
      : null;
    const projectionHeaders = certificate => protectedProjection ? {
      Authorization: 'Bearer ' + env.CATALOGUE_PUBLICATION_PROJECTION_PROOF,
      'X-Verdict-Publication-Projection': [id, active.generation, successor.generation, certificate,
        ...(metadataPair?.flatMap(entry => [entry.slug, entry.id]) ?? [])].join('.'),
    } : undefined;
    const matchesSteamPairEntry = (game, entry) => game?.id === entry.id && game.slug === entry.slug && game.steamAppId === entry.providerId &&
      (!entry.patch.cover_image || game.coverImage === entry.patch.cover_image) &&
      (!entry.patch.steam_review_summary || (game.steamReviewSummary &&
        migrationDigest(game.steamReviewSummary) === migrationDigest(entry.patch.steam_review_summary)));
    async function verifyComparisonFields(generation) {
      if (!compareTarget) return true;
      const game = await readCertifiedComparison({ ...compareTarget, certificate: generation, headers: projectionHeaders(generation) });
      if (!game) return false;
      if (metadataPair) return Array.isArray(game) && metadataPair.every((entry, index) => matchesSteamPairEntry(game[index], entry));
      if (ratingRefresh) return game.igdbRating === ratingRefresh.after && game.criticScore === ratingRefresh.after;
      return (!metadataPatch.cover_image || game.coverImage === metadataPatch.cover_image) &&
        (!metadataPatch.steam_review_summary || (game.steamReviewSummary &&
          migrationDigest(game.steamReviewSummary) === migrationDigest(metadataPatch.steam_review_summary)));
    }
    async function requireServingFence({ rollback = false } = {}) {
      const [worker, state] = await Promise.all([cloud.readDeployment(), cloud.readLedger(), routing(active)]);
      assert.ok((worker === successor.workerVersion || rollback && worker === candidate.servingRollback.release.workerVersion) &&
        (candidate.predecessorPages ? matchesPublicationPredecessor(state,candidate) : matchesServingSuspension(state, candidate)), 'Serving cutover lost its suspended certificate or staged Worker fence');
    }
    const evidence = {
      async verifyPendingPair(value){
        assert.ok(resumeCertificate && value===candidate && gateway && serving && !steamIndexes);
        const [source,state]=await Promise.all([verifyPublicationSource(value,sql,control),ledger.publicationState(),
          verifyStagedWorker(cloud,successor,config),verifyStagedWorker(cloud,value.servingRollback.release,config)]);
        assert.ok(source.controlsSha256===successor.sourceControlsSha256 &&
          source.projectionSha256===successor.projectionSha256 && state.epoch===successor.epoch && state.pending===0);
        assert.deepEqual([...state.denied].sort(),[...value.denied].sort());
        await this.verifyAcceptedSource(value);
        await activateGateway(successor);
        assert.ok(Date.now()-source.checkedAt>=0 && Date.now()-source.checkedAt<=sourceMaxMs);
      },
      async reserveServing(value) {
        const binding = await verifyServingCutoverReceipt(catalogue, control, value);
        assert.equal(await readServingCutoverState(catalogue, binding), servingInitialState(value), 'Serving cutover must begin with the incumbent tables');
        assert.equal(env.CATALOGUE_HOSTED_BROWSE_ENABLED, 'true', 'The serving cutover needs protected Browse publication');
        const checkpointKey = Buffer.from(env.CATALOGUE_PUBLISHER_SIGNING_KEY ?? '', 'base64');
        try {
          await Promise.all([verifyStagedWorker(cloud, value.servingRollback.release, config),
            verifyStaticCheckpointIntake(control, successor.assetSha256, checkpointKey, value.plan.manifest.servingStaticCheckpointSha256)]);
        } finally { checkpointKey.fill(0); }
        return reserveServingCutover(binding, hold);
      },
      async switchLiveGateway(value) {
        assert.ok(value===candidate && gateway && value.predecessorPages && Date.now()<value.until);
        await requireServingFence();
        await activateGateway(successor);
        await pendingIngress();
        const [live,fence]=await Promise.all([cloud.readDeployment(),cloud.readLedger()]);
        assert.ok(live===successor.workerVersion && matchesPublicationPredecessor(fence,value) && Date.now()<value.until);
      },
      async suspendServing(value) {
        await suspendServingCertificate(control, value);
        await requireServingFence();
      },
      async archiveServingSuspension(value, release) {
        await archiveServingSuspension(control, value, release, hold);
      },
      async activateServing(value, permit) {
        const binding = await verifyServingCutoverReceipt(catalogue, control, value);
        assert.ok(Date.now() < value.until, 'Signed serving cutover window expired');
        if (value.servingRollback.tableGeneration) {
          assert.equal(await readServingCutoverState(catalogue, binding), 'active');
          return requireServingFence();
        }
        const bounded = { ...permit, deadline: Math.min(permit.deadline, value.until) };
        return switchServingCutover(catalogue, binding, 'activate', bounded, { async admit() {
          await requireServingFence();
          assert.ok(Date.now() < value.until, 'Signed serving cutover window expired during admission');
        } });
      },
      async verifyServingForActivation(value) {
        const binding = await verifyServingCutoverReceipt(catalogue, control, value);
        assert.equal(await readServingCutoverState(catalogue, binding), 'active', 'The exact serving swap did not complete');
        await requireServingFence();
      },
      async verifyServingRollback(value) {
        const { release } = value.servingRollback;
        const source = { ...value.source, projectionSha256: release.projectionSha256, controlsSha256: release.sourceControlsSha256 };
        const rollback = { ...value, kind: 'renewal', active: release, successor: release, source };
        const [, , state] = await Promise.all([verifyStagedWorker(cloud, release, config),
          verifyPublicationSource(rollback, sql, control), ledger.publicationState(), requireServingFence({ rollback: true })]);
        assert.ok(state.epoch === release.epoch && state.pending === 0 &&
          migrationDigest([...state.denied].sort()) === migrationDigest([...value.denied].sort()),
        'The signed rollback visibility changed');
      },
      async rollbackServing(value, initialPermit) {
        const binding = servingCutoverBinding(value);
        if (value.servingRollback.tableGeneration) {
          await verifyServingCutoverReceipt(catalogue, control, value);
          assert.equal(await readServingCutoverState(catalogue, binding), 'active');
          return requireServingFence({ rollback: true });
        }
        if (await readServingCutoverState(catalogue, binding) === 'rolled-back') return;
        const permit = initialPermit ?? await reserveServingCutover(binding, hold, { recovery: true });
        assert.ok(permit, 'Serving rollback needs fresh D1 write admission');
        const bounded = { ...permit, deadline: Math.min(permit.deadline, value.servingRollback.release.expiresAt) };
        return switchServingCutover(catalogue, binding, 'rollback', bounded,
          { admit: () => requireServingFence({ rollback: true }) });
      },
      async verifyServingRollbackProduction(release) {
        if (!await this.verifyProduction(release, { publishProvider: false })) return false;
        const browse = await publishCurrentBrowse();
        return Boolean(browse.generation);
      },
      async verifyServingRestored(value, reversed = false) {
        const binding = servingCutoverBinding(value);
        assert.equal(await readServingCutoverState(catalogue, binding), reversed && !value.servingRollback.tableGeneration ? 'rolled-back' : servingInitialState(value),
          'The incumbent serving tables were not restored');
      },
      async read() {
        const [current, source, staged, routes, state] = await Promise.all([
          cloud.readLedger(), verifyPublicationSource(candidate, sql, control), verifyStagedWorker(cloud, successor, config),
          checkRoutes(active, async probes => {
            const [withdrawalPathsPassed, canonicalReadsPassed] = await Promise.all([
              probes.checkDenials(), kind === "renewal" ? probes.checkVisible(active) : null,
            ]);
            return { withdrawalPathsPassed, canonicalReadsPassed };
          }, true), ledger.publicationState(),
        ]);
        assert.deepEqual([...state.denied].sort(), [...candidate.denied].sort(), "Live deny inventory differs from signed candidate");
        assert.ok(state.epoch === current.epoch && state.pending === 0, "Visibility changed during preflight");
        return { ledger: current, source, staged, ingress: {
          checkedAt: Date.now(), routingVersion: active.routingVersion, ...routes,
        } };
      },
      async verifyGeneration(_candidate, proofs, { beforeClaim = false } = {}) {
        const now = Date.now();
        assert.ok(Object.values(proofs).every(item => item.checkedAt <= now && now - item.checkedAt <= sourceMaxMs),
          "Generation preflight evidence is stale or future-dated");
        assert.ok(proofs.ledger.epoch === successor.epoch, "Generation visibility epoch changed");
        assert.ok(matchesPublicationPredecessor(proofs.ledger, candidate) ||
          serving && !beforeClaim && matchesServingSuspension(proofs.ledger, candidate),
          "Generation predecessor or suspension does not match");
        assert.ok(proofs.source.projectionSha256 === successor.projectionSha256, "Generation source projection changed");
        assert.ok(proofs.staged.workerVersion === successor.workerVersion, "Staged Worker version changed");
        assert.ok(proofs.ingress.routingVersion === successor.routingVersion, "Generation routing version changed");
        assert.ok(proofs.ingress.withdrawalPathsPassed === true, "Generation withdrawal probes failed");
        const { manifest } = candidate.plan;
        const state = await ledger.publicationState();
        assert.ok(state.epoch === successor.epoch && state.pending === 0, "Live D1 visibility changed");
        await verifyPublicationSourceSettlement(control, candidate);

        async function checkComparison() {
          if (!compareTarget || mode !== 'apply') return;
          const precheckQualified = beforeClaim && protectedProjection &&
            env.CATALOGUE_HOSTED_PROJECTION_PRECHECK_ENABLED !== 'true' &&
            await readPublicationProjectionCapacity(env.CATALOGUE_PUBLICATION_PROJECTION_ORIGIN,
              env.CATALOGUE_PUBLICATION_PROJECTION_PROOF).catch(() => false);
          const booked = protectedProjection && await protectedProjection();
          if (booked === 'daily-limit' && hostedSchedule && beforeClaim) return booked;
          assert.equal(booked, true, 'Protected projection reservation is unavailable before promotion');
          const projected = await readCertifiedComparison({ ...compareTarget, certificate: active.generation,
            headers: projectionHeaders(active.generation) });
          assert.ok(projected, 'Certified comparison admission is unavailable before promotion');
          if (precheckQualified) console.log(JSON.stringify({ outcome: 'projection-precheck-qualified', generation: successor.generation }));
        }
        if (manifest.providerRefresh) {
          await verifyProviderStaticReceipt(catalogue, candidate);
          return checkComparison();
        }
        if (manifest.providerMetadata) {
          discoverySql ??= await openDiscoverySource(config, env, true);
          await verifyMetadataReceipt(catalogue, discoverySql, candidate);
          return checkComparison();
        }
        if (manifest.discovery) {
          verifyDiscoveryPlan(candidate);
          return;
        }
        if (steamIndexes) {
          if (mode === 'apply' && manifest.steamScoreCorrection.purpose === 'successor' && !beforeClaim) {
            // The apply batch rechecks these exact rows in the same D1
            // transaction before changing any serving table.
            return;
          }
          if (beforeClaim && readBudget.remaining() < 1_075_000) throw new D1ReadBudgetError('Steam activation needs a complete read reservation');
          const before = manifest.steamScoreCorrection.purpose === 'successor' &&
            await scopedSteamIndexesMatch(catalogue, steamIndexes.patch, false);
          assert.ok(before || await scopedSteamIndexesMatch(catalogue, steamIndexes.patch, true),
            'Live D1 does not match the exact reviewed Steam precondition or postcondition');
          return;
        }
        if (manifest.incumbentWithdrawal) {
          await verifyScopedWithdrawalReceipt(catalogue, control, candidate);
          return;
        }
        if (serving) {
          const binding = await verifyServingCutoverReceipt(catalogue, control, candidate);
          const state = await readServingCutoverState(catalogue, binding);
          assert.ok(!beforeClaim || state === servingInitialState(candidate), 'The serving stage has already moved');
          return;
        }
        const row = await catalogue.prepare("SELECT receipt FROM dirty_publication_receipt WHERE slot=?").bind(1).first();
        const data = JSON.parse(row?.receipt ?? "null");
        assert.ok(data?.projectionDigest === successor.projectionSha256 && data.visibleIdentitySha256 === manifest.visibleIdentitySha256 &&
          migrationDigest(data) === manifest.artifacts.d1 && state.epoch === successor.epoch && state.pending === 0,
        "Live D1 artifact does not match the certified generation");
      },
      async verifyActivation(value, preflight) {
        const [live, source, fence, state, route] = await Promise.all([
          cloud.readDeployment(), verifyPublicationSource(value, sql, control), cloud.readLedger(), ledger.publicationState(), routing(active,true),
        ]);
        const now = Date.now();
        assert.ok(live === successor.workerVersion && source.controlsSha256 === successor.sourceControlsSha256 &&
          source.projectionSha256 === successor.projectionSha256 && route.routingVersion === preflight.ingress.routingVersion &&
          (matchesPublicationPredecessor(fence, value) || serving && matchesServingSuspension(fence, value)) &&
          state.epoch === successor.epoch && state.pending === 0 &&
          migrationDigest([...state.denied].sort()) === migrationDigest([...value.denied].sort()) &&
          Object.values(preflight).every(item => item.checkedAt <= now && now - item.checkedAt <= sourceMaxMs),
        'Publication activation fence or source changed after promotion');
        if (steamIndexes) {
          if (value.plan.manifest.steamScoreCorrection.purpose === 'successor') {
            assert.equal(mode, 'apply', 'Only the protected apply mode can perform scoped Steam index writes');
            await applyScopedSteamIndexes({ db: catalogue, ...steamIndexes, hold, async admit() {
              const [deployment, visibility] = await Promise.all([cloud.readDeployment(), cloud.readLedger()]);
              assert.ok(deployment === successor.workerVersion && Date.now() < value.until &&
                matchesPublicationPredecessor(visibility, value), 'Steam index write lost the guarded activation fence');
              await verifyPublicationSourceSettlement(control, value);
            } });
          } else {
            assert.ok(await scopedSteamIndexesMatch(catalogue, steamIndexes.patch, true),
              'The corrected D1 scope did not independently read back');
          }
        }
        if (value.plan.manifest.incumbentWithdrawal) await verifyScopedWithdrawalReceipt(catalogue, control, value);
      },
      async verifyRecovery(release, { inactive = false } = {}) {
        const proof = { ...candidate, kind: 'renewal', from: Date.now(), active: release, successor: release };
        const route = await routing();
        const probes = publicationCanaries(config, route, { ...candidate.canaries, changedDocuments: {}, runtime: false });
        const [source, , state, denials, visible, sitemap] = await Promise.all([
          verifyPublicationSource(proof, sql, control), verifyStagedWorker(cloud, release, config), ledger.publicationState(),
          probes.checkDenials(), inactive ? true : probes.checkVisible(release), inactive ? true : probes.checkSitemap(release),
        ]);
        assert.deepEqual(await routing(), route, 'Production routing changed during recovery');
        assert.ok(source.restrictionsActive && state.epoch === release.epoch && state.pending === 0 && denials && visible && sitemap &&
          migrationDigest([...state.denied].sort()) === migrationDigest([...candidate.denied].sort()),
        'Recovery source, visibility or incumbent public readback differs');
        return { controlsSha256: source.controlsSha256, projectionSha256: source.projectionSha256, checkedAt: source.checkedAt };
      },
      async verifyAcceptedSource(value) {
        const source = await verifyPublicationSource(value, sql, control);
        assert.equal(source.controlsSha256, successor.sourceControlsSha256, 'Acknowledgement source controls changed');
        if (value.plan?.manifest?.incumbentWithdrawal) await verifyScopedWithdrawalReceipt(catalogue, control, value);
        if (serving) {
          const binding = await verifyServingCutoverReceipt(catalogue, control, value);
          assert.equal(await readServingCutoverState(catalogue, binding), 'active', 'Accepted serving tables differ from the signed receipt');
        }
      },
      async confirmedRoute(release) {
        assert.ok(handoff && release===successor, 'Expected exact withdrawal successor');
        return (await routing(release)).routingVersion;
      },
      async verifyLiveSuccessor(release) {
        await activateGateway(release);
        // The exact signed Worker and certificate are already active under a
        // durable claim. Verify the currently served route deployment in full
        // before acknowledging it. The signature and promotion pin stay intact.
        const { routingVersion } = await routing(handoff ? release : undefined);
        const current = handoff ? release : { ...release, routingVersion };
        if (!await this.verifyProduction(current)) return null;
        await routing(current);
        return routingVersion;
      },
      async verifyProduction(release, { publishProvider = true } = {}) {
        await activateGateway(release);
        const matches = state => state.epoch === release.epoch && state.generation === release.generation &&
          state.manifestSha256 === release.generation && state.pending === 0;
        async function read() {
          try {
            const [[visible, denials, sitemap], state] = await Promise.all([
              checkRoutes(release, probes => Promise.all([
                probes.checkVisible(release), probes.checkDenials(), probes.checkSitemap(release),
              ])), cloud.readLedger(),
            ]);
            if (!denials || !matches(state)) return 'unsafe';
            return visible && sitemap ? 'accepted' : 'settling';
          } catch (error) {
            if (error?.name === 'TimeoutError' || error?.name === 'AbortError') return 'settling';
            throw error;
          }
        }
        const deadline=certificateGrant(candidate,Date.now())?.until??candidate.until;
        const accepted = mode === 'apply' && kind === 'generation' && publishProvider && release.generation === successor.generation &&
            Date.now() < deadline
          ? await waitForPublicationReadback({ read, deadline, async ownsRelease() {
            const [deployed, state] = await Promise.all([cloud.readDeployment(), cloud.readLedger()]);
            return deployed === release.workerVersion && matches(state);
          } }) : await read() === 'accepted';
        // The write transaction and its independent readback already verified
        // the Steam index bytes before the visibility certificate activated.
        if (accepted && publishProvider && serving && release.generation === successor.generation) {
          const browse = await publishCurrentBrowse();
          if (!browse.generation) return false;
          phase = "post-Browse publication checks";
        }
        if (accepted && publishProvider && protectedProjection && await protectedProjection(metadataPair ? 3 : 2) !== true) return false;
        if (accepted && publishProvider && kind === "generation" && candidate.plan.manifest.providerRefresh) {
          await applyProviderStaticRating(catalogue, candidate, hold);
          if (env.CATALOGUE_HOSTED_BROWSE_ENABLED === 'true') {
            const { receipt } = candidate.plan.manifest.providerRefresh;
            const browse = await publishCurrentBrowse();
            const [detail, compared] = await Promise.all([
              publicRead('/api/games/' + receipt.slug + '?release=' + release.generation, projectionHeaders(release.generation)),
              verifyComparisonFields(release.generation),
            ]);
            const data = detail?.data;
            if (!browse.generation || data?.id !== receipt.gameId ||
                data.igdbRating !== receipt.after || data.criticScore !== receipt.after || !compared) return false;
          }
          const after = await cloud.readLedger();
          return matches(after);
        }
        if (accepted && publishProvider && kind === 'generation' && candidate.plan.manifest.providerMetadata) {
          const { refresh } = candidate.plan.manifest.providerMetadata;
          discoverySql ??= await openDiscoverySource(config, env, true);
          await applyMetadataReceipt(catalogue, discoverySql, candidate, hold);
          const browse = await publishCurrentBrowse();
          if (metadataPair) {
            const generation = release.generation;
            const [compared, detail] = await Promise.all([verifyComparisonFields(generation), Promise.all(metadataPair.map(entry =>
              publicRead('/api/games/' + entry.slug + '?release=' + generation, projectionHeaders(generation))))]);
            const covers = await Promise.all(metadataPair.map(async (entry, index) => {
              if (!entry.patch.cover_image) return true;
              const title = detail[index]?.data?.title;
              if (!title) return false;
              const reply = await publicRead('/api/search?' + new URLSearchParams({ q: title, release: generation }));
              return reply?.data?.items?.some(game => game.id === entry.id && game.slug === entry.slug &&
                game.coverImage === entry.patch.cover_image);
            }));
            const state = await cloud.readLedger();
            return Boolean(browse.generation && compared && matches(state) && covers.every(Boolean) &&
              metadataPair.every((entry, index) => matchesSteamPairEntry(detail[index]?.data, entry)));
          }
          const { patch } = refresh;
          const [state, read, compared, priceResults, platformResults] = await Promise.all([cloud.readLedger(),
            publicRead('/api/games/' + refresh.slug + '?release=' + release.generation, projectionHeaders(release.generation)),
            verifyComparisonFields(release.generation),
            Promise.all((patch.monetization ? [patch.monetization, patch.monetization === 'Paid' ? 'Free' : 'Paid'] : []).map(monetization =>
              publicRead('/api/search?' + new URLSearchParams({ q: refresh.slug.replaceAll('-', ' '), monetization, release: release.generation })))),
            Promise.all((patch.platforms ? [patch.platforms.includes('macOS') ? 'macOS' : 'PC', patch.platforms.includes('macOS') ? 'Linux' : 'macOS'] : [])
              .map(platform => publicRead('/api/search?' + new URLSearchParams({ q: refresh.slug.replaceAll('-', ' '), platform, release: release.generation }))))]);
          const [eligible, ineligible] = priceResults;
          const [platformIncluded, platformExcluded] = platformResults;
          const detail = read?.data;
          const checks = {
            browse: Boolean(browse.generation), certificate: matches(state), game: detail?.id === refresh.id, compared,
            releaseDate: !patch.release_date || detail?.releaseDate === patch.release_date,
            cover: !patch.cover_image || detail?.coverImage === patch.cover_image,
            releaseStatus: !patch.release_status || detail?.releaseStatus === patch.release_status,
            header: !patch.header_image || detail?.headerImage === patch.header_image,
            description: !patch.description || detail?.description === patch.description,
            platforms: !patch.platforms || migrationDigest(detail?.platforms ?? []) === migrationDigest(patch.platforms),
            platformSearch: !patch.platforms || (Array.isArray(platformIncluded?.data?.items) && Array.isArray(platformExcluded?.data?.items) &&
              platformIncluded.data.items.some(item => item.id === refresh.id) && !platformExcluded.data.items.some(item => item.id === refresh.id)),
            monetization: !patch.monetization || detail?.monetization === patch.monetization,
            priceSearch: !patch.monetization || (Array.isArray(eligible?.data?.items) && Array.isArray(ineligible?.data?.items) &&
              eligible.data.items.some(item => item.id === refresh.id && item.monetization === patch.monetization) &&
              !ineligible.data.items.some(item => item.id === refresh.id)),
            freeEntitlement: typeof patch.is_free !== 'boolean' || detail?.isFree === patch.is_free,
            steamIdentity: patch.steam_app_id !== null || !detail?.steamAppId && !detail?.steamUrl,
            igdbIdentity: patch.igdb_url !== null || !detail?.igdbUrl && !detail?.igdbRating,
            steamReviews: !patch.steam_review_summary || detail?.steamReviewSummary &&
              migrationDigest(detail.steamReviewSummary) === migrationDigest(patch.steam_review_summary),
            screenshots: !patch.screenshots || Boolean(detail?.screenshots &&
              migrationDigest(detail.screenshots) === migrationDigest(patch.screenshots)),
          };
          const mismatches = Object.keys(checks).filter(field => !checks[field]);
          if (mismatches.length) console.warn(JSON.stringify({ outcome: 'metadata-public-readback-deferred', mismatches }));
          return mismatches.length === 0;
        }
        if (accepted && publishProvider && kind === 'generation' && candidate.plan.manifest.discovery) {
          const discovery = verifyDiscoveryPlan(candidate);
          discoverySql ??= await openDiscoverySource(config, env);
          await acceptDiscoverySource(discoverySql, candidate);
          await publishDiscoveryIndexes({ db: catalogue, planned: discovery.indexes, generation: release.generation, hold, async readVisibility() {
            return { ...await readGenerationFence(), pending: 0 };
          } });
          const browse = await publishCurrentBrowse();
          assert.ok(browse.generation, 'The discovery Browse generation did not verify');
          const search = new URLSearchParams({ q: discovery.indexes.game[2], sort: 'relevance' });
          const [detail, lookup] = await Promise.all([publicRead('/api/games/' + discovery.slug + '?release=' + release.generation),
            publicRead('/api/search?' + search)]);
          const exact = item => item?.id === discovery.gameId && item.slug === discovery.slug;
          return exact(detail?.data) && lookup?.data?.items?.some(exact) === true;
        }
        return accepted;
      },
      canRestoreWorker: release => checkRoutes(release, probes => probes.checkDenials()),
    };
    async function enqueue(draft, expectedPrevious) {
      await routing(draft.active);
      const body = JSON.stringify(draft);
      const signingKey = Buffer.from(env.CATALOGUE_PUBLISHER_SIGNING_KEY ?? "", "base64");
      try {
        const envelope = { body, signature: publicationSignature(body, signingKey) };
        return await enqueueHostedPublication({ envelope, ...openHostedPublication(envelope, signingKey),
          control, cloud, hold, config, expectedPrevious });
      } finally { signingKey.fill(0); }
    }
    async function verifyAcceptedRelease(proof, release, { pinRouting = false } = {}) {
      const { routingVersion } = await routing((pinRouting && !rebound) || handoff ? release : undefined);
      const [source, , production, state] = await Promise.all([
        verifyPublicationSource(proof, sql, control), verifyStagedWorker(cloud, release, config),
        evidence.verifyProduction(handoff ? release : { ...release, routingVersion }, { publishProvider: false }), ledger.publicationState(),
      ]);
      assert.ok(source.restrictionsActive && production && state.pending === 0 &&
        state.epoch === release.epoch && migrationDigest([...state.denied].sort()) === migrationDigest([...proof.denied].sort()),
      "The accepted catalogue or withdrawal fence changed before preparation");
      return routingVersion;
    }
    // Validate and seal before any traffic switch. Only the atomic
    // acknowledgement writes this encrypted continuation to the journal.
    let pairedRoutes;
    if(restored && candidate.predecessorPages && handoff && mode==='apply' && env.CATALOGUE_PAIR_STORAGE_KEY){
      const held=unpackConfig(env.CATALOGUE_PRIVATE_ROUTE);
      const staged=unpackConfig(env.CATALOGUE_STAGED_ROUTES);
      pairedRoutes=sealAcceptedRoutes({opened:{candidate,id},held,staged,routePin:env.CATALOGUE_WITHDRAWAL_ROUTING_SHA256,
        key:env.CATALOGUE_PAIR_STORAGE_KEY,receipt:{outcome:'accepted',generation:successor.generation,
          workerVersion:successor.workerVersion,routingVersion:routeIdentityForSeal({...held,cloudflareRouting:staged.successor})}});
    }
    const transition = { candidate, id, pairedRoutes, envelope: queued, control, catalogue, ledger, hold, cloud, evidence,
      stage: name => { phase = name; } };
    async function executeTransition(options = {}) {
      checkHeldBody(env, queued.body);
      const result = await runHostedPublication({ ...transition, ...options });
      if (!serving || mode !== 'apply' || !['accepted', 'reconciled', 'already-accepted'].includes(result.outcome)) return result;
      await verifyAcceptedRelease({ ...candidate, kind: 'renewal', from: Date.now(), active: successor }, successor, { pinRouting: true });
      const checkpointKey = Buffer.from(env.CATALOGUE_PUBLISHER_SIGNING_KEY ?? '', 'base64');
      try {
        const checkpoint = await acceptStaticCheckpoint(control, successor.assetSha256, checkpointKey,
          candidate.plan.manifest.servingStaticCheckpointSha256, hold);
        return { ...result, staticCheckpoint: checkpoint.outcome, acceptedGeneration: successor.generation };
      } finally { checkpointKey.fill(0); }
    }
    let recoveredMetadata = false;
    let rollover;
    if (mode === 'apply') {
      const events = await publicationEventsAvailable(control);
      const outstanding = unrecoveredPublicationClaim(events);
      const unaccepted = await control.prepare(`SELECT 1 AS pending FROM hosted_publication_transition
        WHERE predecessor=? AND accepted_utc IS NULL AND EXISTS (${outstanding})`).bind(active.workerVersion, active.workerVersion).first();
      if (reconcileUntil !== undefined) assert.ok(unaccepted, 'Expected outstanding publication claim');
      if (unaccepted) return await executeTransition({ recoverOnly: true, reconcileUntil, resumeCertificate });
      if (events && kind === 'generation' && candidate.plan.manifest.providerMetadata && Date.now() >= candidate.until) {
        recoveredMetadata = Boolean(await control.prepare(`SELECT 1 FROM hosted_publication_transition
          WHERE predecessor=? AND target=? AND accepted_utc IS NULL AND NOT EXISTS (${outstanding})`)
          .bind(active.workerVersion, successor.workerVersion, active.workerVersion).first());
        if (!recoveredMetadata && allowPreparation && !renewalOnly) {
          const prior = await control.prepare(`SELECT 1 FROM hosted_publication_transition WHERE predecessor=? AND target=?`)
            .bind(active.workerVersion, successor.workerVersion).first();
          if (!prior) rollover = metadataRolloverWindow(candidate.plan.manifest.providerMetadata.refresh,
            candidate.from, candidate.until, active.expiresAt, Date.now());
        }
      }
    }
    if (mode === 'apply' && allowPreparation && !renewalOnly && kind === 'generation' && candidate.plan.manifest.providerMetadata &&
        (Date.now() < candidate.until || recoveredMetadata || rollover) && await cloud.readDeployment() === active.workerVersion) {
      const routingProof = await routing();
      if (recoveredMetadata || rollover || routingProof.routingVersion !== active.routingVersion ||
          !candidate.canaries.visible.some(path => path.startsWith('/developers/'))) {
        phase = 'requalify exact inactive metadata publication';
        const [refresh] = metadataEntries(candidate.plan.manifest.providerMetadata.refresh);
        const checkpointKey = Buffer.from(env.CATALOGUE_PUBLISHER_SIGNING_KEY ?? '', 'base64');
        let previous, staged;
        try {
          [previous, staged] = await Promise.all([readHostedStaticCheckpoint(control, active.assetSha256, checkpointKey),
            readHostedStaticCheckpoint(control, successor.assetSha256, checkpointKey)]);
        } finally { checkpointKey.fill(0); }
        assert.ok(previous && staged && await cloud.readLatestVersion() === successor.workerVersion,
          'The signed inactive metadata version is no longer the only staged upload');
        if (rollover) {
          assert.ok(staged.draft?.generation === successor.generation && staged.draft.predecessor === active.workerVersion &&
            migrationDigest(staged.draft.refresh) === migrationDigest(candidate.plan.manifest.providerMetadata.refresh),
          'The expired candidate does not match its retained signed draft');
          if (compareTarget && env.CATALOGUE_HOSTED_PROJECTION_PRECHECK_ENABLED === 'true' &&
              !await readPublicationProjectionCapacity(env.CATALOGUE_PUBLICATION_PROJECTION_ORIGIN, env.CATALOGUE_PUBLICATION_PROJECTION_PROOF)) {
            return { outcome: 'metadata-candidate-awaits-projection-capacity', generation: successor.generation };
          }
        }
        const game = await catalogue.prepare("SELECT detail->>'developer' AS developer FROM game WHERE id=? AND slug=?")
          .bind(refresh.id, refresh.slug).first();
        const repaired = revalidateMetadataCanaries(candidate, game?.developer, previous.hashes, staged.hashes, routingProof.routingVersion);
        if (rollover) Object.assign(repaired, rollover);
        if (recoveredMetadata) {
          repaired.from = Date.now();
          repaired.until = Math.min(repaired.from + 30 * 60_000, active.expiresAt - 15 * 60_000);
          assert.ok(repaired.until - repaired.from >= 5 * 60_000, 'Recovered metadata needs a fresh safe publication window');
        }
        const probes = publicationCanaries(config, routingProof, { ...repaired.canaries, changedDocuments: {} });
        discoverySql ??= await openDiscoverySource(config, env, true);
        const [source, , ledgerProof, denials, visible, sitemap] = await Promise.all([
          verifyPublicationSource(repaired, sql, control), verifyMetadataReceipt(catalogue, discoverySql, repaired),
          cloud.readLedger(), probes.checkDenials(), probes.checkVisible(repaired.active), probes.checkSitemap(repaired.active),
        ]);
        assert.ok(source.restrictionsActive && ledgerProof.generation === active.generation &&
          ledgerProof.manifestSha256 === active.generation && ledgerProof.epoch === active.epoch &&
          ledgerProof.pending === 0 && denials && visible && sitemap,
        'The production route and source checks did not requalify the exact staged metadata');
        await enqueue(repaired, queued.signature);
        return { outcome: 'metadata-candidate-revalidated', generation: repaired.successor.generation };
      }
    }
    if (mode === "apply" && allowPreparation && env.CATALOGUE_AUTO_RENEWAL === "true" &&
        await cloud.readDeployment() === successor.workerVersion) {
      phase = "recurring renewal preparation";
      const prepared = await prepareRecurringRenewal({ candidate, id, envelope: queued, control, hold,
        verifyActive: proof => verifyAcceptedRelease(proof, successor),
        stage: (release, expiresAt) => createRenewalStager({ accountId, workerName, readToken,
          writeToken: env.CATALOGUE_PUBLISHER_WORKER_WRITE_TOKEN?.trim(), cloud })(release, expiresAt),
        enqueue,
      });
      if (prepared) return { ...prepared, outcome: "renewal-candidate-prepared" };
    }
    if (renewalOnly && kind !== 'renewal') return { outcome: 'renewal-only-no-eligible-renewal' };
    // A protected source release can own the latest upload while its signed
    // packages are being attested. Resume discovery recovery after that window.
    const discoveryRecovery = scheduledStatic && !scheduledDiscovery &&
      env.CATALOGUE_HOSTED_DISCOVERY_WRITES === 'true' &&
      await cloud.readLatestVersion() !== successor.workerVersion;
    if ((mode === 'verify-discovery' || mode === 'prepare-discovery' || scheduledDiscovery || discoveryRecovery) &&
        await cloud.readDeployment() === successor.workerVersion) {
      phase = 'bounded catalogue discovery generation';
      const apply = mode === 'prepare-discovery' || scheduledDiscovery || discoveryRecovery;
      const controls = await readPublicationSourceControls(sql);
      const approved = env.CATALOGUE_DISCOVERY_SOURCE_CONTROLS_SHA256;
      assert.ok(controls.restricted && (mode === 'verify-discovery' ? controls.sha256 === successor.sourceControlsSha256
        : /^[a-f0-9]{64}$/.test(approved ?? '') && controls.sha256 === approved), 'Discovery source controls are outside the protected release');
      const { routingVersion } = await routing();
      const browser = { NEXT_PUBLIC_SUPABASE_URL: `https://${config.sourceProjectRef}.supabase.co`,
        NEXT_PUBLIC_SUPABASE_ANON_KEY: env.CATALOGUE_DISCOVERY_BROWSER_KEY };
      discoverySql ??= await openDiscoverySource(config, env, mode === 'verify-discovery');
      const staticKey = Buffer.from(env.CATALOGUE_PUBLISHER_SIGNING_KEY ?? '', 'base64');
      try {
        const result = await prepareHostedDiscovery({ current: candidate, control, catalogue, cloud, ledger, config,
          source: discoverySql, quota, hold, key: staticKey, routingVersion, browser, controlsSha256: controls.sha256,
          readToken, writeToken: env.CATALOGUE_PUBLISHER_WORKER_WRITE_TOKEN?.trim(), apply, recoverOnly: discoveryRecovery,
          igdbOperatorSha256: env.CATALOGUE_IGDB_DISCOVERY_OPERATOR_SHA256,
          verifyActive: release => verifyAcceptedRelease({ ...candidate, kind: 'renewal', from: Date.now(),
            active: release, successor: release, source: { ...candidate.source, controlsSha256: controls.sha256 } }, release) });
        if (result.candidate) {
          await enqueue(result.candidate, queued.signature);
          return { outcome: result.outcome, transferred: result.transferred, generation: result.candidate.successor.generation,
            recovered: result.recovered ?? false };
        }
        if (!apply) {
          assert.ok(['discovery-release-verified', 'discovery-deferred'].includes(result.outcome), result.outcome);
          return result;
        }
        if (mode === 'prepare-discovery') return result;
        console.log(JSON.stringify(result));
      } finally { staticKey.fill(0); }
    }
    if (scheduledStatic || repairSlug || mode === "verify-static-provider" || mode === "accept-static-checkpoint") {
      phase = "automatic static generation";
      const { routingVersion } = await routing();
      const staticKey = Buffer.from(env.CATALOGUE_PUBLISHER_SIGNING_KEY ?? "", "base64");
      let prepared;
      try {
        if (mode === "accept-static-checkpoint") {
          assert.equal(env.GITHUB_ACTOR_ID, "175027490", "Static checkpoint intake requires the repository owner");
          const prior = await control.prepare(`SELECT candidate_sha256,accepted_utc FROM hosted_publication_transition
            WHERE predecessor=? AND target=?`).bind(active.workerVersion, successor.workerVersion).first();
          assert.ok(prior?.candidate_sha256 === id && prior.accepted_utc &&
            await cloud.readDeployment() === successor.workerVersion, "Checkpoint intake requires the currently accepted release");
          await verifyAcceptedRelease({ ...candidate, kind: "renewal", from: Date.now(), active: successor }, successor);
          return await acceptStaticCheckpoint(control, successor.assetSha256, staticKey, env.CATALOGUE_PUBLISHER_STAGED_RELEASE, hold);
        }
        const metadata = env.CATALOGUE_HOSTED_METADATA_UPDATES === 'true';
        if (metadata) discoverySql ??= await openDiscoverySource(config, env, true);
        const presentationQueue = env.CATALOGUE_REVIEWED_PRESENTATION_QUEUE;
        const queuedPresentation = metadata && scheduledRoutine && !repairSlug && presentationQueue &&
          await cloud.readLatestVersion() === successor.workerVersion
          ? await nextReviewedPresentation(control, presentationQueue) : null;
        if (portraitSlug) {
          assert.equal(await cloud.readLatestVersion(), successor.workerVersion, 'Resolve the existing staged release before a portrait repair');
          await verifyAcceptedRelease({ ...candidate, kind: 'renewal', from: Date.now(), active: successor }, successor);
          await refreshHostedPortrait({ db: catalogue, slug: portraitSlug, quota, hold, readFence: readGenerationFence });
        }
        prepared = await prepareHostedStaticProvider({ current: candidate, id, control, catalogue, ledger,
          hold, cloud, config, readToken, writeToken: env.CATALOGUE_PUBLISHER_WORKER_WRITE_TOKEN?.trim(), key: staticKey,
          source: metadata ? discoverySql : undefined, steamEnabled: env.CATALOGUE_HOSTED_STEAM_AGGREGATES === 'true',
          steamPairs: env.CATALOGUE_HOSTED_STEAM_METADATA_PAIRS === 'true',
          projectionCapacity: env.CATALOGUE_HOSTED_PROJECTION_PRECHECK_ENABLED === 'true' ?
            () => readPublicationProjectionCapacity(env.CATALOGUE_PUBLICATION_PROJECTION_ORIGIN, env.CATALOGUE_PUBLICATION_PROJECTION_PROOF) : undefined,
          requiresRatingReadback: env.CATALOGUE_HOSTED_BROWSE_ENABLED === 'true',
          releaseCorrections: env.CATALOGUE_HOSTED_RELEASE_CORRECTIONS === 'true',
          portraitSlug,
          presentationSlug: presentationSlug || queuedPresentation?.slug,
          presentationId: queuedPresentation?.id,
          browser: { NEXT_PUBLIC_SUPABASE_URL: `https://${config.sourceProjectRef}.supabase.co`,
            NEXT_PUBLIC_SUPABASE_ANON_KEY: env.CATALOGUE_DISCOVERY_BROWSER_KEY },
          routingVersion, verifyActive: release => verifyAcceptedRelease({
            ...candidate, kind: "renewal", from: Date.now(), active: release, successor: release,
          }, release, { pinRouting: true }), apply: scheduledStatic || Boolean(repairSlug),
          recoverOnly: scheduledStatic && !scheduledRoutine });
      } finally { staticKey.fill(0); }
      if (prepared?.candidate) {
        await enqueue(prepared.candidate, queued.signature);
        return { outcome: "static-provider-candidate-prepared", generation: prepared.candidate.successor.generation,
          files: prepared.files, transferred: prepared.transferred, recovered: prepared.recovered ?? false };
      }
      assert.ok(!repairSlug, 'The requested repair has no signed candidate after rechecking authoritative metadata');
      if (mode === "verify-static-provider") return prepared ?? { outcome: "static-provider-checkpoint-unavailable" };
      if (prepared) console.log(JSON.stringify(prepared));
    }
    if (mode === "verify") {
      const worker = await cloud.readDeployment();
      if (worker === successor.workerVersion) {
        phase = "accepted release and renewal readback";
        const receipt = await control.prepare(`SELECT accepted_utc FROM hosted_publication_transition
          WHERE predecessor=? AND target=? AND candidate_sha256=?`)
          .bind(active.workerVersion, successor.workerVersion, id).first();
        assert.ok(receipt?.accepted_utc, "The live successor has no accepted transition receipt");
        const [routingVersion, budget, latestUpload] = await Promise.all([
          verifyAcceptedRelease(candidate, successor), quota(), cloud.readLatestVersion(),
        ]);
        assert.ok(await verifyComparisonFields(successor.generation), 'Accepted release comparison does not match its certificate and fields');
        assert.equal(await cloud.readDeployment(), worker, "The accepted Worker changed during verification");
        const renewalStart = successor.expiresAt - recurringRenewalLeadMs;
        const renewal = nextRenewalWindow(candidate, renewalStart);
        return { outcome: "accepted-release-verified", generation: successor.generation, workerVersion: worker,
          routingVersion, accountWrites: budget.rowsWritten, expiryOnlyRenewalEnabled: env.CATALOGUE_AUTO_RENEWAL === "true",
          latestUploadMatches: latestUpload === worker, expiresAt: new Date(successor.expiresAt).toISOString(),
          renewalWindow: renewal ? { from: new Date(renewal.from).toISOString(), until: new Date(renewal.until).toISOString() } : null };
      }
      phase = "candidate preflight";
      await verifyPublicationDeployment(cloud, candidate);
      if (kind === 'generation' && candidate.plan.manifest.providerMetadata && !env.CATALOGUE_DISCOVERY_SOURCE_URL) {
        const [proof, , budget] = await Promise.all([evidence.verifyRecovery(active), verifyStagedWorker(cloud, successor, config), quota()]);
        return { outcome: 'incumbent-and-upload-verified', workerVersion: active.workerVersion,
          generation: active.generation, stagedWorkerVersion: successor.workerVersion, candidateSha256: id,
          controlsSha256: proof.controlsSha256, accountWrites: budget.rowsWritten };
      }
      const [proofs, budget] = await Promise.all([evidence.read(), quota()]);
      assert.equal(await cloud.readDeployment(), worker, "Incumbent Worker changed during verification");
      if (candidate.replacement) await verifyPublicationDeployment(cloud, candidate);
      if (kind === "renewal") verifyScopedRenewal(active, successor, proofs);
      else await evidence.verifyGeneration(candidate, proofs);
      return { outcome: "preflight-verified", kind, accountWrites: budget.rowsWritten, candidateSha256: id };
    }
    if (mode === "apply" && kind === "generation" && candidate.plan.manifest.providerRefresh && Date.now() < candidate.until) {
      const prior = await control.prepare(`SELECT accepted_utc FROM hosted_publication_transition
        WHERE predecessor=? AND target=? AND candidate_sha256=?`).bind(active.workerVersion, successor.workerVersion, id).first();
      if (prior?.accepted_utc && !(await verifyProviderStaticReceipt(catalogue, candidate)).published) {
        phase = "repair the accepted provider rating projection";
        assert.equal(await cloud.readDeployment(), successor.workerVersion, "Provider projection is no longer live");
        await verifyPublicationSource(candidate, sql, control);
        const { routingVersion } = await routing();
        assert.equal(await evidence.verifyProduction({ ...successor, routingVersion }), true, "Provider release did not requalify");
      }
    }
    phase = "durable publication transition";
    if (mode === 'apply' && kind === 'generation' && candidate.plan.manifest.discovery && Date.now() < candidate.until) {
      const current = await cloud.readLedger();
      if (current.generation === active.generation) {
        await evidence.verifyGeneration(candidate, await evidence.read());
        discoverySql ??= await openDiscoverySource(config, env);
        await materializeDiscoverySource(discoverySql, candidate);
      }
    }
    return await executeTransition();
  } finally {
    await discoverySql?.end({ timeout: 1 });
    await sql.end({ timeout: 1 });
  }
}

if(process.argv[1]&&import.meta.url===entryURL(process.argv[1]).href)try {
  const result = await run(process.env, !process.env.CATALOGUE_SERVING_ACTIVATION_PLAN);
  report(result);
  if (["renewal-candidate-prepared", "static-provider-candidate-prepared", 'discovery-candidate-prepared',
    'metadata-candidate-revalidated'].includes(result.outcome)) {
    const transition = await run({ ...process.env, CATALOGUE_PUBLISHER_MODE: 'apply' }, false);
    report(transition);
  }
} catch (error) {
  // Provider errors can carry request details. Keep hosted logs to the reviewed
  // assertion messages and HTTP status summaries.
  if (error instanceof D1ReadBudgetError) console.log(JSON.stringify({ outcome: 'administrative-read-budget-deferred', phase }));
  const known = error instanceof D1ReadBudgetError || (error?.code === "ERR_ASSERTION" && error.generatedMessage === false) ||
    /^(?:[\w ]+ returned HTTP \d+|Protected publisher configuration is (?:missing|invalid JSON))$/.test(error?.message ?? "");
  const type = ["TypeError", "SyntaxError", "Error", "AbortError", "TimeoutError"].includes(error?.name) ? error.name : "provider error";
  const safeConnectionCodes = ['CONNECT_TIMEOUT', 'CONNECTION_ENDED', 'CONNECTION_CLOSED', 'ECONNRESET', 'ETIMEDOUT'];
  const diagnostic = known ? error.message.split("\n")[0]
    : `Unexpected ${type}${safeConnectionCodes.includes(error?.code) ? ' (' + error.code + ')' : ''}; inspect the durable transition before retrying.`;
  console.error(`${phase}: ${diagnostic}`);
  process.exitCode = 1;
}

async function readRenewalState(queued,cloud,control,config,env,catalogue,onVerifiedStage,onChartPlan,delta = false){
    if (!queued) return { outcome: 'renewal-queue-empty' };
    const key = Buffer.from(env.CATALOGUE_PUBLISHER_SIGNING_KEY ?? '', 'base64');
    let envelope;
    try { envelope = openHostedPublication(queued, key); } finally { key.fill(0); }
    assert.equal(envelope.candidate.source?.projectRef, config.sourceProjectRef);
    const { observeRenewal } = await import('./observe-renewal.mjs');
    // Only explicit owner verification and restricted source staging open the read connection.
    // Never reopen an expired activation slot or touch the hourly read budget.
    if(catalogue && envelope.candidate.servingRollback){
      const {candidate}=envelope;
      const {stage,plan}=servingCutoverBinding(candidate);
      const {verifyServingSourceReconciliation}=await import('./serving-catalogue-cutover.mjs');
      const {inspectFrozenStage}=await import('./observe-renewal.mjs');
      // An explicitly authorized restriction changes the private scope pointer.
      // Check the original signed receipt as history only. The continuation
      // also requires an exact prefix hash from the derived transition.
      let receipt;
      if (delta) {
        assert.ok(onChartPlan && !onVerifiedStage && env.CATALOGUE_PUBLISHER_MODE === 'stage-serving-catalogue' &&
          env.CATALOGUE_SCOPED_PUBLICATION_HOLD === 'true' && env.CATALOGUE_PUBLISHER_ENABLED === 'false');
        const historical = await catalogue.prepare('SELECT receipt FROM next_catalogue_verified WHERE digest=? AND stage=?',4)
          .bind(plan,stage).first();
        assert.ok(historical);
        receipt = JSON.parse(historical.receipt);
        assert.equal(receipt.servingPlanSha256,plan);
      } else receipt=await readServingCatalogueCompletion(catalogue,stage,plan);
      const sql=await openSource(config,env);
      try{
        phase = 'initial source controls and withdrawal reconciliation';
        const inspection=await inspectFrozenStage(candidate,receipt,{
          controls:()=>readPublicationSourceControls(sql),
          reconcile:before=>verifyServingSourceReconciliation(control,candidate,before)
        });
        phase = 'incumbent deployment, queue and rollback readback';
        const observed=await observeRenewal(envelope,cloud,control,config);
        const request=env.CATALOGUE_PUBLISHER_STAGED_RELEASE;
        if (!request) return {...observed,inspection};
        assert.ok(request.length <= 300 && Object.values(inspection).every(value=>value===true) &&
          observed.queueExpired && observed.journal==='unclaimed' && observed.deployed==='predecessor' &&
          observed.pinnedBindingsVerified && observed.rollbackBindingsVerified && !observed.pendingVisibility &&
          observed.latestIsQueuedSuccessor && observed.certificateMatches && !observed.expired,
        'Replacement requires the unchanged, unclaimed predecessor and frozen successor');
        const input=JSON.parse(request);
        const recovered = input.recovered === true;
        if (recovered) assert.ok(!onVerifiedStage && (onChartPlan
          ? env.CATALOGUE_PUBLISHER_MODE === 'stage-serving-catalogue'
          : env.CATALOGUE_PUBLISHER_MODE === 'verify-renewal-readiness'),
          'Recovered source verification is read-only');
        assert.deepEqual(Object.keys(input).sort(),recovered ? ['chartDay','plan','recovered','stage'] : ['chartDay','plan','stage']);
        validateServingChartDay(input.chartDay,true);
        const {verifyFullCatalogueStageReceipt}=await import('./stage-full-catalogue.mjs');
        const {deriveRestrictedServingPlan}=await import('./prepare-serving-catalogue.mjs');
        const {manifest}=candidate.plan;
        const parent=await verifyFullCatalogueStageReceipt(catalogue,manifest,candidate.source);
        phase = 'read immutable parent D1 catalogue pages';
        const projection=await readFullCatalogueStage(catalogue,parent);
        const derived=deriveRestrictedServingPlan(parent,projection,manifest,candidate.denied,input.chartDay,{ reviewed: recovered });
        assert.equal(derived.plan.servingPlanSha256,input.plan,'Replacement plan differs');
        assert.equal(derived.plan.stage,input.stage,'Replacement stage differs');
        if (recovered) {
          const { verifyRecoveredSource } = await import('./stage-full-catalogue.mjs');
          phase = 'read isolated replacement D1 catalogue pages';
          await verifyRecoveredSource(catalogue,derived.restricted.stage.receipt);
          phase = 'recheck deployment and queue after source readback';
          assert.deepEqual(await observeRenewal(envelope,cloud,control,config),observed,'Publication changed during source readback');
        }
        phase = 'final source controls and withdrawal reconciliation';
        const end=await inspectFrozenStage(candidate,receipt,{
          controls:()=>readPublicationSourceControls(sql),
          reconcile:before=>verifyServingSourceReconciliation(control,candidate,before)
        });
        assert.deepEqual(end,inspection,'Source changed during replacement verification');
        if (onChartPlan) {
          assert.ok(recovered);
          onChartPlan(derived.plan,derived.base);
        }
        if (onVerifiedStage) {
          assert.deepEqual(await observeRenewal(envelope,cloud,control,config), observed, "Publication drifted during derivation");
          onVerifiedStage(derived.restricted.stage);
        }
        return {...observed,inspection,replacement:{...input,counts:derived.plan.counts,
          identical:derived.identical,batches:derived.plan.batches.length,
          excluded:derived.restricted.lineage.excluded.length}};
      }finally{await sql.end({timeout:1})}
    }
    return observeRenewal(envelope, cloud, control, config);
}

function report(result) {
  if(result.renewal){
    const warning=renewalWarning(result.renewal,process.env);
    if(warning){
      const deadline=result.renewal.expiresAt;
      const note=warning+(Number.isSafeInteger(deadline)?' Expiry UTC '+new Date(deadline).toISOString():'');
      console.warn('::warning title=Catalogue certificate needs attention::'+note);
      if(process.env.GITHUB_STEP_SUMMARY)appendFileSync(process.env.GITHUB_STEP_SUMMARY,'\n'+note+'\n');
    }
  }
  console.log(JSON.stringify(result));
  if (result.acceptedGeneration && result.staticCheckpoint === 'static-provider-checkpoint-accepted' &&
      process.env.CATALOGUE_SERVING_ACTIVATION_PLAN && process.env.GITHUB_OUTPUT) {
    assert.match(result.acceptedGeneration, /^[a-f0-9]{64}$/);
    appendFileSync(process.env.GITHUB_OUTPUT, 'accepted_generation=' + result.acceptedGeneration + '\n');
  }
  if (result.activationPlan && process.env.GITHUB_OUTPUT) {
    const plan = result.activationPlan;
    assert.match(plan ?? '', /^[a-f0-9]{64}$/, 'Missing sealed serving plan digest');
    appendFileSync(process.env.GITHUB_OUTPUT, 'serving_plan=' + plan + '\n');
  }
  if (result.outcome === 'projection-quota-deferred' && process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY,
      '\nCatalogue publication deferred by the daily candidate limit. The exact signed candidate remains queued for an owned slot after the UTC rollover.\n');
  }
}
