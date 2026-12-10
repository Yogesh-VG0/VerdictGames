import assert from "node:assert/strict";
import { createHmac, timingSafeEqual } from "node:crypto";
import { distributeDirtyBatch, verifyDirtyDistribution } from "./distribute-dirty-catalogue.mjs";
import { activatePlannedCatalogue } from "./plan-catalogue-generation.mjs";
import { migrationDigest } from "./reconcile-current-data.mjs";
import { renewScopedPublication } from "./renew-scoped-publication.mjs";
import { publicationEventsAvailable, publicationJournalWriteKey, publicationTransitionEventSchema, transitionJournal } from "./publication-transition-journal.mjs";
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
      /^dpl_[a-zA-Z0-9]{6,}$/.test(release.routingVersion ?? "")) &&
    until < successor.expiresAt && active.routingVersion === successor.routingVersion && sha.test(successor.workerContentEtag ?? "") &&
    Array.isArray(denied) && denied.length <= 50 && denied.every(id => uuid.test(id)) &&
    new Set(denied).size === denied.length && typeof canaries === "object" && canaries !== null &&
    (denied.length > 0 || Array.isArray(canaries.denied) && canaries.denied.length > 0),
  "Invalid hosted publication release or automatic window");
  const id = migrationDigest(candidate);
  if (candidate_sha256 !== undefined) assert.equal(candidate_sha256, id, "Queued candidate identity did not verify");
  return { candidate, id };
}

