import assert from "node:assert/strict";

const sha = /^[a-f0-9]{64}$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const minute = 60_000;
const digestFields = ["generation", "assetSha256", "sitemapSha256", "projectionSha256", "sourceControlsSha256"];

export function verifyScopedRenewal(active, successor, observed, now = Date.now()) {
  assert.ok(digestFields.every(key => active[key] === successor[key] && sha.test(active[key] ?? "")) &&
    typeof active.routingVersion === "string" && active.routingVersion.length > 0 &&
    successor.routingVersion === active.routingVersion &&
    uuid.test(active.workerVersion) && uuid.test(successor.workerVersion) &&
    active.workerVersion !== successor.workerVersion &&
    Number.isSafeInteger(active.epoch) && active.epoch >= 0 && successor.epoch === active.epoch,
  "Successor changes the certified release");
  assert.ok(Number.isSafeInteger(now) && Number.isSafeInteger(active.expiresAt) &&
    Number.isSafeInteger(successor.expiresAt) && successor.expiresAt > active.expiresAt &&
    successor.expiresAt <= active.expiresAt + 7 * 24 * 60 * minute &&
    now >= active.expiresAt - 90 * minute && now < active.expiresAt - 15 * minute,
  "Outside the scoped renewal window or expiry budget");

  // The provider, source and ledger readers supply independent, current evidence.
  const { ledger, source, staged, ingress } = observed;
  assert.ok([ledger, source, staged, ingress].every(proof => Number.isSafeInteger(proof?.checkedAt) &&
    proof.checkedAt <= now && now - proof.checkedAt <= 5 * minute), "Stale or missing renewal evidence");
  assert.ok(ledger.epoch === active.epoch && ledger.pending === 0 &&
    ledger.generation === active.generation && ledger.manifestSha256 === active.generation,
  "The visibility certificate or pending withdrawals changed");
  assert.ok(source.generation === active.generation && source.projectionSha256 === active.projectionSha256 &&
    source.controlsSha256 === active.sourceControlsSha256 && source.restrictionsActive === true,
  "The authoritative projection or alternate-path protections changed");
  assert.ok(staged.workerVersion === successor.workerVersion && staged.expiresAt === successor.expiresAt &&
    staged.generation === successor.generation && staged.assetSha256 === successor.assetSha256 &&
    staged.sitemapSha256 === successor.sitemapSha256 && staged.workerFirst === true,
  "Staged Worker or sitemap differs from the successor");
  assert.ok(ingress.routingVersion === active.routingVersion && ingress.canonicalReadsPassed === true &&
    ingress.withdrawalPathsPassed === true, "Current production routing or withdrawal checks failed");
}

/** Hosts must hold one durable claim for this exact transition. A claimed
 * attempt can be reconciled by live readback without resubmitting a deployment. */
export async function renewScopedPublication({ active, successor, readEvidence, readDeployment,
  claim, promote, verifyProduction, now = Date.now }) {
  const evidence = await readEvidence();
  verifyScopedRenewal(active, successor, evidence, now());
  const deployed = await readDeployment();
  if (deployed !== successor.workerVersion) {
    assert.equal(deployed, active.workerVersion, "An unexpected or split Worker deployment is live");
    const transition = { from: active.workerVersion, to: successor.workerVersion, generation: active.generation };
    assert.equal(await claim(transition), true, "The scoped renewal was already claimed; reconcile its deployment");
    assert.equal(await readDeployment(), active.workerVersion, "Worker deployment changed after the renewal claim");
    const refreshed = await readEvidence();
    verifyScopedRenewal(active, successor, refreshed, now());
    try {
      await promote(successor.workerVersion);
    } catch {
      assert.equal(await readDeployment(), successor.workerVersion, "Renewal outcome is unconfirmed; reconcile without replay");
    }
  }
  assert.equal(await readDeployment(), successor.workerVersion, "Successor is not the sole deployed Worker version");
  assert.equal(await verifyProduction(successor), true, "Renewal failed production verification");
  return { generation: successor.generation, workerVersion: successor.workerVersion, expiresAt: successor.expiresAt };
}
