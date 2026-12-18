import { verifyMissedWithdrawal } from "./missed-withdrawal.mjs";
import { cloudflareRouteIdentity } from "./cloudflare-routing.mjs";
import { checkWithdrawalDocuments } from "./withdrawal-documents.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { openHostedPublication, publicationSignature } from "./hosted-publication.mjs";
import { migrationDigest } from "./reconcile-current-data.mjs";

const maxGames = 20_000;

/** The retained serving identities are checked independently of the source
 * settlement. A withdrawal may reuse the incumbent projection and its
 * indexes, with the settled deny enforced by the serving certificate. */
export async function readScopedWithdrawalReceipt(db, active, targets, denied) {
  const { results } = await db.prepare("SELECT id,slug FROM game ORDER BY id LIMIT ?").bind(maxGames + 1).all();
  assert.ok(results.length > targets.length && results.length <= maxGames, "Scoped serving inventory is incomplete");
  const entries = results.map(({ id, slug }) => [id, slug]);
  const byId = new Map(entries);
  const exclusions = new Set(denied);
  assert.ok(byId.size === entries.length && new Set(entries.map(([, slug]) => slug)).size === entries.length &&
    targets.every(({ id, slug }) => exclusions.has(id) && byId.get(id) === slug),
  "Retained D1 withdrawal identities differ from the exact reviewed scope");
  return {
    kind: "scoped-incumbent-withdrawal-v1",
    baseGeneration: active.generation,
    projectionDigest: active.projectionSha256,
    incumbentIdentitySha256: migrationDigest(entries),
    visibleIdentitySha256: migrationDigest(entries.filter(([id]) => !exclusions.has(id))),
    targetsSha256: migrationDigest([...targets].sort((a, b) => a.id.localeCompare(b.id))),
    deniedSha256: migrationDigest([...exclusions].sort()),
  };
}

export async function verifyScopedWithdrawalReceipt(catalogue, control, candidate) {
  const { active, successor, withdrawal, plan, denied } = candidate;
  const manifest = plan.manifest;
  const receipt = manifest.incumbentWithdrawal;
  assert.ok(withdrawal && !manifest.fullCatalogueStage && !manifest.dirtySource &&
    successor.projectionSha256 === active.projectionSha256 && manifest.sourceDigest === active.projectionSha256 &&
    receipt?.projectionDigest === successor.projectionSha256 && receipt.baseGeneration === active.generation &&
    receipt.visibleIdentitySha256 === manifest.visibleIdentitySha256 &&
    migrationDigest(receipt) === manifest.artifacts.d1,
  "Scoped withdrawal does not bind the acknowledged incumbent serving projection");
  const [accepted, current] = await Promise.all([
    control.prepare(`SELECT 1 AS accepted FROM hosted_publication_transition
      WHERE target=? AND accepted_utc IS NOT NULL AND receipt->>'$.workerVersion'=?
        AND receipt->>'$.generation'=? AND receipt->>'$.outcome' IN ('accepted','reconciled','withdrawal-activation-recovered')
      LIMIT 1`).bind(active.workerVersion, active.workerVersion, active.generation).first(),
    readScopedWithdrawalReceipt(catalogue, active, withdrawal.targets, denied),
  ]);
  assert.ok(accepted?.accepted === 1, "Scoped withdrawal incumbent has no acknowledged publication");
  assert.deepEqual(current, receipt, "Scoped withdrawal D1 inventory differs from its signed proof");
  if (Object.hasOwn(manifest, "bridgeDocuments")) await checkWithdrawalDocuments(catalogue, control, candidate);
  return current;
}

