import assert from "node:assert/strict";
import { readPublicationSourceControls, publicationCanaries, verifyPublicationRouting,
  verifyStagedWorker } from "./hosted-publication-adapters.mjs";

const minute = 60_000;
const digest = /^[0-9a-f]{64}$/;
const version = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export function initialRenewalWindow(intent) {
  const { active, staged, projectionSha256, sourceControlsSha256, reviewedAt, canaries } = intent ?? {};
  assert.ok(version.test(active?.workerVersion ?? "") && version.test(staged?.workerVersion ?? "") &&
    active.workerVersion !== staged.workerVersion && Number.isSafeInteger(active.epoch) && active.epoch >= 0 &&
    Number.isSafeInteger(active.expiresAt) && Number.isSafeInteger(staged.expiresAt) &&
    staged.expiresAt > active.expiresAt && staged.expiresAt <= active.expiresAt + 7 * 24 * 60 * minute &&
    staged.epoch === active.epoch && ["generation", "assetSha256", "sitemapSha256"].every(field =>
      digest.test(active[field] ?? "") && active[field] === staged[field]) &&
    [active.workerContentEtag, staged.workerContentEtag, sourceControlsSha256, projectionSha256].every(x => digest.test(x ?? "")) &&
    Number.isSafeInteger(reviewedAt) && canaries, "The reviewed initial renewal intent is invalid");
  const from = active.expiresAt - 90 * minute;
  const until = active.expiresAt - 15 * minute;
  assert.ok(reviewedAt <= from, "The initial renewal intent is newer than the approved start");
  return { from, until };
}

/** Reuse the certified scoped assets for the first hosted renewal. Capture
 * the Ready Vercel release at signing time, so normal releases can continue
 * between intent review and the scheduled promotion. */
export async function prepareInitialHostedRenewal({ intent, config, cloud, ledger, sql, vercelToken, now = Date.now,
  adapters = { readPublicationSourceControls, publicationCanaries, verifyPublicationRouting, verifyStagedWorker } }) {
  const { from, until } = initialRenewalWindow(intent);
  const { active, staged, sourceControlsSha256, projectionSha256, reviewedAt, canaries } = intent;
  assert.ok(reviewedAt <= now() && now() < until, "The initial renewal review is future-dated or expired");
  const [live, certificate, state, source, routing, incumbent] = await Promise.all([
    cloud.readDeployment(), cloud.readLedger(), ledger.publicationState(), adapters.readPublicationSourceControls(sql),
    adapters.verifyPublicationRouting(config, vercelToken), cloud.readVersion(active.workerVersion),
    adapters.verifyStagedWorker(cloud, staged, config),
  ]);
  const resources = incumbent.resources;
  const bindings = Object.fromEntries((resources?.bindings ?? []).map(binding => [binding.name, binding]));
  const bound = bindings.PUBLIC_CATALOGUE_GENERATION;
  assert.ok(live === active.workerVersion && resources?.script?.etag === active.workerContentEtag &&
    bound?.type === "plain_text" && bound.text === active.generation &&
    bindings.VISIBILITY?.type === "d1" && bindings.VISIBILITY.id === config.visibilityDatabaseId &&
    bindings.ASSETS?.type === "assets" && resources.script_runtime?.assets?.raw_run_worker_first === true &&
    resources.script_runtime.assets.serve_directly === false &&
    certificate.generation === active.generation && certificate.manifestSha256 === active.generation &&
    certificate.epoch === active.epoch && certificate.pending === 0 && state.epoch === active.epoch && state.pending === 0 &&
    source.restricted && source.sha256 === sourceControlsSha256, "Incumbent catalogue, visibility or source controls changed");
  const probes = adapters.publicationCanaries(config, routing, canaries);
  assert.ok((await Promise.all([probes.checkDenials(), probes.checkVisible(active), probes.checkSitemap(active)])).every(Boolean),
    "Initial renewal production routes, withdrawals or sitemap failed");
  const [afterRouting, afterWorker, afterState, afterCertificate] = await Promise.all([
    adapters.verifyPublicationRouting(config, vercelToken, routing), cloud.readDeployment(), ledger.publicationState(), cloud.readLedger(),
  ]);
  assert.deepEqual(afterRouting, routing, "Vercel changed during initial renewal verification");
  assert.deepEqual(afterState, state, "Visibility changed during initial renewal verification");
  assert.ok(afterWorker === live && afterCertificate.pending === 0 && afterCertificate.generation === active.generation &&
    afterCertificate.manifestSha256 === active.generation && afterCertificate.epoch === active.epoch && now() < until,
  "The initial incumbent changed during verification");
  const pinned = proof => ({ ...proof, routingVersion: routing.routingVersion, projectionSha256, sourceControlsSha256 });
  return { kind: "renewal", active: pinned(active), successor: pinned(staged), from, until, canaries,
    denied: state.denied, source: { kind: "frozen-projection", projectRef: config.sourceProjectRef, complete: true,
      projectionSha256, controlsSha256: sourceControlsSha256, sealedAt: reviewedAt } };
}
