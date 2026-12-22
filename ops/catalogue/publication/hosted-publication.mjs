import {validRoutingVersion} from './cloudflare-routing.mjs';
import {certificateGrant} from './certificate-recovery.mjs';
import assert from "node:assert/strict";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { distributeDirtyBatch, verifyDirtyDistribution } from "./distribute-dirty-catalogue.mjs";
import { activatePlannedCatalogue } from "./plan-catalogue-generation.mjs";
import { migrationDigest } from "./reconcile-current-data.mjs";
import { renewScopedPublication } from "./renew-scoped-publication.mjs";
import { publicationEventsAvailable, publicationJournalWriteKey, publicationTransitionEventSchema, transitionJournal } from "./publication-transition-journal.mjs";
import { matchesServingSuspension, servingCutoverBinding } from "./serving-catalogue-cutover.mjs";
import { reviewedPresentationReceipt } from "./reviewed-presentation-queue.mjs";

const sha = /^[0-9a-f]{64}$/;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const minute = 60_000;

export const hostedPublicationSchema = [
  `CREATE TABLE IF NOT EXISTS hosted_publication_candidate (
    slot INTEGER PRIMARY KEY CHECK (slot = 1), candidate_sha256 TEXT NOT NULL, body TEXT NOT NULL, signature TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS hosted_publication_transition (
    predecessor TEXT PRIMARY KEY, target TEXT NOT NULL, candidate_sha256 TEXT NOT NULL,
    claim_utc TEXT NOT NULL, accepted_utc TEXT, receipt TEXT,
    CHECK ((accepted_utc IS NULL) = (receipt IS NULL))
  ) WITHOUT ROWID`,
  publicationTransitionEventSchema,
];

export function publicationSignature(body, key) {
  assert.ok(Buffer.isBuffer(key) && key.length === 32, "Invalid publication signing key");
  assert.ok(typeof body === "string" && Buffer.byteLength(body) <= 750_000, "Invalid publication candidate size");
  return createHmac("sha256", key).update("verdictgames.catalogue-publication.v1\0").update(body).digest("hex");
}

export function openHostedPublication({ body, signature, candidate_sha256 }, key) {
  assert.ok(sha.test(signature ?? "") && timingSafeEqual(Buffer.from(signature, "hex"),
    Buffer.from(publicationSignature(body, key), "hex")), "Publication candidate signature did not verify");
  const candidate = JSON.parse(body);
  const { kind, active, successor, from, until, denied, canaries } = candidate;
  assert.ok(["renewal", "generation"].includes(kind) && Number.isSafeInteger(from) && Number.isSafeInteger(until) &&
    until > from && until - from <= 24 * 60 * minute && uuid.test(active?.workerVersion ?? "") &&
    uuid.test(successor?.workerVersion ?? "") && active.workerVersion !== successor.workerVersion &&
    [active, successor].every(release => ["generation", "assetSha256", "sitemapSha256", "projectionSha256",
      "sourceControlsSha256"].every(field => sha.test(release[field] ?? "")) &&
      Number.isSafeInteger(release.expiresAt) && Number.isSafeInteger(release.epoch) && release.epoch >= 0 &&
      validRoutingVersion(release.routingVersion ?? "")) &&
    until < successor.expiresAt && active.routingVersion === successor.routingVersion && sha.test(successor.workerContentEtag ?? "") &&
    Array.isArray(denied) && denied.length <= 50 && denied.every(id => uuid.test(id)) &&
    new Set(denied).size === denied.length && typeof canaries === "object" && canaries !== null &&
    (denied.length > 0 || Array.isArray(canaries.denied) && canaries.denied.length > 0),
  "Invalid hosted publication release or automatic window");
  validateWithdrawal(candidate);
  validateSteamPublication(candidate);
  servingCutoverBinding(candidate);
  const id = migrationDigest(candidate);
  if (candidate_sha256 !== undefined) assert.equal(candidate_sha256, id, "Queued candidate identity did not verify");
  return { candidate, id };
}

export function matchesCertificate(state, release) {
  return state.generation === release.generation && state.manifestSha256 === release.generation &&
    state.epoch === release.epoch && state.pending === 0;
}

export function matchesPublicationPredecessor(state, candidate) {
  const { active, successor, withdrawal, replacement } = candidate;
  if (!withdrawal && !steamSourceTransition(candidate)) return matchesCertificate(state, active);
  // A settled source command advances the epoch twice. The old generation
  // remains the CAS predecessor but has no certificate at this epoch.
  return state.generation === (replacement?.ledgerGeneration ?? active.generation) && state.manifestSha256 === null &&
    state.epoch === successor.epoch && state.pending === 0;
}

function steamSourceTransition(candidate) {
  const score = candidate.plan?.manifest?.steamScoreCorrection;
  return score?.purpose === "successor" ? score : null;
}

