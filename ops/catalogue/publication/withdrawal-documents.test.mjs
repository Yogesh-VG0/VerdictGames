import assert from "node:assert/strict";
import { test } from "node:test";
import { migrationDigest as hash } from "./reconcile-current-data.mjs";
import { withdrawalDocumentPlan, checkWithdrawalDocuments } from "./withdrawal-documents.mjs";

const uuid = n => "00000000-0000-4000-8000-" + String(n).padStart(12,"0");
function fixture() {
  const denied = Array.from({length:7},(_,i) => uuid(i+1));
  const active = { generation: hash("old"), projectionSha256: hash("incumbent"), epoch: 2 };
  const targets = [{ id: denied[6], slug: "software" }];
  const withdrawal = { commandId: uuid(8), targets, receiptSha256: hash("receipt") };
  const proof = { ...withdrawal, gameIds: denied, intentSha256: hash("intent"),
    currentControlsSha256: hash("frozen"), priorSettlement: { gameIds: denied.slice(0,6) } };
  const shared = { epoch: 4, expiresAt: 300, tombstonesSha256: hash(denied), visibleIdentitySha256: hash("visible") };
  const receipt = { kind: "scoped-incumbent-withdrawal-v1", baseGeneration: active.generation,
    projectionDigest: active.projectionSha256, visibleIdentitySha256: shared.visibleIdentitySha256,
    targetsSha256: hash(targets), deniedSha256: shared.tombstonesSha256 };
  const bridgeDocuments = { ...shared, sourceDigest: hash("new"), servingPlanSha256: hash("serving"),
    fullCatalogueStage: hash("stage"), frozenDocumentsSha256: hash("docs"), servingStaticCheckpointSha256: hash("checkpoint"),
    servingSourceWithdrawal: proof, artifacts: { static: hash("assets"), sitemap: hash("xml") } };
  const manifest = { ...shared, incumbentWithdrawal: receipt, bridgeDocuments, sourceDigest: active.projectionSha256,
    artifacts: { d1: hash(receipt), static: hash("assets") } };
  const successor = { ...active, epoch: 4, generation: hash(manifest), assetSha256: hash("assets"),
    sitemapSha256: hash("xml"), expiresAt: 300, sourceControlsSha256: proof.currentControlsSha256 };
  return { kind: "generation", active, successor, denied, withdrawal, source: { controlsSha256: hash("frozen") },
    plan: { manifest, expectedActive: active.generation, generation: hash(manifest), manifestSha256: hash(manifest) } };
}

test("private document projection stays distinct from the current D1 tables", async () => {
  const value = fixture();
  const nested = withdrawalDocumentPlan(value);
  assert.notEqual(nested.manifest.sourceDigest, value.successor.projectionSha256);
  assert.equal(nested.generation, hash(value.plan.manifest.bridgeDocuments));
  const missing = { prepare: () => ({bind: () => ({first: () => null})}) };
  await assert.rejects(checkWithdrawalDocuments(missing, {}, value), /lacks its independently verified/);
});

test("even a recalculated withdrawal digest cannot conceal inventory or scope drift", () => {
  for (const mutate of [
    (m,b) => { m.servingPlanSha256 = b.servingPlanSha256; },
    (m,b) => { b.sourceDigest = m.sourceDigest; },
    (m,b) => { b.epoch++; },
    (m,b) => { b.expiresAt++; },
    (m,b) => { b.visibleIdentitySha256 = hash("lost"); },
    (m,b) => { b.tombstonesSha256 = hash("missing"); },
    (m,b) => { b.artifacts.static = hash("stale"); },
    (m,b) => { b.artifacts.sitemap = hash("old"); },
    (m,b) => { b.servingSourceWithdrawal.commandId = uuid(9); },
    (m,b) => { b.servingSourceWithdrawal.receiptSha256 = hash("other"); },
    (m,b) => { b.servingSourceWithdrawal.priorSettlement.gameIds.push(uuid(7)); },
  ]) {
    const value = fixture(), m = value.plan.manifest;
    mutate(m,m.bridgeDocuments);
    value.successor.generation = value.plan.generation = value.plan.manifestSha256 = hash(m);
    assert.throws(() => withdrawalDocumentPlan(value), /withdrawal/i);
  }
});
