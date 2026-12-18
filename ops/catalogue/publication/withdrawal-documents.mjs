import assert from "node:assert/strict";
import { migrationDigest } from "./reconcile-current-data.mjs";
import { verifyFullCatalogueStageReceipt } from "./stage-full-catalogue.mjs";
import { readServingCatalogueCompletion } from "./prepare-serving-catalogue.mjs";
import { verifyServingSourceReconciliation } from "./serving-catalogue-cutover.mjs";
import { verifyStaticCheckpointIntake } from "./hosted-static-provider.mjs";

const sha = /^[a-f0-9]{64}$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

// A private withdrawal may keep the incumbent serving tables while its static
// documents come from a different, independently sealed projection. Never
// attach the serving swap fields to the withdrawal itself.
export function withdrawalDocumentPlan(candidate) {
  const { active, successor, withdrawal, denied, plan } = candidate;
  const { manifest } = plan;
  const { incumbentWithdrawal: receipt, bridgeDocuments: nested } = manifest;
  const proof = nested?.servingSourceWithdrawal;
  assert.ok(candidate.kind === "generation" && !candidate.replacement && !candidate.servingRollback &&
    !["dirtySource","fullCatalogueStage","servingPlanSha256","servingStaticCheckpointSha256",
      "servingSourceWithdrawal","frozenDocumentsSha256"].some(k => Object.hasOwn(manifest,k)) &&
    receipt?.kind === "scoped-incumbent-withdrawal-v1" && receipt.baseGeneration === active.generation &&
    plan.expectedActive === active.generation && plan.generation === successor.generation &&
    plan.manifestSha256 === successor.generation && migrationDigest(manifest) === successor.generation &&
    active.projectionSha256 === receipt.projectionDigest && receipt.projectionDigest === manifest.sourceDigest &&
    successor.projectionSha256 === manifest.sourceDigest && manifest.artifacts.d1 === migrationDigest(receipt) &&
    manifest.epoch === active.epoch + 2 && manifest.epoch === successor.epoch &&
    manifest.expiresAt === successor.expiresAt && nested && nested.sourceDigest !== manifest.sourceDigest &&
    !nested.incumbentWithdrawal && !nested.dirtySource && !nested.bridgeDocuments &&
    [nested.sourceDigest,nested.fullCatalogueStage,nested.frozenDocumentsSha256,nested.servingPlanSha256,
      nested.servingStaticCheckpointSha256,successor.assetSha256,successor.sitemapSha256,
      manifest.visibleIdentitySha256,active.projectionSha256].every(x => typeof x === "string" && sha.test(x)),
  "Invalid private withdrawal plan");
  assert.ok(nested.epoch === manifest.epoch && nested.expiresAt === manifest.expiresAt &&
    nested.visibleIdentitySha256 === manifest.visibleIdentitySha256 &&
    nested.visibleIdentitySha256 === receipt.visibleIdentitySha256 &&
    nested.artifacts.static === manifest.artifacts.static && nested.artifacts.static === successor.assetSha256 &&
    nested.artifacts.sitemap === successor.sitemapSha256 &&
    nested.tombstonesSha256 === manifest.tombstonesSha256 && receipt.deniedSha256 === manifest.tombstonesSha256 &&
    denied.length === 7 && new Set(denied).size === 7 && denied.every(id => uuid.test(id)) &&
    migrationDigest([...denied].sort()) === manifest.tombstonesSha256,
  "Inconsistent withdrawal document inventory");
  assert.ok(withdrawal.targets.length === 1 && migrationDigest(withdrawal.targets) === receipt.targetsSha256 &&
    denied.includes(withdrawal.targets[0].id) && proof?.priorSettlement &&
    !proof.priorSettlement.gameIds.includes(withdrawal.targets[0].id) &&
    migrationDigest(proof.gameIds) === manifest.tombstonesSha256 &&
    proof.commandId === withdrawal.commandId && uuid.test(proof.commandId) &&
    proof.receiptSha256 === withdrawal.receiptSha256 &&
    proof.currentControlsSha256 === successor.sourceControlsSha256 &&
    [proof.intentSha256,proof.receiptSha256,proof.currentControlsSha256].every(x => sha.test(x)),
  "Withdrawal settlement mismatch");
  const generation = migrationDigest(nested);
  return { manifest: nested, generation, manifestSha256: generation };
}

// Called with metered D1 clients in addition to the ordinary incumbent,
// signature, settlement and routing checks. A successful read grants no lease.
export async function checkWithdrawalDocuments(catalogue, control, candidate) {
  const { manifest } = withdrawalDocumentPlan(candidate);
  const source = { ...candidate.source, projectionSha256: manifest.sourceDigest };
  assert.equal(source.controlsSha256, candidate.successor.sourceControlsSha256);
  const stage = await verifyFullCatalogueStageReceipt(catalogue, manifest, source);
  const seal = await readServingCatalogueCompletion(catalogue, stage.stage, manifest.servingPlanSha256);
  assert.deepEqual(seal, { before: stage.before, projectionDigest: manifest.sourceDigest,
    visibleIdentitySha256: manifest.visibleIdentitySha256, servingPlanSha256: manifest.servingPlanSha256 });
  assert.equal(await verifyServingSourceReconciliation(control,
    { ...candidate, plan: { manifest } }, stage.before), true, "Withdrawal journal changed");
  assert.equal(migrationDigest(seal), manifest.artifacts.d1, "Private serving receipt drift");
  return seal;
}

// Compilation only. Keep the detached document digest alongside the serving
// digest. No activation, signing or routing authority is inferred here.
export async function compileWithdrawalDocuments(candidate, directory, source, state, hashes, now = Date.now()) {
  const nested = withdrawalDocumentPlan(candidate);
  assert.equal(state.pending, 0);
  assert.equal(hashes["sitemap.xml"], candidate.successor.sitemapSha256);
  assert.equal(hashes["sitemap-catalogue.xml"], candidate.successor.sitemapSha256);
  assert.equal(source.frozenDocuments.source.controlsSha256, candidate.successor.sourceControlsSha256);
  const { bindCurrentPublicDocuments } = await import("./build-current-public-documents.mjs");
  const release = await bindCurrentPublicDocuments(nested, directory, source, state, hashes, now);
  const recovery = candidate.scopedWithdrawalRecovery;
  const recoveryManifest = { ...candidate.plan.manifest, withdrawalRecoveryOf: candidate.successor.generation };
  assert.ok(recovery && recovery.generation === migrationDigest(recoveryManifest) &&
    recovery.generation !== candidate.successor.generation &&
    ["assetSha256","sitemapSha256","expiresAt","projectionSha256","epoch","sourceControlsSha256"]
      .every(key => recovery[key] === candidate.successor[key]), "Invalid withdrawal document recovery");
  return { successor: { ...release, documentGeneration: nested.generation, generation: candidate.successor.generation },
    recovery: { ...release, documentGeneration: nested.generation, generation: recovery.generation } };
}

export async function checkWithdrawalAssets(control, candidate, key) {
  const { manifest } = withdrawalDocumentPlan(candidate);
  const receipt = await verifyStaticCheckpointIntake(control, candidate.successor.assetSha256,
    key, manifest.servingStaticCheckpointSha256);
  for (const path of ["sitemap.xml", "sitemap-catalogue.xml"])
    assert.equal(receipt.checkpoint.hashes[path], candidate.successor.sitemapSha256,
      "Private withdrawal sitemap drift");
}