function validateSteamPublication(candidate) {
  const score = candidate.plan?.manifest?.steamScoreCorrection;
  if (!score) return;
  const { active, successor, kind, withdrawal, source, plan } = candidate;
  assert.ok(kind === "generation" && !withdrawal && !candidate.replacement && uuid.test(score.actorId ?? "") &&
    sha.test(score.planSha256 ?? "") && Array.isArray(score.gameIds) && score.gameIds.length >= 1 &&
    score.gameIds.length <= 5 && score.gameIds.every(id => uuid.test(id)) &&
    JSON.stringify(score.gameIds) === JSON.stringify([...new Set(score.gameIds)].sort()) &&
    source?.kind === "frozen-projection" && source.complete === true &&
    !plan.manifest.dirtySource && !plan.manifest.providerRefresh && !plan.manifest.providerMetadata && !plan.manifest.discovery &&
    (score.purpose === "successor" && successor.epoch === active.epoch + 2 ||
      score.purpose === "recovery" && successor.epoch === active.epoch),
  "Steam publication requires the exact reviewed scope and its source epoch");
}

function validateWithdrawal(candidate) {
  const { withdrawal, active, successor, denied, canaries, source, plan, replacement } = candidate;
  assert.ok(!replacement || withdrawal, 'A replacement requires an exact settled withdrawal');
  if (!withdrawal) return;
  const manifest = plan?.manifest;
  const recoveryUntil = withdrawal.recoveryUntil ?? candidate.until;
  const epochValid = replacement
    ? successor.epoch > active.epoch && sha.test(replacement.ledgerGeneration ?? '') &&
      sha.test(replacement.priorCandidate ?? '') && uuid.test(replacement.deployment?.id ?? '') &&
      uuid.test(replacement.deployment?.version ?? '') && replacement.deployment.version !== successor.workerVersion &&
      Number.isFinite(Date.parse(replacement.claimedAt ?? ''))
    : successor.epoch === active.epoch + 2;
  assert.ok(candidate.kind === "generation" && epochValid &&
    Number.isSafeInteger(recoveryUntil) && recoveryUntil >= candidate.until &&
    recoveryUntil <= candidate.until + 60 * minute && recoveryUntil < successor.expiresAt &&
    (replacement || successor.sitemapSha256 !== active.sitemapSha256 && successor.assetSha256 !== active.assetSha256) &&
    source?.kind === "frozen-projection" && source.complete === true &&
    source.controlsSha256 === successor.sourceControlsSha256 &&
    manifest && !manifest.providerRefresh && !manifest.providerMetadata && !manifest.discovery && !manifest.dirtySource &&
    sha.test(manifest.artifacts?.d1 ?? "") && sha.test(manifest.visibleIdentitySha256 ?? "") &&
    uuid.test(withdrawal.commandId ?? "") && sha.test(withdrawal.receiptSha256 ?? "") &&
    Array.isArray(withdrawal.targets) && withdrawal.targets.length >= 1 && withdrawal.targets.length <= 20 &&
    withdrawal.targets.every(target => target && uuid.test(target.id ?? "") && /^[a-z0-9-]{1,100}$/.test(target.slug ?? "") &&
      denied.includes(target.id) && canaries.denied?.includes("/game/" + target.slug)) &&
    new Set(withdrawal.targets.map(target => target.id)).size === withdrawal.targets.length &&
    new Set(withdrawal.targets.map(target => target.slug)).size === withdrawal.targets.length,
  "The signed withdrawal transition does not bind an exact settlement and replacement");
}

export async function verifyPublicationDeployment(cloud, candidate) {
  const { active, replacement } = candidate;
  if (!replacement) {
    assert.equal(await cloud.readDeployment(), active.workerVersion, 'Incumbent Worker changed');
    return;
  }
  const [latest] = await cloud.readDeploymentHistory();
  assert.ok(latest?.id === replacement.deployment.id && latest.version === replacement.deployment.version,
    'Reviewed replacement deployment changed');
}

export async function verifyWithdrawalSettlement(control, candidate) {
  const { withdrawal } = candidate;
  if (!withdrawal) return;
  const row = await control.prepare(`SELECT outcome,receipt_sha256,hidden_games_json,
    (SELECT json_group_array(game_id) FROM source_hidden_game WHERE command_id=b.command_id) AS durable_ids
    FROM source_mutation_barrier AS b WHERE command_id=?`).bind(withdrawal.commandId).first();
  const expected = withdrawal.targets.map(target => target.id).sort();
  const digest = migrationDigest(expected);
  assert.ok(row?.outcome === "committed" && row.receipt_sha256 === withdrawal.receiptSha256 &&
    migrationDigest(JSON.parse(row.durable_ids).sort()) === digest &&
    migrationDigest(JSON.parse(row.hidden_games_json).sort()) === digest,
  "The durable withdrawal receipt differs from the signed targets");
}