function matchesCertificate(state, release) {
  return state.generation === release.generation && state.manifestSha256 === release.generation &&
    state.epoch === release.epoch && state.pending === 0;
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

async function recoverClaim({ claim, candidate, envelope, journal, cloud, evidence, stage, clock }) {
  const { active, successor, kind } = candidate;
  if (clock() - Date.parse(claim.claim_utc) < 2 * minute) return { outcome: 'claim-settling' };
  stage('read outstanding deployment history and certificate');
  let [history, state] = await Promise.all([cloud.readDeploymentHistory(), cloud.readLedger()]);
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
    const [current, fresh] = await Promise.all([cloud.readDeployment(), cloud.readLedger()]);
    assert.ok(current === successor.workerVersion && matchesCertificate(fresh, active), 'Publication state moved before rollback');
    await promoteOnce(cloud, active.workerVersion, 'rollback');
    [history, state] = await Promise.all([cloud.readDeploymentHistory(), cloud.readLedger()]);
  }
  const reason = rollbackProof(history, claim, active, successor, clock());
  assert.ok(reason && matchesCertificate(state, active), 'Incomplete publication claim has ambiguous deployment history');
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

export async function runHostedPublication({ candidate, id, envelope, control, catalogue, ledger, hold, cloud, evidence,
  recoverOnly = false, stage = () => {}, clock = Date.now }) {
  const { active, successor, kind, from, until, plan } = candidate;
  assert.equal(id, migrationDigest(candidate), "Publication candidate changed");
  const previous = active.workerVersion;
  const target = successor.workerVersion;
  if (!await publicationEventsAvailable(control)) {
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
  const [live, current] = await Promise.all([cloud.readDeployment(), cloud.readLedger()]);
  if (live === target && matchesCertificate(current, successor)) {
    assert.ok(existing && !existing.recovered && existing.target === target && existing.candidate_sha256 === id,
      "Successor is live without its exact outstanding publication claim");
    if (existing.accepted_utc) return { outcome: "already-accepted", generation: successor.generation, workerVersion: target };
    stage('reconcile public acceptance');
    await evidence.verifyAcceptedSource(candidate);
    const routingVersion = await evidence.verifyLiveSuccessor(successor);
    assert.ok(routingVersion, "The live successor failed acceptance");
    const reviewedPresentation = reviewedPresentationReceipt(candidate);
    const receipt = { outcome: "reconciled", generation: successor.generation, workerVersion: target, routingVersion,
      ...(reviewedPresentation && { reviewedPresentation }) };
    const budgetKey = publicationJournalWriteKey({ purpose: "publication-acknowledgement", id, claimAt: existing.claim_utc }, clock());
    const budget = await hold({ batchSha256: budgetKey, writes: 1 });
    assert.ok(budget?.batchSha256 === budgetKey && budget.rows === 1, "Publication acknowledgement is outside its budget");
    stage('reconcile durable acknowledgement');
    await journal.accept(previous, target, id, existing.claim_utc, receipt, budget);
    return receipt;
  }
  if (existing && !existing.recovered) {
    assert.ok(!existing.accepted_utc, 'An accepted publication differs from the live state');
    stage('recover outstanding publication claim');
    return recoverClaim({ claim: existing, candidate, envelope, journal, cloud, evidence, stage, clock });
  }
  if (recoverOnly) return { outcome: 'recovery-not-required' };
  if (clock() < from || clock() >= until) return { outcome: "outside-window" };
  assert.ok(live === previous && matchesCertificate(current, active),
    "Incumbent deployment or visibility fence differs");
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
    assert.ok(plan?.expectedActive === active.generation && plan.generation === successor.generation &&
      plan.manifestSha256 === successor.generation && migrationDigest(plan.manifest) === successor.generation &&
      plan.manifest.epoch === successor.epoch && plan.manifest.expiresAt === successor.expiresAt &&
      plan.manifest.artifacts.static === successor.assetSha256 &&
      (plan.manifest.dirtySource?.projectionDigest ?? plan.manifest.sourceDigest) === successor.projectionSha256 &&
      plan.manifest.tombstonesSha256 === migrationDigest([...candidate.denied].sort()),
    "New generation differs from the certified plan");
    stage('verify staged generation');
    const admission = await evidence.verifyGeneration(candidate, await readEvidence(), { beforeClaim: true });
    if (admission === 'daily-limit') return { outcome: 'projection-quota-deferred', generation: successor.generation };
    if (await stageDistribution(catalogue, candidate, hold, clock)) return { outcome: "distribution-checkpointed" };
    stage('claim staged generation');
    assert.equal(await claim(8), true, "Publication claim unavailable or outside its write budget");
    stage('recheck staged generation and ingress');
    const preflight = await readEvidence();
    await evidence.verifyGeneration(candidate, preflight);
    assert.ok(clock() < Math.min(until, permit.deadline), "Generation budget or automatic window expired");
    assert.equal(await cloud.readDeployment(), previous, "Incumbent Worker changed after claiming");
    // The staged Worker blocks both old and new catalogue bytes until its exact
    // certificate is active. Never reopen an older certificate after drift.
    let activationStarted = false;
    try {
      await journal.intent(previous, permit);
      stage('promote staged Worker');
      await promoteOnce(cloud, target, kind);
      stage('verify activation fence');
      await evidence.verifyActivation(candidate, preflight);
      assert.ok(clock() < Math.min(until, permit.deadline), "Activation window expired after Worker promotion");
      stage('activate visibility certificate');
      await journal.intent(previous, permit, 'activation-intent');
      activationStarted = true;
      await activatePlannedCatalogue(ledger, plan, clock());
    } catch (error) {
      const [deployed, fence] = await Promise.all([cloud.readDeployment(), cloud.readLedger()]);
      // A timed-out D1 mutation may still commit. Leave the promoted Worker
      // fail-closed until its exact certificate can be read back.
      if (!activationStarted && deployed === target && fence.generation === active.generation && fence.manifestSha256 === active.generation &&
          fence.epoch === active.epoch && fence.pending === 0 && clock() < active.expiresAt &&
          await evidence.canRestoreWorker(active)) {
        await journal.intent(previous, permit, 'rollback-intent');
        await promoteOnce(cloud, previous, 'rollback');
      }
      throw error;
    }
    stage('read activated certificate');
    assert.ok(matchesCertificate(await cloud.readLedger(), successor), "New certificate did not verify");
    stage('verify public propagation');
    assert.equal(await evidence.verifyProduction(successor), true, "New generation failed production acceptance");
  }
  const reviewedPresentation = reviewedPresentationReceipt(candidate);
  const receipt = { outcome: "accepted", generation: successor.generation, workerVersion: target,
    ...(reviewedPresentation && { reviewedPresentation }) };
  stage('acknowledge accepted publication');
  await journal.accept(previous, target, id, permit.claimAt, receipt, permit);
  return receipt;
}
