import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { openHostedPublication, publicationSignature } from "./hosted-publication.mjs";
import { createPublicationD1, readPublicationQuota, verifyStagedWorker } from "./hosted-publication-adapters.mjs";
import { inspectCompactVisibility, createIdentityInventory } from "./visibility-export.mjs";
import { createPublicationWriteBudget } from "./publication-write-budget.mjs";
import { migrationDigest } from "./reconcile-current-data.mjs";
import { createScopedRenewalCloudflare } from "./renew-scoped-publication.mjs";

/** Inspect the private export before stamping the metadata later read from the
 * exact immutable Cloudflare version. Upload still uses the existing Worker. */
export async function prepareHostedPublicationArtifacts({ release, directory, source, state, hashes, settings }) {
  assert.ok(settings?.assets?.run_worker_first === true && settings.assets.binding === "ASSETS" &&
    settings.name === "verdictgames-offline-scoped-preview", "Catalogue upload must run the Worker before every static asset");
  assert.equal(source.origin, "https://www.verdict.games", "Unexpected canonical origin");
  assert.equal(state.epoch, release.epoch, "Visibility epoch does not match the build");
  assert.equal(migrationDigest(hashes), release.assetSha256, "Local asset inventory differs from the release");
  const sitemap = readFileSync(join(directory, "sitemap.xml"));
  assert.equal(createHash("sha256").update(sitemap).digest("hex"), release.sitemapSha256, "Local sitemap differs from the release");
  const inventory = createIdentityInventory(source.games, source.aliases);
  const verified = await inspectCompactVisibility({ directory, origin: source.origin, inventory, state, packageHashes: hashes });
  const vars = { ...settings.vars, PUBLIC_CATALOGUE_GENERATION: release.generation, PUBLICATION_ASSET_SHA256: release.assetSha256,
    PUBLICATION_SITEMAP_SHA256: release.sitemapSha256, PUBLICATION_EXPIRES_AT: String(release.expiresAt), PUBLICATION_WORKER_FIRST: "1" };
  return { settings: { ...settings, vars }, inspectedAssets: verified.assets, cataloguePaths: verified.catalogue };
}

export async function enqueueHostedPublication({ envelope, id, candidate, control, cloud, hold, config, now = Date.now }) {
  assert.ok(now() < candidate.until && await cloud.readDeployment() === candidate.active.workerVersion,
    "No eligible incumbent deployment for the candidate queue");
  await verifyStagedWorker(cloud, candidate.successor, config, now);
  const previous = await control.prepare("SELECT signature FROM hosted_publication_candidate WHERE slot=?").bind(1).first();
  if (previous?.signature === envelope.signature) return { outcome: "already-queued", candidateSha256: id };
  assert.equal(await control.prepare("SELECT target FROM hosted_publication_transition WHERE predecessor=?")
    .bind(candidate.active.workerVersion).first(), null, "An incumbent transition already has a claim");
  const batchSha256 = migrationDigest({ purpose: "queue-publication", id });
  const permit = await hold({ batchSha256, writes: 1 });
  assert.ok(permit?.batchSha256 === batchSha256 && permit.rows === 1 && now() < permit.deadline, "Publication queue is outside its budget");
  const stored = await control.prepare(`INSERT INTO hosted_publication_candidate(slot,candidate_sha256,body,signature)
    SELECT 1,?,?,? WHERE NOT EXISTS (SELECT 1 FROM hosted_publication_transition WHERE predecessor=?)
    ON CONFLICT(slot) DO UPDATE SET candidate_sha256=excluded.candidate_sha256, body=excluded.body, signature=excluded.signature
    WHERE hosted_publication_candidate.signature IS ? RETURNING signature`)
    .bind(id, envelope.body, envelope.signature, candidate.active.workerVersion, previous?.signature ?? null).first();
  assert.ok(stored?.signature === envelope.signature, "Publication queue changed during enqueue");
  return { outcome: "queued", candidateSha256: id };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [mode, input, output] = process.argv.slice(2);
  assert.ok(input && ["stamp", "seal", "enqueue"].includes(mode) && (mode === "enqueue" || output),
    "Supply stamp, seal or enqueue with a private input file and an output path when producing a file");
  const json = readFileSync(input, "utf8").replace(/^\uFEFF/, "");
  if (mode === "stamp") {
    const { settings, inspectedAssets, cataloguePaths } = await prepareHostedPublicationArtifacts(JSON.parse(json));
    writeFileSync(output, JSON.stringify(settings) + "\n", { flag: "wx", mode: 0o600 });
    console.log(JSON.stringify({ inspectedAssets, cataloguePaths }));
  } else if (mode === "seal") {
    const key = Buffer.from(process.env.CATALOGUE_PUBLISHER_SIGNING_KEY ?? "", "base64");
    try {
      const envelope = { body: json, signature: publicationSignature(json, key) };
      const { id } = openHostedPublication(envelope, key);
      writeFileSync(output, JSON.stringify(envelope) + "\n", { flag: "wx", mode: 0o600 });
      console.log(JSON.stringify({ candidateSha256: id }));
    } finally { key.fill(0); }
  } else {
    const env = process.env;
    const key = Buffer.from(env.CATALOGUE_PUBLISHER_SIGNING_KEY ?? "", "base64");
    const envelope = JSON.parse(json);
    let opened;
    try { opened = openHostedPublication(envelope, key); } finally { key.fill(0); }
    const config = JSON.parse(env.CATALOGUE_PUBLISHER_CONFIG ?? "null");
    assert.ok(config?.workerName === "verdictgames-offline-scoped-preview", "Missing exact production publication configuration");
    const { accountId, visibilityDatabaseId, workerName } = config;
    const readToken = env.CATALOGUE_PUBLISHER_D1_READ_TOKEN;
    const control = createPublicationD1({ accountId, databaseId: visibilityDatabaseId, readToken,
      writeToken: env.CATALOGUE_PUBLISHER_D1_WRITE_TOKEN });
    const cloud = createScopedRenewalCloudflare({ accountId, visibilityDatabaseId, workerName,
      workerToken: env.CATALOGUE_PUBLISHER_WORKER_READ_TOKEN, ledgerReadToken: readToken });
    const hold = createPublicationWriteBudget(control, () => readPublicationQuota({ ...config,
      analyticsToken: env.CATALOGUE_PUBLISHER_ANALYTICS_TOKEN, billingToken: env.CATALOGUE_PUBLISHER_BILLING_READ_TOKEN }),
    { protectedWrites: 50_000 });
    console.log(JSON.stringify(await enqueueHostedPublication({ envelope, ...opened, control, cloud, hold, config })));
  }
}