export async function verifyPublicationSourceSettlement(control, candidate) {
  await verifyWithdrawalSettlement(control, candidate);
  const score = steamSourceTransition(candidate);
  if (!score) return;
  const { actorId: actor, gameIds, planSha256 } = score;
  const targets = { games: gameIds };
  // This is the same payload encoding used by the guarded source command.
  const payload = createHash("sha256").update(JSON.stringify(["steam-score-correction", gameIds, { planSha256 }])).digest("hex");
  const digest = migrationDigest({ actor, payload, targets });
  const row = await control.prepare(`SELECT command_id,intent_sha256,automation_intent,receipt_sha256,
    deleted_games_json,hidden_games_json,reserved_at FROM source_mutation_barrier
    WHERE outcome='committed' ORDER BY length(source_xid) DESC, source_xid DESC LIMIT 1`).bind().first();
  const intent = JSON.parse(row?.automation_intent ?? "null");
  assert.ok(row && sha.test(row.receipt_sha256 ?? "") && row.intent_sha256 === digest &&
    Number.isSafeInteger(row.reserved_at) && (row.reserved_at + 1) * 1000 > candidate.from &&
    row.reserved_at * 1000 < candidate.until &&
    JSON.stringify(JSON.parse(row.deleted_games_json)) === "[]" &&
    JSON.stringify(JSON.parse(row.hidden_games_json)) === "[]" &&
    intent?.id === row.command_id && intent.actor === actor && intent.digest === digest &&
    migrationDigest(intent.targets) === migrationDigest(targets),
  "The current committed source barrier differs from the signed Steam plan");
}

const generationPromotion = 'Promote the certified catalogue generation';
const incumbentRestoration = 'Restore the certified catalogue incumbent';

function rollbackProof(history, claim, active, successor, now) {
  const [latest, attempted, before] = history;
  const since = Date.parse(claim.claim_utc);
  if (!Number.isFinite(since) || !latest || latest.createdAt > now || latest.version !== active.workerVersion ||
      new Set(history.map(row => row.id)).size !== history.length) return null;
  if (claim.managed && !claim.intent && latest.createdAt < since) return 'before-promotion';
  if ((!claim.managed || claim.intent) && attempted?.version === successor.workerVersion && before?.version === active.workerVersion &&
      attempted.operation === generationPromotion && (latest.operation === incumbentRestoration || !claim.managed && latest.operation === generationPromotion) &&
      before.createdAt < since && since <= attempted.createdAt && attempted.createdAt < latest.createdAt) return 'rolled-back';
  return null;
}

async function finishServingRollback({ claim, candidate, envelope, journal, cloud, ledger, evidence, stage, clock, servingPermit, claimPermit }) {
  const { release, manifest } = candidate.servingRollback;
  assert.ok(claim?.managed && claim.intent && !claim.activation_intent && clock() < release.expiresAt,
    'A serving rollback needs the exact interrupted claim before certificate activation');
  let [worker, state] = await Promise.all([cloud.readDeployment(), cloud.readLedger()]);
  if (worker !== release.workerVersion || !matchesCertificate(state, release)) {
    assert.ok(matchesServingSuspension(state, candidate) &&
      (worker === candidate.successor.workerVersion || worker === release.workerVersion),
    'The serving rollback no longer owns its suspended incumbent');
    stage('verify signed serving rollback');
    await evidence.verifyServingRollback(candidate);
    const permit = claimPermit?.claimAt === claim.claim_utc && clock() < claimPermit.deadline
      ? claimPermit : await journal.reserveRollback(candidate.active.workerVersion, claim, 6);
    if (!claim.rollback_intent) await journal.intent(candidate.active.workerVersion, permit, 'rollback-intent');
    await evidence.rollbackServing(candidate, servingPermit);
    await evidence.verifyServingRestored(candidate, true);
    [worker, state] = await Promise.all([cloud.readDeployment(), cloud.readLedger()]);
    assert.ok(matchesServingSuspension(state, candidate) &&
      (worker === candidate.successor.workerVersion || worker === release.workerVersion) &&
      clock() < Math.min(release.expiresAt, permit.deadline), 'The serving rollback fence changed');
    if (worker !== release.workerVersion) await promoteOnce(cloud, release.workerVersion, 'rollback');
    [worker, state] = await Promise.all([cloud.readDeployment(), cloud.readLedger()]);
    assert.ok(worker === release.workerVersion && matchesServingSuspension(state, candidate) &&
      clock() < Math.min(release.expiresAt, permit.deadline), 'The signed rollback Worker did not verify');
    await activatePlannedCatalogue(ledger, { manifest, generation: release.generation, manifestSha256: release.generation,
      expectedActive: candidate.active.generation }, clock());
  }
  assert.ok((await journal.read(candidate.active.workerVersion))?.rollback_intent &&
    matchesCertificate(await cloud.readLedger(), release), 'The serving rollback certificate did not verify');
  await evidence.verifyServingRestored(candidate, true);
  await evidence.archiveServingSuspension(candidate, release);
  assert.equal(await evidence.verifyServingRollbackProduction(release), true, 'Serving rollback failed public acceptance');
  await journal.recover(candidate.active.workerVersion, claim,
    { reason: 'signed-serving-rollback', generation: release.generation, workerVersion: release.workerVersion }, envelope);
  return { outcome: 'serving-cutover-rolled-back', generation: release.generation, workerVersion: release.workerVersion };
}

