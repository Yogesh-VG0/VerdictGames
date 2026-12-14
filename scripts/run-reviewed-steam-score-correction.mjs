import assert from 'node:assert/strict';
import { firstScheduledMeter } from '../ops/maintenance-cron/steam-meter.mjs';
import { accountReadStop, D1ReadBudgetError, openAdministrativeReadBudget, steamActivationReadLimit,
  steamServingPreflightReadLimit } from '../ops/catalogue/publication/administrative-read-budget.mjs';
import { createHash, timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { applySteamScoreCorrectionBatch, readSteamScoreWritePlan } from './lib/steam-score-correction-queue.mjs';
import { matchesPublicationPredecessor, openHostedPublication, publicationSignature, verifyPublicationSourceSettlement } from '../ops/catalogue/publication/hosted-publication.mjs';
import { createPublicationD1, readPublicationQuota, readVercelPublicationToken, verifyPublicationRouting, verifyStagedWorker } from '../ops/catalogue/publication/hosted-publication-adapters.mjs';
import { createScopedRenewalCloudflare } from '../ops/catalogue/publication/renew-scoped-publication.mjs';
import { migrationDigest } from '../ops/catalogue/publication/reconcile-current-data.mjs';
import { rebindSteamPublicationPair, verifySteamPublicationIncumbent, verifySteamRecoveryPair } from '../ops/catalogue/publication/steam-score-publication.mjs';
import { readScopedSteamIndexProof, scopedSteamIndexesMatch, scopedSteamIndexWriteCount, verifyScopedSteamPlanProjection } from '../ops/catalogue/publication/scoped-steam-indexes.mjs';
import { enqueueHostedPublication } from '../ops/catalogue/publication/prepare-hosted-publication.mjs';
import { readUploadedModule } from '../ops/catalogue/publication/hosted-static-provider.mjs';
import { createPublicationWriteBudget, publicationDailyWriteCap, publicationHeldRows,
  publicationWriteHoldReadLimit } from '../ops/catalogue/publication/publication-write-budget.mjs';
import { reviewedSteamReservation } from './lib/guarded-catalogue-write.mjs';
import { createGameMutationAdapter, createGuardedSourceMutations, createPostgresSourceMutationStore } from '../ops/catalogue/transactions/guarded-source-mutations.mjs';
import { createSourceMutationWorker, restrictSourceMutationControls } from '../ops/catalogue/transactions/source-mutation-worker.mjs';

const project = 'vjzsvnaswronkctazarn';
const workerName = 'verdictgames-offline-scoped-preview';
let phase = 'mode and protected inputs';
const readConfig = value => JSON.parse(value?.replace(/^\uFEFF/, '').trim() ?? '');
const digest = /^[a-f0-9]{64}$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

export function readReviewedSteamRequest(env, now = Date.now()) {
  const mode = env.STEAM_CORRECTION_MODE;
  assert.ok(['plan', 'verify-apply', 'apply', 'queue'].includes(mode), 'Invalid protected Steam correction mode');
  const ids = (env.STEAM_CORRECTION_IDS ?? '').trim().split(/\s*,\s*/).sort();
  assert.ok(ids.length <= 5 && ids.every(id => uuid.test(id)) && new Set(ids).size === ids.length,
    'Supply one to five distinct catalogue game UUIDs');
  if (mode === 'plan') return { mode, ids };
  const approval = env.STEAM_CORRECTION_APPROVAL ?? '';
  const hash = createHash('sha256').update(approval).digest('hex');
  assert.ok(env.CATALOGUE_SOURCE_MUTATION_GUARD === '1' && hash === env.STEAM_CORRECTION_APPROVAL_SHA256,
    'The exact protected approval and armed source guard are required');
  let verified;
  try { verified = JSON.parse(approval); }
  catch { throw new Error('The protected approval is invalid'); }
  assert.ok(verified?.sourceProject === project && Array.isArray(verified.gameIds)
    && JSON.stringify([...verified.gameIds].sort()) === JSON.stringify(ids)
    && [verified.planSha256, verified.backupSha256, verified.successorSha256, verified.recoverySha256]
      .every(value => typeof value === 'string' && digest.test(value))
    && Date.parse(verified.expiresAt) > now,
  'The approval must bind the live project, exact games, current plan, verified backup and reviewed publication packages');
  return { mode, ids, planSha256: verified.planSha256, approvalSha256: hash,
    expiresAt: verified.expiresAt,
    backupSha256: verified.backupSha256, successorSha256: verified.successorSha256, recoverySha256: verified.recoverySha256 };
}

function verifyRecoveryReceipt(receipt, backupSha256, now) {
  const cutoff = Date.parse(receipt.recoveryPoint);
  const restore = Date.parse(receipt.restoredAt);
  const downloaded = Date.parse(receipt.downloadedAt);
  assert.ok(receipt.kind === 'verdict-recovery-verified-v1' && receipt.project === project
    && digest.test(receipt.archiveSha256 ?? '') && receipt.archiveSha256 === backupSha256
    && receipt.downloadedSha256 === receipt.archiveSha256
    && digest.test(receipt.restoreSha256 ?? '') && /^[A-Za-z0-9_-]{10,}$/.test(receipt.driveFileId ?? '')
    && cutoff <= restore && cutoff <= downloaded && Math.max(restore, downloaded) <= now
    && cutoff >= now - 24 * 60 * 60_000,
  'The recovery receipt must record the current isolated restore and an exact offsite download');
}

export function attestSteamRecoveryReceipt(body, expectedDigest, key, now = Date.now()) {
  assert.ok(typeof body === 'string' && Buffer.byteLength(body) <= 2048 &&
    digest.test(expectedDigest ?? '') && createHash('sha256').update(body).digest('hex') === expectedDigest,
  'The exact private verified recovery receipt is required');
  const receipt = JSON.parse(body);
  assert.deepEqual(Object.keys(receipt ?? {}).sort(), ['archiveSha256', 'downloadedAt', 'downloadedSha256',
    'driveFileId', 'kind', 'project', 'recoveryPoint', 'restoreSha256', 'restoredAt'],
  'The offsite recovery verifier must supply only its exact receipt fields');
  verifyRecoveryReceipt(receipt, receipt.archiveSha256, now);
  return { outcome: 'recovery-receipt-attested', receiptSha256: expectedDigest, signature: publicationSignature(body, key) };
}

function verifySignedSteamBackup(envelope, backupSha256, key, now) {
  assert.ok(digest.test(envelope?.signature ?? '') && timingSafeEqual(Buffer.from(envelope.signature, 'hex'),
    Buffer.from(publicationSignature(envelope.body, key), 'hex')), 'The independent recovery receipt signature did not verify');
  verifyRecoveryReceipt(JSON.parse(envelope.body), backupSha256, now);
}

function verifySteamCandidate(envelope, purpose, expectedId, request, key, now) {
  const { id, candidate } = openHostedPublication(envelope ?? {}, key);
  const manifest = candidate.plan?.manifest;
  const correction = manifest?.steamScoreCorrection;
  assert.ok(id === expectedId && candidate.kind === 'generation' && candidate.source?.projectRef === project
    && candidate.until > now && correction?.purpose === purpose && digest.test(request.planSha256 ?? '')
    && correction.planSha256 === request.planSha256 && JSON.stringify(correction.gameIds) === JSON.stringify(request.ids)
    && candidate.plan.generation === candidate.successor.generation
    && candidate.plan.manifestSha256 === candidate.successor.generation && migrationDigest(manifest) === candidate.successor.generation
    && manifest.artifacts?.static === candidate.successor.assetSha256 && manifest.epoch === candidate.successor.epoch,
  'Signed publication evidence must match the exact reviewed Steam batch and its intended purpose');
  return candidate;
}

export function verifyReviewedSteamPackages(request, evidence, key, now = Date.now()) {
  verifySignedSteamBackup(evidence?.backup, request.backupSha256, key, now);
  const successor = verifySteamCandidate(evidence.successor, 'successor', request.successorSha256, request, key, now);
  const recovery = verifySteamCandidate(evidence.recovery, 'recovery', request.recoverySha256, request, key, now);
  verifySteamRecoveryPair(successor, recovery);
  assert.notEqual(recovery.successor.workerVersion, successor.active.workerVersion,
    'Steam recovery requires an independently staged Worker');
  return [successor, recovery];
}

export function attestStagedSteamPackages(mode, input, expectedDigest, ids, key, now = Date.now()) {
  assert.ok(typeof input === 'string' && Buffer.byteLength(input) <= 45_000 &&
    createHash('sha256').update(input).digest('hex') === expectedDigest, 'The exact private staged package intake is required');
  const { backup, successor, recovery, rebind } = JSON.parse(input);
  const proof = body => ({ body, signature: publicationSignature(body, key) });
  if (mode === 'reattest-packages') {
    const previous = [openHostedPublication(successor, key).candidate, openHostedPublication(recovery, key).candidate];
    assert.ok(readScopedSteamIndexProof(previous[0]) && readScopedSteamIndexProof(previous[1]),
      'Only the previously attested scoped Steam package can be reissued');
    const receipt = JSON.parse(backup.body);
    verifySignedSteamBackup(backup, receipt.archiveSha256, key, now);
    assert.ok(rebind?.until <= Date.parse(receipt.recoveryPoint) + 86_400_000 && rebind.until > now,
      'The new Steam window must be covered by current verified recovery');
    const [forward, fallback] = rebindSteamPublicationPair(...previous, rebind);
    const joined = { successor: proof(JSON.stringify(forward)), recovery: proof(JSON.stringify(fallback)) };
    const request = { ids, planSha256: forward.plan.manifest.steamScoreCorrection.planSha256, backupSha256: receipt.archiveSha256,
      successorSha256: migrationDigest(forward), recoverySha256: migrationDigest(fallback) };
    const packages = verifyReviewedSteamPackages(request, { backup, ...joined }, key, now);
    return { packages, outcome: 'reviewed-steam-packages-reattested', intakeSha256: expectedDigest,
      successorSha256: request.successorSha256, recoverySha256: request.recoverySha256,
      successorSignature: joined.successor.signature, recoverySignature: joined.recovery.signature };
  }
  const successorProof = mode === 'attest-successor' ? proof(successor) : successor;
  const first = JSON.parse(successorProof.body);
  const request = { ids, planSha256: first.plan?.manifest?.steamScoreCorrection?.planSha256,
    backupSha256: JSON.parse(backup.body).archiveSha256, successorSha256: migrationDigest(first) };
  if (mode === 'attest-successor') {
    assert.equal(recovery, undefined, 'Successor attestation precedes recovery staging');
    verifySignedSteamBackup(backup, request.backupSha256, key, now);
    const candidate = verifySteamCandidate(successorProof, 'successor', request.successorSha256, request, key, now);
    return { packages: [candidate], outcome: 'reviewed-steam-successor-attested', intakeSha256: expectedDigest,
      successorSha256: request.successorSha256, successorSignature: successorProof.signature };
  }
  assert.equal(mode, 'attest-packages', 'Unknown Steam package attestation mode');
  request.recoverySha256 = migrationDigest(JSON.parse(recovery));
  const recoveryProof = proof(recovery);
  const packages = verifyReviewedSteamPackages(request, { backup, successor: successorProof, recovery: recoveryProof }, key, now);
  return { packages, outcome: 'reviewed-steam-packages-attested', intakeSha256: expectedDigest,
    successorSha256: request.successorSha256, recoverySha256: request.recoverySha256,
    successorSignature: successorProof.signature, recoverySignature: recoveryProof.signature };
}

async function verifyHostedSteamWorkers(packages, config, env, { checkCapacity = false, checkServing = false } = {}) {
  const readToken = env.CATALOGUE_PUBLISHER_CF_READ_TOKEN?.trim();
  const { accountId, visibilityDatabaseId } = config;
  assert.ok(readToken && accountId && (config.workerName === undefined || config.workerName === workerName) && visibilityDatabaseId &&
    config.sourceProjectRef === project, 'Protected Worker readback is unavailable');
  phase = 'protected D1 account quota before scoped reads';
  const usage = await readSteamAdministrativeQuota(config, readToken);
  const readBudget = steamMetadataBudget(usage);
  const cloud = createScopedRenewalCloudflare({ accountId, workerName, visibilityDatabaseId,
    workerReadToken: readToken, ledgerReadToken: readToken, readBudget });
  const control = createPublicationD1({ accountId, databaseId: visibilityDatabaseId, readToken, readBudget, defaultReadRows: 64 });
  phase = 'exact incumbent and staged Worker metadata';
  const [latest] = await Promise.all([cloud.readLatestVersion(), verifySteamPublicationIncumbent(cloud, control, packages[0].active),
    ...packages.map(candidate => verifyStagedWorker(cloud, candidate.successor, config))]);
  assert.equal(latest, packages.at(-1).successor.workerVersion, 'The reviewed Steam package upload is no longer latest');
  const proof = readScopedSteamIndexProof(packages[0]);
  if (proof) {
    phase = 'immutable Worker module bytes';
    await Promise.all(packages.map(async candidate => {
      const workerBytes = await readUploadedModule({ ...config, workerName }, candidate.successor.workerVersion, readToken, fetch);
      const segments = workerBytes.toString('utf8').split(candidate.successor.generation);
      assert.equal(segments.length, 5, 'The exact Worker generation literals did not verify');
      const template = createHash('sha256').update(segments.join('{{VERDICT_CATALOGUE_GENERATION}}')).digest('hex');
      assert.equal(template, candidate.plan.manifest.steamScoreCorrection.bundleSha256,
        'The immutable Worker differs from the inspected Steam package');
    }));
    if (checkCapacity) {
      const held = await control.prepare(publicationHeldRows, publicationWriteHoldReadLimit)
        .bind(usage.utcDay).first();
      assert.ok(Number.isSafeInteger(held?.n) && usage.rowsWritten + held.n + scopedSteamIndexWriteCount(proof.patch) + 5_000 < publicationDailyWriteCap,
        'The protected Steam release has insufficient account capacity');
    }
    phase = 'bounded live D1 serving precondition';
    assert.ok(config.catalogueDatabaseId && config.catalogueDatabaseId !== visibilityDatabaseId);
    if (checkServing) console.log(JSON.stringify({ outcome: 'steam-serving-preflight-metered',
      ...await verifySteamServingReadback(config, env, proof) }));
    assert.ok(packages.every(candidate => candidate.successor.routingVersion === packages[0].active.routingVersion));
    phase = 'pinned Vercel production routing';
    const token = await readVercelPublicationToken(config, env.CATALOGUE_PUBLISHER_VERCEL_CLIENT_SECRET);
    await verifyPublicationRouting(config, token, packages[0].active);
  }
}

async function readSteamAdministrativeQuota(config, readToken) {
  const usage = await readPublicationQuota({ ...config, analyticsToken: readToken, billingToken: readToken })
    .catch(() => { throw new D1ReadBudgetError('Fresh Steam administrative read capacity is unavailable'); });
  if (usage.rowsRead >= accountReadStop) throw new D1ReadBudgetError();
  return usage;
}

// Attestations use a read-only credential. Account headroom qualifies the
// entire bounded envelope, and uncertain queries stop further requests.
export function steamMetadataBudget(usage) {
  const limit = 8192;
  const deadline = Date.parse(usage.observedAt) + 120_000;
  if (!Number.isFinite(deadline) || Date.now() >= deadline || usage.rowsRead + limit >= accountReadStop) {
    throw new D1ReadBudgetError();
  }
  let remaining = limit;
  return {
    book(rows) {
      if (Date.now() >= deadline || rows > remaining) throw new D1ReadBudgetError();
      remaining -= rows;
      return actual => {
        if (!Number.isSafeInteger(actual) || actual < 0 || actual > rows) {
          remaining = 0;
          throw new D1ReadBudgetError('Incomplete Steam administrative read metering');
        }
      };
    },
  };
}

export function readSteamMeteringCandidate(evidence, candidateId, ids, key) {
  assert.match(candidateId ?? '', digest, 'The exact archived Steam successor digest is required');
  const { candidate, id } = openHostedPublication(evidence?.successor ?? {}, key);
  const { manifest } = candidate.plan ?? {};
  const correction = manifest?.steamScoreCorrection;
  assert.ok(id === candidateId && candidate.kind === 'generation' && candidate.source?.projectRef === project &&
    correction?.purpose === 'successor' && JSON.stringify(correction.gameIds) === JSON.stringify(ids) &&
    migrationDigest(manifest) === candidate.successor.generation && candidate.plan.generation === candidate.successor.generation &&
    candidate.plan.manifestSha256 === candidate.successor.generation,
  'The metering request differs from the signed Steam successor');
  return candidate;
}

async function verifySteamServingReadback(config, env, proof, { reserveActivation = true, verifyIncumbent } = {}) {
  const { accountId, visibilityDatabaseId, catalogueDatabaseId } = config;
  const readToken = env.CATALOGUE_PUBLISHER_CF_READ_TOKEN?.trim();
  const writeToken = env.CATALOGUE_PUBLISHER_D1_ACCOUNTING_TOKEN?.trim();
  const control = createPublicationD1({ accountId, databaseId: visibilityDatabaseId, readToken, writeToken });
  const readUsage = () => readPublicationQuota({ ...config, analyticsToken: readToken, billingToken: readToken });
  // Require space for the readback and the ensuing guarded activation
  // before the source mutation. The publisher independently readmits on handoff.
  const activationReserve = reserveActivation ? steamActivationReadLimit : 0;
  const budget = await openAdministrativeReadBudget({ control, readUsage,
    limit: steamServingPreflightReadLimit + activationReserve });
  try {
    const preflight = {
      book(rows) {
        if (budget.remaining() - rows < activationReserve) throw new D1ReadBudgetError();
        return budget.book(rows);
      },
    };
    const catalogue = createPublicationD1({ accountId, databaseId: catalogueDatabaseId, readToken, readBudget: preflight });
    await verifyIncumbent?.(budget);
    const before = budget.usage().reads;
    assert.ok(await scopedSteamIndexesMatch(catalogue, proof.patch, false), 'The live Steam serving precondition changed');
    const servingReads = budget.usage().reads - before;
    await verifyIncumbent?.(budget);
    return { servingReads, ...budget.usage() };
  } finally {
    await budget.close();
  }
}

export function readSteamMeteringIntent(env, now = Date.now()) {
  if (env.GITHUB_EVENT_NAME !== 'schedule') {
    return { gameIds: env.STEAM_CORRECTION_IDS, candidateSha256: env.STEAM_CORRECTION_APPROVAL_SHA256 };
  }
  const encoded = env.STEAM_CORRECTION_METERING_INTENT ?? '';
  assert.ok(encoded.length > 0 && encoded.length < 512, 'The scheduled read-only metering intent is unavailable');
  const intent = JSON.parse(encoded);
  assert.deepEqual(Object.keys(intent).sort(), ['candidateSha256', 'gameIds', 'start', 'until']);
  assert.match(intent.candidateSha256 ?? '', digest);
  const start = Date.parse(intent.start);
  const until = Date.parse(intent.until);
  assert.ok(start % 86_400_000 === 5 * 60_000 && until - start === 55 * 60_000,
    'The metering intent must bind one exact UTC quota rollover');
  if (now < start || now >= until) return null;
  return intent;
}

async function meterSteamServing(env) {
  const intent = readSteamMeteringIntent(env);
  if (!intent) return { outcome: 'steam-metering-outside-window' };
  if (env.GITHUB_EVENT_NAME === 'schedule') {
    if (!await firstScheduledMeter(env, intent)) return { outcome: 'steam-metering-earlier-run' };
    if (!readSteamMeteringIntent(env)) return { outcome: 'steam-metering-outside-window' };
  }
  const { ids } = readReviewedSteamRequest({ ...env, STEAM_CORRECTION_MODE: 'plan', STEAM_CORRECTION_IDS: intent.gameIds });
  const config = readConfig(env.CATALOGUE_PUBLISHER_CONFIG);
  const { accountId, visibilityDatabaseId, catalogueDatabaseId } = config;
  const readToken = env.CATALOGUE_PUBLISHER_CF_READ_TOKEN?.trim();
  assert.ok(readToken && config.sourceProjectRef === project && config.workerName === workerName &&
    visibilityDatabaseId && catalogueDatabaseId && visibilityDatabaseId !== catalogueDatabaseId,
  'The Steam metering production bindings are unavailable');
  const key = Buffer.from(env.CATALOGUE_PUBLISHER_SIGNING_KEY ?? '', 'base64');
  let candidate;
  try {
    candidate = readSteamMeteringCandidate(JSON.parse(env.STEAM_CORRECTION_METERING_EVIDENCE ?? ''),
      intent.candidateSha256, ids, key);
  } finally { key.fill(0); }
  const proof = readScopedSteamIndexProof(candidate);
  assert.ok(proof, 'The signed successor has no bounded Steam serving proof');
  const token = await readVercelPublicationToken(config, env.CATALOGUE_PUBLISHER_VERCEL_CLIENT_SECRET);
  const route = await verifyPublicationRouting(config, token);
  const measure = await verifySteamServingReadback(config, env, proof, { reserveActivation: false,
    async verifyIncumbent(readBudget) {
      const cloud = createScopedRenewalCloudflare({ accountId, workerName, visibilityDatabaseId,
        workerReadToken: readToken, ledgerReadToken: readToken, readBudget });
      const control = createPublicationD1({ accountId, databaseId: visibilityDatabaseId, readToken, readBudget, defaultReadRows: 64 });
      await verifySteamPublicationIncumbent(cloud, control, candidate.active);
    },
  });
  assert.deepEqual(await verifyPublicationRouting(config, token), route, 'Production routing changed during Steam metering');
  return { outcome: 'steam-serving-metered', generation: candidate.active.generation,
    routingVersion: route.routingVersion, indexesSha256: proof.digest, ...measure };
}

export function readSteamSourceConnection(env, mode) {
  assert.ok(['plan', 'verify-apply', 'apply', 'bridge'].includes(mode), 'Invalid protected Steam source connection mode');
  let address, config;
  try {
    const connection = mode === 'bridge' ? env.STEAM_CORRECTION_BRIDGE_URL :
      mode === 'apply' ? env.STEAM_CORRECTION_SOURCE_URL : env.STEAM_CORRECTION_PLAN_URL;
    address = new URL(connection ?? '');
    config = readConfig(env.CATALOGUE_PUBLISHER_CONFIG);
  } catch { throw new Error('The protected Steam source connection is unconfigured'); }
  const role = mode === 'bridge' ? 'catalogue_mutation_worker' :
    mode === 'apply' ? 'catalogue_steam_score_operator' : 'catalogue_steam_score_reader';
  const user = decodeURIComponent(address.username);
  const direct = address.hostname === `db.${project}.supabase.co` && user === role;
  const pooled = address.hostname === config.sourceSessionPoolerHost
    && address.hostname.endsWith('.pooler.supabase.com') && user === `${role}.${project}`;
  assert.ok(config.sourceProjectRef === project && (direct || pooled)
    && ['postgres:', 'postgresql:'].includes(address.protocol)
    && (!address.port || address.port === '5432') && address.pathname === '/postgres'
    && !address.hash && address.password && env.CATALOGUE_PUBLISHER_SOURCE_CA
    && [...address.searchParams.keys()].every(key => key === 'sslmode'),
  'Use the dedicated Verdict Games TLS source role for this operation');
  address.search = '';
  return { address, config };
}

async function queueSettledSteam({ packages, envelope, id, config, env }) {
  const candidate = packages[0];
  const recovery = packages[1].successor;
  const proof = readScopedSteamIndexProof(candidate);
  assert.ok(proof, 'The queue requires the exact scoped Steam serving patch');
  const { accountId, visibilityDatabaseId } = config;
  assert.ok(config.workerName === undefined || config.workerName === workerName);
  const readToken = env.CATALOGUE_PUBLISHER_CF_READ_TOKEN?.trim();
  const writeToken = env.CATALOGUE_PUBLISHER_D1_WRITE_TOKEN?.trim();
  const accounting = createPublicationD1({ accountId, databaseId: visibilityDatabaseId, readToken, writeToken });
  const readUsage = () => readSteamAdministrativeQuota(config, readToken);
  const readBudget = await openAdministrativeReadBudget({ control: accounting, readUsage, limit: 65_536 });
  try {
    const cloud = createScopedRenewalCloudflare({ accountId, workerName, visibilityDatabaseId,
      workerReadToken: readToken, ledgerReadToken: readToken, readBudget });
    const control = createPublicationD1({ accountId, databaseId: visibilityDatabaseId, readToken, writeToken,
      readBudget, defaultReadRows: 4_096 });
    const [state, latest, current] = await Promise.all([
      cloud.readLedger(), cloud.readLatestVersion(),
      control.prepare("SELECT signature,body->>'$.successor.generation' AS generation FROM hosted_publication_candidate WHERE slot=1").bind().first(),
      verifyStagedWorker(cloud, recovery, config), verifyPublicationSourceSettlement(control, candidate),
    ]);
    assert.ok(matchesPublicationPredecessor(state, candidate) && latest === recovery.workerVersion &&
      (current?.generation === candidate.active.generation || current?.signature === envelope.signature),
      'The settled Steam fence, recovery or incumbent queue changed');
    const hold = createPublicationWriteBudget(control, readUsage);
    return await enqueueHostedPublication({ candidate, envelope, id, config, cloud, control, hold, expectedPrevious: current.signature });
  } finally {
    await readBudget.close();
  }
}

export function localSteamBridgeFetch(origin, worker, environment) {
  const scope = new URL(origin);
  assert.ok(scope.protocol === 'https:' && scope.origin === origin);
  return async (url, options) => {
    const target = new URL(url);
    assert.ok(target.origin === origin && target.pathname === '/internal/source/maintenance-mutation' &&
      !target.search && !target.hash, 'The scoped Steam bridge request is outside its reviewed endpoint');
    return worker.fetch(new Request(target, options), environment);
  };
}

async function sourceBridgeTransport(env, config, postgres, request, window, indexes, incumbent) {
  assert.ok(request.mode === 'apply' && indexes, 'Hosted direct transport requires the exact scoped Steam release');
  const { address } = readSteamSourceConnection(env, 'bridge');
  const { accountId, visibilityDatabaseId } = config;
  const readToken = env.CATALOGUE_PUBLISHER_CF_READ_TOKEN?.trim();
  const writeToken = env.CATALOGUE_PUBLISHER_D1_WRITE_TOKEN?.trim();
  const actorId = env.CATALOGUE_SOURCE_MUTATION_MAINTENANCE_ACTOR;
  const proof = env.CATALOGUE_SOURCE_MUTATION_MAINTENANCE_PROOF;
  const origin = env.CATALOGUE_SOURCE_MUTATION_ORIGIN;
  assert.ok(readToken && writeToken && /^[a-f0-9]{64}$/.test(proof ?? '') &&
    uuid.test(actorId ?? '') && origin === 'https://verdictgames-source-mutation.yogeshvadivel456.workers.dev');
  const until = Math.min(Date.parse(request.expiresAt), window.until);
  assert.ok(window.from <= Date.now() && Date.now() < until, 'The exact Steam source window is closed');
  const approval = reviewedSteamReservation(actorId, request.ids, request.planSha256, request.approvalSha256,
    new Date(window.from).toISOString(), new Date(until).toISOString());
  const sql = postgres(address.href, { max: 1, prepare: false, connect_timeout: 4, idle_timeout: 2,
    ssl: { rejectUnauthorized: true, ca: env.CATALOGUE_PUBLISHER_SOURCE_CA },
    connection: { application_name: 'verdict-reviewed-steam-bridge' } });
  let readBudget;
  try {
    const accounting = createPublicationD1({ accountId, databaseId: visibilityDatabaseId, readToken, writeToken });
    const readUsage = () => readSteamAdministrativeQuota(config, readToken);
    readBudget = await openAdministrativeReadBudget({ control: accounting, readUsage, limit: 65_536 });
    const db = createPublicationD1({ accountId, databaseId: visibilityDatabaseId, readToken, writeToken,
      readBudget, defaultReadRows: 4_096 });
    const source = createPostgresSourceMutationStore(sql);
    assert.ok(await source.hasScopedSteamScoreControls() && await source.verifyAutomation(actorId) === actorId,
      'The scoped source controls or maintenance actor are inactive');
    const writeBudget = createPublicationWriteBudget(db, () =>
      readPublicationQuota({ ...config, analyticsToken: readToken, billingToken: readToken }), { protectedWrites: 5_000 });
    const batchSha256 = migrationDigest({ purpose: 'reviewed-steam-source-barrier', command: approval.id });
    const permit = await writeBudget({ batchSha256, writes: 121 });
    assert.ok(permit?.batchSha256 === batchSha256 && permit.rows === 121 && Date.now() < permit.deadline,
      'The scoped source reservation is outside the protected D1 budget');
    const cloud = createScopedRenewalCloudflare({ accountId, workerName, visibilityDatabaseId,
      workerReadToken: readToken, ledgerReadToken: readToken, readBudget });
    await verifySteamPublicationIncumbent(cloud, db, incumbent);
    const coordinator = createGuardedSourceMutations({ db, source, authorize: context => context.actorId });
    const controls = restrictSourceMutationControls(createGameMutationAdapter(coordinator), coordinator, source, approval);
    const worker = createSourceMutationWorker({ ...controls, verifyAdmin: source.verifyAdmin, verifyAutomation: source.verifyAutomation });
    return { sql, readBudget, fetchRequest: localSteamBridgeFetch(origin, worker, {
      SOURCE_MUTATION_ORIGIN: origin, SOURCE_MUTATION_MAINTENANCE_ACTOR: actorId, SOURCE_MUTATION_MAINTENANCE_PROOF: proof,
    }) };
  } catch (error) {
    await Promise.all([sql.end({ timeout: 2 }), readBudget?.close()]);
    throw error;
  }
}

async function main(env) {
  if (env.STEAM_CORRECTION_MODE === 'meter-serving') {
    phase = 'hosted Steam serving metering';
    console.log(JSON.stringify(await meterSteamServing(env)));
    return;
  }
  if (['attest-successor', 'attest-packages', 'reattest-packages'].includes(env.STEAM_CORRECTION_MODE)) {
    const { ids } = readReviewedSteamRequest({ ...env, STEAM_CORRECTION_MODE: 'plan' });
    phase = 'protected plan login and pinned endpoint';
    const { address, config } = readSteamSourceConnection(env, 'plan');
    phase = 'exact recovery and staged package envelope';
    const key = Buffer.from(env.CATALOGUE_PUBLISHER_SIGNING_KEY ?? '', 'base64');
    let receipt;
    try {
      receipt = attestStagedSteamPackages(env.STEAM_CORRECTION_MODE, env.STEAM_CORRECTION_UNSIGNED_PACKAGES,
        env.STEAM_CORRECTION_APPROVAL_SHA256, ids, key);
    } finally { key.fill(0); }
    const { packages, ...signed } = receipt;
    phase = 'verified worker bindings, current catalogue and routing';
    assert.equal(packages[0].plan.manifest.steamScoreCorrection.actorId, env.CATALOGUE_SOURCE_MUTATION_MAINTENANCE_ACTOR,
      'Staged Steam actor differs from the protected source actor');
    await verifyHostedSteamWorkers(packages, config, env);
    const { default: postgres } = await import('postgres');
    const sql = postgres(address.href, { max: 1, prepare: false, connect_timeout: 4, idle_timeout: 2,
      ssl: { rejectUnauthorized: true, ca: env.CATALOGUE_PUBLISHER_SOURCE_CA },
      connection: { application_name: 'verdict-reviewed-steam-package-proof' } });
    try {
      phase = 'exact live score plan';
      const proof = readScopedSteamIndexProof(packages[0]);
      const plan = await readSteamScoreWritePlan(sql, ids, proof ? rows => verifyScopedSteamPlanProjection(proof.patch, rows) : undefined);
      assert.equal(plan.planSha256, packages[0].plan.manifest.steamScoreCorrection.planSha256, 'The current plan differs from the staged package');
      console.log(JSON.stringify(signed));
    } finally { await sql.end({ timeout: 3 }); }
    return;
  }
  if (env.STEAM_CORRECTION_MODE === 'attest-recovery') {
    readReviewedSteamRequest({ ...env, STEAM_CORRECTION_MODE: 'plan' });
    const key = Buffer.from(env.CATALOGUE_PUBLISHER_SIGNING_KEY ?? '', 'base64');
    try {
      console.log(JSON.stringify(attestSteamRecoveryReceipt(env.STEAM_CORRECTION_VERIFIED_RECOVERY,
        env.STEAM_CORRECTION_APPROVAL_SHA256, key)));
    } finally { key.fill(0); }
    return;
  }
  const request = readReviewedSteamRequest(env);
  phase = 'protected source connection or settled queue';
  const connection = request.mode === 'queue' ? { config: readConfig(env.CATALOGUE_PUBLISHER_CONFIG) } :
    readSteamSourceConnection(env, request.mode);
  const { address, config } = connection;
  let queue;
  let window;
  let scopedIndexProof;
  let sourceIncumbent;
  if (request.mode !== 'plan') {
    phase = 'signed Steam approval and recovery';
    const key = Buffer.from(env.CATALOGUE_PUBLISHER_SIGNING_KEY ?? '', 'base64');
    const evidence = JSON.parse(env.STEAM_CORRECTION_PACKAGE_EVIDENCE ?? '');
    let packages;
    try {
      packages = verifyReviewedSteamPackages(request, evidence, key);
      const { id } = openHostedPublication(evidence.successor, key);
      assert.equal(config.sourceProjectRef, project, 'The Steam source project changed');
      queue = () => queueSettledSteam({ packages, envelope: evidence.successor, id, config, env });
    } finally { key.fill(0); }
    assert.equal(packages[0].plan.manifest.steamScoreCorrection.actorId, env.CATALOGUE_SOURCE_MUTATION_MAINTENANCE_ACTOR,
      'Signed Steam actor differs from the protected source actor');
    scopedIndexProof = readScopedSteamIndexProof(packages[0]);
    sourceIncumbent = packages[0].active;
    const recoveryPoint = Date.parse(JSON.parse(evidence.backup.body).recoveryPoint);
    window = { from: Math.max(...packages.map(candidate => candidate.from)),
      until: Math.min(...packages.map(candidate => candidate.until), recoveryPoint + 24 * 3_600_000) };
    if (request.mode === 'apply') assert.ok(Date.now() >= window.from && Date.now() < window.until,
      'The signed Steam source window is closed');
    if (request.mode === 'queue') {
      console.log(JSON.stringify(await queue()));
      return;
    }
    phase = 'verified worker bindings, current catalogue and routing';
    await verifyHostedSteamWorkers(packages, config, env, { checkCapacity: true, checkServing: request.mode === "apply" });
  }
  phase = 'protected Steam source plan or mutation';
  const { default: postgres } = await import('postgres');
  let bridge;
  const sql = postgres(address.href, {
    max: 1, prepare: false, connect_timeout: 4, idle_timeout: 2,
    ssl: { rejectUnauthorized: true, ca: env.CATALOGUE_PUBLISHER_SOURCE_CA },
    connection: { application_name: 'verdict-reviewed-steam-correction' },
  });
  try {
    if (request.mode === 'plan') {
      const plan = await readSteamScoreWritePlan(sql, request.ids);
      console.log(JSON.stringify({ outcome: 'plan-read', ...plan }));
      return;
    }
    if (request.mode === 'verify-apply') {
      const plan = await readSteamScoreWritePlan(sql, request.ids, scopedIndexProof ?
        rows => verifyScopedSteamPlanProjection(scopedIndexProof.patch, rows) : undefined);
      assert.equal(plan.planSha256, request.planSha256, 'The live approved Steam plan changed');
      const expiresAt = new Date(Math.min(Date.parse(request.expiresAt), window.until)).toISOString();
      console.log(JSON.stringify({ outcome: 'reviewed-steam-reservation-qualified',
        approval: reviewedSteamReservation(env.CATALOGUE_SOURCE_MUTATION_MAINTENANCE_ACTOR, request.ids,
          request.planSha256, request.approvalSha256, new Date(window.from).toISOString(), expiresAt) }));
      return;
    }
    if (env.STEAM_CORRECTION_BRIDGE_URL) {
      phase = 'exact guarded PostgreSQL and D1 source bridge';
      bridge = await sourceBridgeTransport(env, config, postgres, request, window, scopedIndexProof, sourceIncumbent);
    }
    phase = 'bounded protected Steam source mutation';
    const receipt = await applySteamScoreCorrectionBatch(sql, request.ids, request.planSha256, undefined, {
      ...(bridge && { fetchRequest: bridge.fetchRequest }),
      invocation: request.approvalSha256,
      onCommand: commandId => console.log(JSON.stringify({ outcome: 'reservation-requested', commandId })),
    });
    assert.ok(receipt?.kind === 'steam-score-correction' && receipt.planSha256 === request.planSha256
      && Array.isArray(receipt.games)
      && JSON.stringify(receipt.games.map(game => game.id).sort()) === JSON.stringify(request.ids),
    'The protected source receipt differs from the approved Steam batch');
    console.log(JSON.stringify({ outcome: 'source-committed', planSha256: request.planSha256, applied: receipt.games.length }));
    if (bridge) {
      await bridge.readBudget.close();
      bridge.readBudget = undefined;
    }
    if (scopedIndexProof) console.log(JSON.stringify(await queue()));
  } finally {
    await Promise.all([sql.end({ timeout: 3 }), bridge?.sql.end({ timeout: 3 }), bridge?.readBudget?.close()]);
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try { await main(process.env); }
  catch (error) {
    if (error instanceof D1ReadBudgetError) console.log(JSON.stringify({ outcome: 'administrative-read-budget-deferred', phase, reason: error.reason }));
    const trace = String(error?.stack ?? '').match(/(?:scripts|ops)\/[A-Za-z0-9_./-]+\.mjs:\d+:\d+/)?.[0];
    const status = String(error?.message ?? '').match(/\bHTTP [45]\d{2}\b/)?.[0];
    console.error('Reviewed Steam correction stopped during ' + phase, status ?? '', trace ?? '',
      'Resolve any emitted command ID in the protected journal before retrying.');
    process.exitCode = 1;
  }
}
