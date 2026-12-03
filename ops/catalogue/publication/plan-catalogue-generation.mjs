import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { migrationDigest, reconcileMigration } from "./reconcile-current-data.mjs";

const sha = /^[a-f0-9]{64}$/;

export function validPublicationAssetPath(path) {
  if (/^_next\/static\/chunks\/app\/(?:game|developers)\/\[slug\]\/page-[a-f0-9]+\.js$/.test(path)) return true;
  return /^[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)*$/.test(path) &&
    path.split("/").every(part => part !== "." && part !== "..");
}

function files(value) {
  assert.ok(value && typeof value === "object" && !Array.isArray(value));
  for (const [key, hash] of Object.entries(value)) {
    assert.ok(validPublicationAssetPath(key) && sha.test(hash), "Invalid immutable artifact");
  }
  return value;
}

export function planCatalogueGeneration({ source, prior, surfaces, epoch, expiresAt, now = Date.now() }) {
  const { candidate } = reconcileMigration(source.baseline, source.final, source.events, source.checkpoints);
  assert.ok(Number.isSafeInteger(epoch) && epoch >= 0 && Number.isSafeInteger(expiresAt) &&
    Number.isSafeInteger(now) && expiresAt > now, "Invalid publication fence");
  assert.ok(prior === null || (sha.test(prior.generation) && prior.revision === source.checkpoints.H0.revision &&
    prior.sourceDigest === source.checkpoints.H0.digest && Number.isSafeInteger(prior.epoch) &&
    prior.epoch >= 0 && prior.epoch <= epoch), "Previous generation does not match the verified baseline");
  const staticFiles = files(surfaces?.static?.files);
  assert.ok(Object.keys(staticFiles).length <= 20_000 && Object.hasOwn(staticFiles, "sitemap.xml"), "Invalid static inventory");
  const previousFiles = prior ? files(prior.staticFiles) : {};
  const digest = source.checkpoints.Hfinal.digest;
  const receipts = Object.fromEntries(["static", "d1", "vercel"].map(name => {
    const receipt = surfaces[name];
    assert.ok(receipt?.revision === candidate.revision && receipt.sourceDigest === digest &&
      receipt.visibleIdentitySha256 === candidate.visibleIdentitySha256 && sha.test(receipt.artifactSha256),
    "Surface is not bound to the exact reconciled catalogue");
    return [name, receipt.artifactSha256];
  }));
  assert.equal(receipts.static, migrationDigest(staticFiles), "Static bytes differ from receipt");
  const manifest = { sourceFromRevision: source.checkpoints.H0.revision, sourceRevision: candidate.revision,
    sourceDigest: digest, epoch, expiresAt,
    visibleIdentitySha256: candidate.visibleIdentitySha256, tombstonesSha256: candidate.tombstonesSha256, artifacts: receipts };
  const manifestSha256 = migrationDigest(manifest);
  return { manifest, manifestSha256, generation: manifestSha256, expectedActive: prior?.generation ?? null,
    upload: Object.keys(staticFiles).filter(key => previousFiles[key] !== staticFiles[key]).sort(),
    omitted: Object.keys(previousFiles).filter(key => !Object.hasOwn(staticFiles, key)).sort() };
}

export async function activatePlannedCatalogue(ledger, plan, now = Date.now()) {
  const digest = migrationDigest(plan.manifest);
  assert.ok(plan.manifestSha256 === digest && plan.generation === digest &&
    Number.isSafeInteger(plan.manifest.expiresAt) && plan.manifest.expiresAt > now, "Generation is invalid or expired");
  await ledger.activate(plan.generation, digest, plan.manifest.epoch, plan.expectedActive);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [input, output] = process.argv.slice(2);
  const plan = planCatalogueGeneration({ ...JSON.parse(readFileSync(input, "utf8")), now: Date.now() });
  writeFileSync(output, JSON.stringify(plan, null, 2) + "\n", { flag: "wx" });
}