async function recoverClaim({ claim, candidate, envelope, journal, cloud, control, ledger, evidence, stage, clock }) {
  const { active, successor, kind } = candidate;
  if (clock() - Date.parse(claim.claim_utc) < 2 * minute) return { outcome: 'claim-settling' };
  stage('read outstanding deployment history and certificate');
  let [history, state] = await Promise.all([cloud.readDeploymentHistory(), cloud.readLedger()]);
  const serving = servingCutoverBinding(candidate);
  if (serving && !claim.activation_intent && matchesServingSuspension(state, candidate)) {
    return finishServingRollback({ claim, candidate, envelope, journal, cloud, ledger, evidence, stage, clock });
  }
  const matchesPending = fence => serving ? matchesServingSuspension(fence, candidate) : matchesPublicationPredecessor(fence, candidate);
  if (candidate.withdrawal || steamSourceTransition(candidate) || serving && claim.activation_intent) {
    const reason = candidate.replacement && history[0]?.id !== candidate.replacement.deployment.id ? null :
      rollbackProof(history, claim, { ...active, workerVersion: candidate.replacement?.deployment.version ?? active.workerVersion },
        successor, clock());
    const [latest, prior] = history;
    const claimedAt = Date.parse(claim.claim_utc);
    const recoveryUntil = candidate.withdrawal?.recoveryUntil ?? candidate.until;
    const interruptedActivation = claim.managed && claim.intent && !claim.activation_retried && !claim.rollback_intent &&
      latest?.version === successor.workerVersion && latest.operation === generationPromotion &&
      prior?.version === (candidate.replacement?.deployment.version ?? active.workerVersion) &&
      (!candidate.replacement || prior.id === candidate.replacement.deployment.id) &&
      latest.id !== prior.id && prior.createdAt < claimedAt &&
      latest.createdAt >= claimedAt && latest.createdAt < candidate.until && latest.createdAt <= clock() && clock() < recoveryUntil;
    assert.ok((!serving && reason === 'before-promotion' || interruptedActivation) && matchesPending(state),
      'The interrupted activation requires exact successor recovery. The incumbent certificate stays fenced');
    await verifyPublicationSourceSettlement(control, candidate);
    const proofs = await evidence.read(candidate);
    await evidence.verifyGeneration(candidate, proofs);
    const [confirmed, fresh] = await Promise.all([cloud.readDeploymentHistory(), cloud.readLedger()]);
    assert.ok(migrationDigest(confirmed) === migrationDigest(history) && matchesPending(fresh),
      'Publication state moved before recording recovery');
    if (interruptedActivation) {
      stage('verify interrupted withdrawal activation');
      const budget = await journal.reserveWithdrawalActivation(active.workerVersion, claim);
      await evidence.verifyActivation(candidate, proofs);
      if (serving) await evidence.verifyServingForActivation(candidate);
      await verifyPublicationSourceSettlement(control, candidate);
      assert.ok(clock() < Math.min(recoveryUntil, budget.deadline), 'Withdrawal recovery window expired');
      // Only the caller that records the unique D1 intent can send activation.
      if (claim.activation_intent) await journal.retryWithdrawalActivation(active.workerVersion, claim, budget);
      else await journal.intent(active.workerVersion, budget, 'activation-intent');
      assert.ok(clock() < Math.min(recoveryUntil, budget.deadline), 'Withdrawal recovery window expired');
      await activatePlannedCatalogue(ledger, candidate.plan, clock());
      assert.ok(matchesCertificate(await cloud.readLedger(), successor), 'Recovered withdrawal certificate did not verify');
      if (serving && !candidate.predecessorPages) await evidence.archiveServingSuspension(candidate, successor);
      const routingVersion = await evidence.verifyLiveSuccessor(successor);
      assert.ok(routingVersion, 'Recovered successor failed public acceptance');
      const receipt = { outcome: candidate.withdrawal ? 'withdrawal-activation-recovered' : 'reconciled', generation: successor.generation,
        workerVersion: successor.workerVersion, routingVersion };
      await journal.accept(active.workerVersion, successor.workerVersion, claim.candidate_sha256, claim.claim_utc, receipt, budget);
      return receipt;
    }
    await journal.recover(active.workerVersion, claim, { reason, history, fence: fresh, source: proofs.source }, envelope);
    return { outcome: candidate.withdrawal ? 'withdrawal-claim-recovered' : 'steam-claim-recovered',
      reason, generation: active.generation, workerVersion: active.workerVersion };
  }
  assert.ok(matchesCertificate(state, active) && clock() < active.expiresAt,
    'Incomplete publication claim has a different visibility fence');
  // An interrupted process can leave the successor live before its certificate.
  // The recorded promotion and a still-current incumbent fence allow one rollback.
  if (kind === 'generation' && claim.intent && !claim.rollback_intent && !claim.activation_intent &&
      history[0]?.version === successor.workerVersion &&
      history[0]?.operation === generationPromotion &&
      history[1]?.version === active.workerVersion && history[1].createdAt < Date.parse(claim.claim_utc) &&
      Date.parse(claim.claim_utc) <= history[0].createdAt && history[0].createdAt <= clock()) {
    stage('verify interrupted deployment rollback');
    await evidence.verifyRecovery(active, { inactive: true });
    const budget = await journal.reserveRollback(active.workerVersion, claim);
    await journal.intent(active.workerVersion, budget, 'rollback-intent');
    if (serving) await evidence.verifyServingRestored(candidate);
    const [current, fresh] = await Promise.all([cloud.readDeployment(), cloud.readLedger()]);
    assert.ok(current === successor.workerVersion && matchesCertificate(fresh, active), 'Publication state moved before rollback');
    await promoteOnce(cloud, active.workerVersion, 'rollback');
    [history, state] = await Promise.all([cloud.readDeploymentHistory(), cloud.readLedger()]);
  }
  const reason = rollbackProof(history, claim, active, successor, clock());
  assert.ok(reason && matchesCertificate(state, active), 'Incomplete publication claim has ambiguous deployment history');
  if (serving) await evidence.verifyServingRestored(candidate);
  stage('verify recovery source controls and incumbent routes');
  const source = await evidence.verifyRecovery(active);
  stage('confirm recovery fence and record claim history');
  const [confirmed, fresh] = await Promise.all([cloud.readDeploymentHistory(), cloud.readLedger()]);
  assert.ok(migrationDigest(confirmed) === migrationDigest(history) && matchesCertificate(fresh, active),
    'Publication state moved before recording recovery');
  await journal.recover(active.workerVersion, claim, { reason, history, fence: fresh, source }, envelope);
  return { outcome: 'transition-recovered', reason, generation: active.generation, workerVersion: active.workerVersion };
}

