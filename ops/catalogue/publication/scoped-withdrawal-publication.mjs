import assert from "node:assert/strict";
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
  return current;
}
