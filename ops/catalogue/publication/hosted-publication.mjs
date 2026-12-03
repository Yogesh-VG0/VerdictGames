import assert from "node:assert/strict";
import { createHmac, timingSafeEqual } from "node:crypto";
import { distributeDirtyBatch, verifyDirtyDistribution } from "./distribute-dirty-catalogue.mjs";
import { activatePlannedCatalogue } from "./plan-catalogue-generation.mjs";
import { migrationDigest } from "./reconcile-current-data.mjs";
import { renewScopedPublication } from "./renew-scoped-publication.mjs";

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

function transitionJournal(db, hold, clock) {
  return {
    read: previous => db.prepare("SELECT target, candidate_sha256, accepted_utc FROM hosted_publication_transition WHERE predecessor=?")
      .bind(previous).first(),
    async claim(previous, target, id, writes) {
      const holdKey = migrationDigest({ purpose: "publication-claim", previous, target, id });
      const budget = await hold({ batchSha256: holdKey, writes });
      if (budget?.batchSha256 !== holdKey || budget.rows !== writes || clock() >= budget.deadline) return null;
      const row = await db.prepare(`INSERT INTO hosted_publication_transition(predecessor,target,candidate_sha256,claim_utc)
        SELECT ?,?,?,? WHERE EXISTS (SELECT 1 FROM hosted_publication_candidate WHERE slot=1 AND candidate_sha256=?)
        ON CONFLICT(predecessor) DO NOTHING RETURNING predecessor`)
        .bind(previous, target, id, new Date(clock()).toISOString(), id).first();
      return row?.predecessor === previous ? budget : null;
    },
    async accept(previous, target, id, receipt, permit) {
      assert.ok(permit && clock() < permit.deadline, "Publication acknowledgement needs budgeted reconciliation");
      const result = await db.prepare(`UPDATE hosted_publication_transition SET accepted_utc=?, receipt=?
        WHERE predecessor=? AND target=? AND candidate_sha256=? AND accepted_utc IS NULL RETURNING target`)
        .bind(new Date(clock()).toISOString(), JSON.stringify(receipt), previous, target, id).first();
      assert.equal(result?.target, target, "Exact publication acknowledgement was not committed");
    },
  };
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

export async function runHostedPublication({ candidate, id, control, catalogue, ledger, hold, cloud, evidence, clock = Date.now }) {
  const { active, successor, kind, from, until, plan } = candidate;
  assert.equal(id, migrationDigest(candidate), "Publication candidate changed");
  const previous = active.workerVersion;
  const target = successor.workerVersion;
  const journal = transitionJournal(control, hold, clock);
  const existing = await journal.read(previous);
  if (existing) assert.ok(existing.target === target && existing.candidate_sha256 === id,
    "Another publication owns the incumbent version");
  const [live, current] = await Promise.all([cloud.readDeployment(), cloud.readLedger()]);
  if (live === target && current.generation === successor.generation && current.epoch === successor.epoch &&
      current.manifestSha256 === successor.generation && current.pending === 0) {
    assert.ok(existing, "Successor is live without a durable publication claim");
    if (existing.accepted_utc) return { outcome: "already-accepted", generation: successor.generation, workerVersion: target };
    assert.equal(await evidence.verifyProduction(successor), true, "The live successor failed acceptance");
    const receipt = { outcome: "reconciled", generation: successor.generation, workerVersion: target };
    const budgetKey = migrationDigest({ purpose: "publication-acknowledgement", id });
    const budget = await hold({ batchSha256: budgetKey, writes: 1 });
    assert.ok(budget?.batchSha256 === budgetKey && budget.rows === 1, "Publication acknowledgement is outside its budget");
    await journal.accept(previous, target, id, receipt, budget);
    return receipt;
  }
  if (existing) throw new Error("Publication has an incomplete claim; reconcile the Worker and certificate without replay");
  if (clock() < from || clock() >= until) return { outcome: "outside-window" };
  assert.ok(live === previous && current.generation === active.generation && current.pending === 0,
    "Incumbent deployment or visibility fence differs");
  let permit;
  const claim = async writes => {
    permit = await journal.claim(previous, target, id, writes);
    return Boolean(permit);
  };
  const readEvidence = () => evidence.read(candidate);
  if (kind === "renewal") {
    await renewScopedPublication({ active, successor, readEvidence,
      readDeployment: () => cloud.readDeployment(), claim: () => claim(3),
      promote: async version => {
        assert.ok(clock() < Math.min(until, permit.deadline), "Renewal budget or automatic window expired");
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
    await evidence.verifyGeneration(candidate, await readEvidence());
    if (await stageDistribution(catalogue, candidate, hold, clock)) return { outcome: "distribution-checkpointed" };
    assert.equal(await claim(8), true, "Publication claim unavailable or outside its write budget");
    await evidence.verifyGeneration(candidate, await readEvidence());
    assert.ok(clock() < Math.min(until, permit.deadline), "Generation budget or automatic window expired");
    assert.equal(await cloud.readDeployment(), previous, "Incumbent Worker changed after claiming");
    // The staged Worker blocks both old and new catalogue bytes until its exact
    // certificate is active. Never reopen an older certificate after drift.
    try {
      await promoteOnce(cloud, target, kind);
      await evidence.verifyGeneration(candidate, await readEvidence());
      assert.ok(clock() < Math.min(until, permit.deadline), "Activation window expired after Worker promotion");
      await activatePlannedCatalogue(ledger, plan, clock());
    } catch (error) {
      const [deployed, fence] = await Promise.all([cloud.readDeployment(), cloud.readLedger()]);
      if (deployed === target && fence.generation === active.generation && fence.manifestSha256 === active.generation &&
          fence.epoch === active.epoch && fence.pending === 0 && clock() < active.expiresAt &&
          await evidence.canRestoreWorker(active)) {
        await promoteOnce(cloud, previous, kind);
      }
      throw error;
    }
    const activated = await cloud.readLedger();
    assert.ok(activated.generation === successor.generation && activated.manifestSha256 === successor.generation &&
      activated.pending === 0 && activated.epoch === successor.epoch, "New certificate did not verify");
    assert.equal(await evidence.verifyProduction(successor), true, "New generation failed production acceptance");
  }
  const receipt = { outcome: "accepted", generation: successor.generation, workerVersion: target };
  await journal.accept(previous, target, id, receipt, permit);
  return receipt;
}