async function stageDistribution(db, candidate, hold, clock) {
  const expected = candidate.plan.manifest.dirtySource?.distributionReceipt;
  if (!expected) return false;
  const distribution = candidate.distribution;
  assert.ok(distribution && expected.distribution === distribution.distribution &&
    expected.projectionDigest === candidate.successor.projectionSha256 &&
    Number.isSafeInteger(distribution.batches) && distribution.batches >= 0 && distribution.batches <= 80,
  "Distribution differs from the certified projection");
  const { results } = await db.prepare("SELECT ordinal FROM dirty_delta_batch_v1 WHERE distribution=? ORDER BY ordinal LIMIT 81")
    .bind(distribution.distribution).all();
  const existing = new Set(results.map(row => row.ordinal));
  const pending = Array.from({ length: distribution.batches }, (_, ordinal) => ordinal).filter(ordinal => !existing.has(ordinal));
  for (const ordinal of pending.slice(0, 2)) {
    await distributeDirtyBatch(db, distribution, ordinal, async ({ writes }) => {
      const key = migrationDigest({ distribution: distribution.distribution, ordinal, writes });
      const budget = await hold({ batchSha256: key, writes });
      return budget?.batchSha256 === key && budget.rows === writes && clock() < budget.deadline;
    });
  }
  if (pending.length > 2) return true;
  assert.deepEqual(await verifyDirtyDistribution(db, distribution), expected, "Staged D1 distribution readback differs");
  return false;
}

/** Cloudflare may commit a promotion before the response is lost. Recover that
 * exact deployment by readback. Never resend an unknown production mutation. */
async function promoteOnce(cloud, version, kind) {
  try {
    await cloud.promote(version, kind);
  } catch {
    assert.equal(await cloud.readDeployment(), version, "Unconfirmed deployment; reconcile without replay");
  }
  assert.equal(await cloud.readDeployment(), version, "Cloudflare has not made the exact successor live");
}