// The existing owner-only intake remains locked to six targets. A one-target
// extension must explicitly name the expired queue entry in its signed body.
// Both arguments come from openHostedPublication, including the prior signature.
export function verifyExpiredServingHandoff(previous, next, now, config) {
  const prior = previous?.candidate;
  const target = next.withdrawal?.targets?.[0];
  let incumbent = prior?.active;
  // The queue retains the retired Vercel pin. Only an explicit migration in
  // the signed manifest may rebind it. The owner intake also verifies live
  // routes and all six deployed versions before the queue CAS.
  const migration = next.plan?.manifest?.withdrawalRoutingHandoff;
  if (migration !== undefined) {
    assert.ok(/^dpl_[A-Za-z0-9]{6,}$/.test(incumbent?.routingVersion ?? "") &&
      config?.cloudflareRouting?.signedOrigin === incumbent.generation &&
      /^[a-f0-9]{64}$/.test(config.cloudflareRouting.runtimePin ?? "") &&
      isDeepStrictEqual(migration, { from: incumbent.routingVersion, to: cloudflareRouteIdentity(config) }),
    "Withdrawal routing handoff requires the retired deployment and protected Cloudflare bindings");
    incumbent = { ...incumbent, routingVersion: migration.to };
  }
  assert.ok(prior && previous.id === next.retireExpiredServing && previous.id === migrationDigest(prior) &&
    prior.kind === "generation" && prior.servingRollback && prior.plan?.manifest?.fullCatalogueStage &&
    !prior.withdrawal && !prior.replacement && prior.until < next.from &&
    next.from <= now && now < next.until && next.until < prior.active.expiresAt &&
    isDeepStrictEqual(incumbent, next.active) && prior.denied.length === 6 &&
    next.withdrawal.targets.length === 1 && !prior.denied.includes(target.id) &&
    isDeepStrictEqual([...next.denied].sort(), [...prior.denied, target.id].sort()) &&
    next.plan.manifest.tombstonesSha256 === migrationDigest([...next.denied].sort()) &&
    next.plan.manifest.incumbentWithdrawal.deniedSha256 === next.plan.manifest.tombstonesSha256 &&
    next.plan.manifest.incumbentWithdrawal.targetsSha256 === migrationDigest([target]) &&
    [next.successor, next.scopedWithdrawalRecovery].every(release =>
      ![prior.successor.workerVersion, prior.servingRollback.release.workerVersion].includes(release.workerVersion) &&
      ![prior.successor.generation, prior.servingRollback.release.generation].includes(release.generation)),
  "Expired serving handoff requires the exact predecessor, one new withdrawal and all prior denials");
}

/** Sign only the exact owner-reviewed body. The caller must verify the
 * committed source, immutable assets and deployment before using the result. */
export function scopedWithdrawalEnvelope(body, expectedSha256, key, now = Date.now(), previous, config) {
  assert.ok(typeof body === "string" && Buffer.byteLength(body) <= 36_000 &&
    createHash("sha256").update(body).digest("hex") === expectedSha256, "Exact protected withdrawal intake required");
  const envelope = { body, signature: publicationSignature(body, key) };
  const { id, candidate } = openHostedPublication(envelope, key);
  const { active, successor, scopedWithdrawalRecovery: recovery } = candidate;
  const { plan } = candidate;
  const manifest = plan?.manifest;
  const handoff = candidate.retireExpiredServing !== undefined;
  if (candidate.missedWithdrawal !== undefined) verifyMissedWithdrawal(previous, candidate, now, config);
  else if (handoff) verifyExpiredServingHandoff(previous, candidate, now, config);
  else assert.equal(manifest?.withdrawalRoutingHandoff, undefined);
  assert.ok((handoff || candidate.withdrawal?.targets.length === 6) && !candidate.replacement && candidate.plan?.manifest?.incumbentWithdrawal &&
    plan.generation === successor.generation && plan.manifestSha256 === successor.generation &&
    plan.expectedActive === active.generation && migrationDigest(manifest) === successor.generation &&
    manifest.epoch === successor.epoch && manifest.expiresAt === successor.expiresAt &&
    manifest.artifacts.static === successor.assetSha256 &&
    candidate.from <= now && now < candidate.until && recovery?.workerVersion &&
    recovery.workerVersion !== successor.workerVersion && recovery.workerVersion !== active.workerVersion &&
    /^[a-f0-9]{64}$/.test(recovery.generation ?? "") && recovery.generation !== successor.generation &&
    recovery.generation !== active.generation &&
    ["assetSha256", "sitemapSha256", "projectionSha256", "sourceControlsSha256", "epoch", "routingVersion", "expiresAt"]
      .every(field => recovery[field] === successor[field]),
  "Scoped withdrawal requires the reviewed identities and independently staged denial-preserving recovery");
  return { envelope, candidate, id, recovery };
}

/** Rebind an already signed withdrawal after the production fallback deploys. */
export function sameScopedWithdrawalWithNewRouting(previous, next) {
  if (!previous?.withdrawal || !previous.scopedWithdrawalRecovery ||
      previous.plan?.manifest?.incumbentWithdrawal === undefined ||
      next.from <= previous.from || next.source.sealedAt !== next.from ||
      next.active.routingVersion === previous.active.routingVersion) return false;

  const routingVersion = next.active.routingVersion;
  return isDeepStrictEqual(next, {
    ...previous,
    from: next.from,
    source: { ...previous.source, sealedAt: next.from },
    active: { ...previous.active, routingVersion },
    successor: { ...previous.successor, routingVersion },
    scopedWithdrawalRecovery: { ...previous.scopedWithdrawalRecovery, routingVersion },
  });
}