export async function runHostedPublication({ candidate, id, envelope, pairedRoutes, control, catalogue, ledger, hold, cloud, evidence,
  recoverOnly = false, reconcileUntil, resumeCertificate = false, stage = () => {}, clock = Date.now }) {
  const { active, successor, kind, from, until, plan } = candidate;
  assert.equal(id, migrationDigest(candidate), "Publication candidate changed");
  validateWithdrawal(candidate);
  validateSteamPublication(candidate);
  const serving = servingCutoverBinding(candidate);
  const previous = active.workerVersion;
  const target = successor.workerVersion;
  const reconciling = reconcileUntil !== undefined;
  if (resumeCertificate) assert.ok(reconciling && recoverOnly && pairedRoutes && serving &&
    candidate.servingRollback.previousBridge && candidate.servingRollback.tableGeneration &&
    candidate.predecessorPages && candidate.kind === 'generation' && !candidate.withdrawal &&
    !candidate.replacement && !steamSourceTransition(candidate) && active.epoch === successor.epoch &&
    active.projectionSha256 === successor.projectionSha256 && active.assetSha256 === successor.assetSha256);
  const checkReconciliation = () => {
    if (reconciling) assert.ok(recoverOnly && (candidate.withdrawal || serving && candidate.servingRollback?.previousBridge) && Number.isSafeInteger(reconcileUntil) &&
      (reconcileUntil <= until || (() => {
        const grant = certificateGrant(candidate,clock());
        return grant?.until === reconcileUntil && grant.acknowledgeOnly === !resumeCertificate &&
          pairedRoutes && serving && candidate.servingRollback.previousBridge && candidate.predecessorPages;
      })()) &&
      clock() < reconcileUntil, 'Invalid or expired reconciliation window');
  };
  checkReconciliation();
  if (!await publicationEventsAvailable(control)) {
    assert.ok(!reconciling, 'Reconciliation requires an existing publication journal');
    const batchSha256 = publicationJournalWriteKey({ purpose: 'provision-publication-transition-journal' }, clock());
    const permit = await hold({ batchSha256, writes: 4 });
    if (permit?.batchSha256 === batchSha256 && permit.rows === 4 && clock() < permit.deadline) {
      await control.prepare(publicationTransitionEventSchema).bind().all();
    }
    assert.ok(await publicationEventsAvailable(control), 'Publication transition journal provisioning is unavailable');
  }
  const journal = transitionJournal(control, hold, clock);
  const existing = await journal.read(previous);
  if (existing && !existing.recovered) assert.ok(existing.target === target && existing.candidate_sha256 === id,
    "Another publication owns the incumbent version");
  stage('read live publication state');
  const live = await cloud.readDeployment();
  let current = await cloud.readLedger();
  if (resumeCertificate) {
    // The Worker and gateway are already promoted. Only the exact managed
    // claim may consume its single activation retry. Never resend a deployment.
    const claimed = Date.parse(existing?.claim_utc);
    assert.ok(existing?.managed && existing.intent && existing.activation_intent &&
      !existing.activation_retried && !existing.accepted_utc && !existing.rollback_intent && !existing.recovered &&
      live === target && matchesPublicationPredecessor(current,candidate) && claimed >= from &&
      clock() - claimed >= 2 * minute && clock() < active.expiresAt);
    stage('verify promoted pair before certificate recovery');
    const history = await cloud.readDeploymentHistory();
    const [next,prior] = history;
    assert.ok(next.version === target && next.operation === generationPromotion &&
      prior.version === previous && prior.id !== next.id && prior.createdAt < claimed &&
      next.createdAt >= claimed && next.createdAt <= clock());
    await verifyPublicationSourceSettlement(control,candidate);
    await evidence.verifyPendingPair(candidate);
    await verifyPublicationSourceSettlement(control,candidate);
    assert.equal(migrationDigest(await cloud.readDeploymentHistory()),migrationDigest(history));
    assert.ok(matchesPublicationPredecessor(await cloud.readLedger(),candidate));
    checkReconciliation();
    const permit = await journal.reserveWithdrawalActivation(previous,existing);
    await journal.retryWithdrawalActivation(previous,existing,permit);
    checkReconciliation();
    assert.ok(clock()<Math.min(active.expiresAt,permit.deadline));
    stage('resume verified pair certificate');
    await activatePlannedCatalogue(ledger,plan,clock());
    current = await cloud.readLedger();
    assert.equal(await cloud.readDeployment(),target);
  }
  if (reconciling) assert.ok(existing?.managed && existing.intent && existing.activation_intent &&
    !existing.accepted_utc && !existing.rollback_intent && !existing.recovered &&
    live === target && matchesCertificate(current, successor),
    'Reconciliation requires the exact unaccepted live successor');
  if (serving && live === candidate.servingRollback.release.workerVersion &&
      matchesCertificate(current, candidate.servingRollback.release)) {
    assert.ok(existing && existing.target === target && existing.candidate_sha256 === id && !existing.accepted_utc,
      'Serving rollback is live without its matching publication claim');
    if (existing.recovered) return { outcome: 'serving-cutover-rolled-back',
      generation: candidate.servingRollback.release.generation, workerVersion: live };
    return finishServingRollback({ claim: existing, candidate, envelope, journal, cloud, ledger, evidence, stage, clock });
  }
  if (live === target && matchesCertificate(current, successor)) {
    assert.ok(existing && !existing.recovered && existing.target === target && existing.candidate_sha256 === id,
      "Successor is live without its exact outstanding publication claim");
    if (existing.accepted_utc) return { outcome: "already-accepted", generation: successor.generation, workerVersion: target };
    stage('reconcile public acceptance');
    await verifyPublicationSourceSettlement(control, candidate);
    await evidence.verifyAcceptedSource(candidate);
    if (serving && !candidate.predecessorPages) await evidence.archiveServingSuspension(candidate, successor);
    const routingVersion = await evidence.verifyLiveSuccessor(successor);
    assert.ok(routingVersion, "The live successor failed acceptance");
    const reviewedPresentation = reviewedPresentationReceipt(candidate);
    const receipt = { outcome: "reconciled", generation: successor.generation, workerVersion: target, routingVersion,
      ...(reviewedPresentation && { reviewedPresentation }) };
    const budgetKey = publicationJournalWriteKey({ purpose: "publication-acknowledgement", id, claimAt: existing.claim_utc }, clock());
    const budget = await hold({ batchSha256: budgetKey, writes: 1 });
    assert.ok(budget?.batchSha256 === budgetKey && budget.rows === 1, "Publication acknowledgement is outside its budget");
    checkReconciliation();
    stage('reconcile durable acknowledgement');
    await journal.accept(previous, target, id, existing.claim_utc, pairedRoutes ? {...receipt,pairedRoutes} : receipt, budget);
    return receipt;
  }
  if (existing && !existing.recovered) {
    assert.ok(!existing.accepted_utc, 'An accepted publication differs from the live state');
    stage('recover outstanding publication claim');
    return recoverClaim({ claim: existing, candidate, envelope, journal, cloud, control, ledger, evidence, stage, clock });
  }
  if (recoverOnly) return { outcome: 'recovery-not-required' };
  if (clock() < from || clock() >= until) return { outcome: "outside-window" };
  assert.ok(live === (candidate.replacement?.deployment.version ?? previous) && matchesPublicationPredecessor(current, candidate),
    "Incumbent deployment or visibility fence differs");
  if (candidate.replacement) await verifyPublicationDeployment(cloud, candidate);
  let permit;
  const claim = async writes => {
    permit = await journal.claim(previous, target, id, writes + 4, existing);
    return Boolean(permit);
  };
  const readEvidence = () => evidence.read(candidate);
  if (kind === "renewal") {
    stage('verify renewal and claim');
    await renewScopedPublication({ active, successor, readEvidence,
      readDeployment: () => cloud.readDeployment(), claim: () => claim(3),
      promote: async version => {
        assert.ok(clock() < Math.min(until, permit.deadline), "Renewal budget or automatic window expired");
        await journal.intent(previous, permit);
        stage('promote renewal Worker');
        await cloud.promote(version, kind);
      }, verifyProduction: evidence.verifyProduction, now: clock });
  } else {
    assert.ok(plan?.expectedActive === (candidate.replacement?.ledgerGeneration ?? active.generation) &&
      plan.generation === successor.generation &&
      plan.manifestSha256 === successor.generation && migrationDigest(plan.manifest) === successor.generation &&
      plan.manifest.epoch === successor.epoch && plan.manifest.expiresAt === successor.expiresAt &&
      plan.manifest.artifacts.static === successor.assetSha256 &&
      (plan.manifest.dirtySource?.projectionDigest ?? plan.manifest.sourceDigest) === successor.projectionSha256 &&
      plan.manifest.tombstonesSha256 === migrationDigest([...candidate.denied].sort()),
    "New generation differs from the certified plan");
    stage('verify staged generation');
    await verifyPublicationSourceSettlement(control, candidate);
    const admission = await evidence.verifyGeneration(candidate, await readEvidence(), { beforeClaim: true });
    if (admission === 'daily-limit') return { outcome: 'projection-quota-deferred', generation: successor.generation };
    if (await stageDistribution(catalogue, candidate, hold, clock)) return { outcome: "distribution-checkpointed" };
    const servingPermit = serving && await evidence.reserveServing(candidate);
    if (serving && !servingPermit) return { outcome: 'serving-cutover-quota-deferred', generation: successor.generation };
    stage('claim staged generation');
    assert.equal(await claim(8), true, "Publication claim unavailable or outside its write budget");
    stage('recheck staged generation and ingress');
    const preflight = await readEvidence();
    await verifyPublicationSourceSettlement(control, candidate);
    assert.ok(matchesPublicationPredecessor(preflight.ledger, candidate), "Visibility changed before promotion");
    await evidence.verifyGeneration(candidate, preflight);
    assert.ok(clock() < Math.min(until, permit.deadline), "Generation budget or automatic window expired");
    await verifyPublicationDeployment(cloud, candidate);
    // The staged Worker blocks both old and new catalogue bytes until its exact
    // certificate is active. Never reopen an older certificate after drift.
    let activationStarted = false;
    try {
      await journal.intent(previous, permit);
      if (candidate.replacement) await verifyPublicationDeployment(cloud, candidate);
      stage('promote staged Worker');
      await promoteOnce(cloud, target, kind);
      stage('verify activation fence');
      await evidence.verifyActivation(candidate, preflight);
      await verifyPublicationSourceSettlement(control, candidate);
      assert.ok(clock() < Math.min(until, permit.deadline), "Activation window expired after Worker promotion");
      if (serving) {
        if (!candidate.predecessorPages) {
          stage('suspend incumbent serving certificate');
          await evidence.suspendServing(candidate);
        }
        stage('swap verified serving tables');
        await evidence.activateServing(candidate, servingPermit);
        await evidence.verifyServingForActivation(candidate);
        assert.ok(clock() < Math.min(until, permit.deadline), "Serving cutover window expired before the certificate");
        // A lost intent response can leave a durable marker. Once attempted,
        // only the journal can authorize recovery of the exact successor.
        activationStarted = true;
      }
      stage('activate visibility certificate');
      await journal.intent(previous, permit, 'activation-intent');
      activationStarted = true;
      if (candidate.predecessorPages) {
        assert.ok(serving && candidate.servingRollback.tableGeneration);
        await evidence.switchLiveGateway(candidate);
        await verifyPublicationSourceSettlement(control,candidate);
        assert.ok(clock()<Math.min(until, permit.deadline));
      }
      await activatePlannedCatalogue(ledger, plan, clock());
    } catch (error) {
      const [deployed, fence] = await Promise.all([cloud.readDeployment(), cloud.readLedger()]);
      if (serving && !activationStarted && deployed === target && matchesServingSuspension(fence, candidate)) {
        return finishServingRollback({ claim: await journal.read(previous), candidate, envelope, journal, cloud, ledger,
          evidence, stage, clock, servingPermit, claimPermit: permit });
      }
      // A timed-out D1 mutation may still commit. Leave the promoted Worker
      // fail-closed until its exact certificate can be read back.
      if (!candidate.withdrawal && !steamSourceTransition(candidate) && !activationStarted && deployed === target &&
          fence.generation === active.generation && fence.manifestSha256 === active.generation &&
          fence.epoch === active.epoch && fence.pending === 0 && clock() < active.expiresAt &&
          await evidence.canRestoreWorker(active)) {
        await journal.intent(previous, permit, 'rollback-intent');
        if (serving) await evidence.verifyServingRestored(candidate);
        const [checked, state] = await Promise.all([cloud.readDeployment(), cloud.readLedger()]);
        assert.ok(checked === target && matchesCertificate(state, active), 'The incumbent rollback fence changed');
        await promoteOnce(cloud, previous, 'rollback');
      }
      throw error;
    }
    stage('read activated certificate');
    assert.ok(matchesCertificate(await cloud.readLedger(), successor), "New certificate did not verify");
    if (serving && !candidate.predecessorPages) await evidence.archiveServingSuspension(candidate, successor);
    stage('verify public propagation');
    assert.equal(await evidence.verifyProduction(successor), true, "New generation failed production acceptance");
  }
  const reviewedPresentation = reviewedPresentationReceipt(candidate);
  const routed = candidate.plan?.manifest?.withdrawalRoutingHandoff || candidate.servingRollback?.previousBridge;
  const routePin = routed
    ? await evidence.confirmedRoute(successor) : undefined;
  if (routed)
    assert.match(routePin, /^cf_[a-f0-9]{64}$/);
  const receipt = { outcome: "accepted", generation: successor.generation, workerVersion: target,
    ...(routePin && {routingVersion:routePin}),
    ...(reviewedPresentation && { reviewedPresentation }) };
  stage('acknowledge accepted publication');
  await journal.accept(previous, target, id, permit.claimAt, pairedRoutes ? {...receipt,pairedRoutes} : receipt, permit);
  return receipt;
}
