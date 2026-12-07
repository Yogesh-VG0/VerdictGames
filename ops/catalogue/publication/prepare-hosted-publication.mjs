import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { openHostedPublication, publicationSignature } from "./hosted-publication.mjs";
import { createPublicationD1, readPublicationQuota, verifyStagedWorker } from "./hosted-publication-adapters.mjs";
import { publicationEventsAvailable, unrecoveredPublicationClaim } from "./publication-transition-journal.mjs";
import { inspectCompactVisibility, createIdentityInventory } from "./visibility-export.mjs";
import { createPublicationWriteBudget } from "./publication-write-budget.mjs";
import { migrationDigest } from "./reconcile-current-data.mjs";
import { bindCurrentPublicDocuments } from "./build-current-public-documents.mjs";
import { createScopedRenewalCloudflare } from "./renew-scoped-publication.mjs";
import { stageHostedGeneration } from "./stage-hosted-generation.mjs";
import { verifySteamPublicationIncumbent, verifySteamRecoveryPair } from "./steam-score-publication.mjs";

const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");

/** Inspect the private export before stamping the metadata later read from the
 * exact immutable Cloudflare version. A scoped renewal retains its previously
 * accepted combined asset set, including the separate catalogue sitemap. */
export async function prepareHostedPublicationArtifacts({ kind = "generation", release, active, directory, source, state, hashes, settings }) {
  assert.ok(settings?.assets?.run_worker_first === true && settings.assets.binding === "ASSETS" &&
    settings.name === "verdictgames-offline-scoped-preview", "Catalogue upload must run the Worker before every static asset");
  assert.ok(["renewal", "generation"].includes(kind) && resolve(settings.assets.directory) === resolve(directory),
    "Worker asset directory differs from the inspected package");
  assert.equal(migrationDigest(hashes), release.assetSha256, "Local asset inventory differs from the release");
  let verified;
  if (kind === "renewal") {
    assert.ok(active?.generation === release.generation && active.assetSha256 === release.assetSha256 &&
      active.sitemapSha256 === release.sitemapSha256 && hashes["sitemap-catalogue.xml"] === release.sitemapSha256,
    "Renewal must use the exact previously accepted scoped package");
    const entries = readdirSync(directory, { recursive: true, withFileTypes: true });
    assert.ok(entries.every(entry => entry.isDirectory() || entry.isFile()), "Unexpected symlink in renewal assets");
    const paths = entries.filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name));
    assert.ok(paths.length <= 20_000 && paths.length === Object.keys(hashes).length, "Scoped renewal asset inventory changed");
    for (const path of paths) {
      const asset = relative(directory, path).split(sep).join("/");
      assert.ok(statSync(path).size <= 25 * 1024 * 1024 && hashes[asset] === sha256(readFileSync(path)), "Scoped renewal asset changed");
    }
    verified = { assets: paths.length, catalogue: paths.filter(path => /[/\\](?:game|developers)[/\\][^/\\]+\.html$/.test(path)).length };
  } else {
    assert.equal(source.origin, "https://www.verdict.games", "Unexpected canonical origin");
    assert.equal(state.epoch, release.epoch, "Visibility epoch does not match the build");
    assert.equal(sha256(readFileSync(join(directory, "sitemap.xml"))), release.sitemapSha256, "Local sitemap differs from the release");
    const inventory = createIdentityInventory(source.games, source.aliases);
    verified = await inspectCompactVisibility({ directory, origin: source.origin, inventory, state, packageHashes: hashes });
  }
  const vars = { ...settings.vars, PUBLIC_CATALOGUE_GENERATION: release.generation, PUBLICATION_ASSET_SHA256: release.assetSha256,
    PUBLICATION_SITEMAP_SHA256: release.sitemapSha256, PUBLICATION_EXPIRES_AT: String(release.expiresAt), PUBLICATION_WORKER_FIRST: "1" };
  return { settings: { ...settings, vars }, inspectedAssets: verified.assets, cataloguePaths: verified.catalogue };
}

export async function prepareHostedGenerationCandidate({ plan, active, worker, window, source, routes, directory,
  state, hashes, settings, d1Receipt, canaries, distribution }) {
  const manifest = plan?.manifest;
  assert.ok(manifest && plan.generation === migrationDigest(manifest) && plan.manifestSha256 === plan.generation &&
    plan.expectedActive === active.generation && plan.generation !== active.generation &&
    manifest.epoch === state.epoch && manifest.tombstonesSha256 === migrationDigest([...state.denied].sort()),
  "Generation plan differs from the live visibility fence");
  const projectionSha256 = manifest.dirtySource?.projectionDigest ?? manifest.sourceDigest;
  assert.ok(d1Receipt?.projectionDigest === projectionSha256 &&
    d1Receipt.visibleIdentitySha256 === manifest.visibleIdentitySha256 && migrationDigest(d1Receipt) === manifest.artifacts.d1,
  "Generation lacks the exact staged D1 receipt");
  assert.ok(source?.projectionSha256 === projectionSha256 && source.sealedAt <= window.from &&
    (manifest.dirtySource ? source.kind === "dirty-projection" : source.kind === "frozen-projection" && source.complete === true),
  "Generation lacks a matching sealed source projection");
  const denied = new Set(state.denied);
  const visible = routes.games.filter(({ id }) => !denied.has(id)).map(({ id, slug }) => [id, slug]).sort();
  assert.equal(migrationDigest(visible), manifest.visibleIdentitySha256, "Inspected public routes differ from the staged D1 identities");
  const sitemapSha256 = hashes["sitemap-catalogue.xml"];
  assert.ok(sitemapSha256 && sitemapSha256 === hashes["sitemap.xml"],
    "The generation-bound public sitemap differs from the certified export");
  const successor = { workerVersion: worker.workerVersion, workerContentEtag: worker.workerContentEtag,
    generation: plan.generation, projectionSha256, sourceControlsSha256: source.controlsSha256,
    assetSha256: manifest.artifacts.static, sitemapSha256, epoch: manifest.epoch, expiresAt: manifest.expiresAt,
    routingVersion: active.routingVersion };
  await prepareHostedPublicationArtifacts({ release: successor, directory, source: routes, state, hashes, settings });
  if (manifest.dirtySource) await bindCurrentPublicDocuments(plan, directory, routes, state, hashes, window.from);
  assert.equal(sha256(readFileSync(join(directory, "sitemap-catalogue.xml"))), sitemapSha256,
    "The served sitemap differs from the sealed catalogue sitemap");
  const changedDocuments = {};
  for (const path of canaries.visible ?? []) {
    const asset = path.slice(1) + ".html";
    if (plan.upload?.includes(asset)) changedDocuments[path] = hashes[asset];
  }
  if (plan.upload?.some(path => /^(?:game|developers)\/[^/]+\.html$/.test(path))) {
    assert.ok(Object.keys(changedDocuments).length > 0, "Select at least one changed public document for byte verification");
  }
  return { kind: "generation", plan, active, successor, source, from: window.from, until: window.until,
    denied: state.denied, canaries: { ...canaries, ...(Object.keys(changedDocuments).length && { changedDocuments }) },
    ...(distribution && { distribution }) };
}

export async function prepareAndStageHostedGeneration(input, { config, cloud, control, writeToken, openPrior, clock = Date.now }) {
  const candidate = await prepareHostedGenerationCandidate({ ...input, worker: {} });
  const { active, successor, from, until } = candidate;
  const now = clock();
  assert.ok(Number.isSafeInteger(from) && Number.isSafeInteger(until) && until > from &&
    until - from <= 86_400_000 && until > now && until < successor.expiresAt,
  "Changed-generation release window is invalid");
  let stagedFrom;
  if (candidate.plan.manifest.steamScoreCorrection?.purpose === 'recovery') {
    assert.ok(typeof openPrior === 'function', 'Steam recovery staging requires the prior signed successor');
    const prior = openPrior(input.priorEnvelope ?? {}).candidate;
    verifySteamRecoveryPair(prior, candidate);
    assert.ok(now < prior.until, 'The signed Steam successor review window expired');
    await verifySteamPublicationIncumbent(cloud, control, prior.active);
    stagedFrom = prior.active;
  } else if (candidate.plan.manifest.steamScoreCorrection?.purpose === 'successor') {
    await verifySteamPublicationIncumbent(cloud, control, active);
  }
  const upload = await stageHostedGeneration({ config, cloud, writeToken, active, release: successor, stagedFrom,
    directory: input.directory, hashes: input.hashes, bundle: readFileSync(input.bundle), bundleSha256: input.bundleSha256,
    expectedLatest: input.expectedLatest, deadline: Math.min(until, now + 240_000), clock });
  return { candidate: { ...candidate, successor: upload.successor },
    files: upload.files, uploaded: upload.uploaded, transferredBytes: upload.transferredBytes };
}

export async function enqueueHostedPublication({ envelope, id, candidate, control, cloud, hold, config,
  expectedPrevious, now = Date.now }) {
  assert.ok(now() < candidate.until && await cloud.readDeployment() === candidate.active.workerVersion,
    "No eligible incumbent deployment for the candidate queue");
  await verifyStagedWorker(cloud, candidate.successor, config, now);
  const previous = await control.prepare("SELECT signature FROM hosted_publication_candidate WHERE slot=?").bind(1).first();
  if (previous?.signature === envelope.signature) return { outcome: "already-queued", candidateSha256: id };
  if (expectedPrevious !== undefined) {
    assert.equal(previous?.signature ?? null, expectedPrevious, "A new signed candidate replaced the renewal base");
  }
  const outstanding = unrecoveredPublicationClaim(await publicationEventsAvailable(control));
  assert.equal(await control.prepare(outstanding)
    .bind(candidate.active.workerVersion).first(), null, "An incumbent transition already has a claim");
  const batchSha256 = migrationDigest({ purpose: "queue-publication", id });
  const permit = await hold({ batchSha256, writes: 1 });
  assert.ok(permit?.batchSha256 === batchSha256 && permit.rows === 1 && now() < permit.deadline, "Publication queue is outside its budget");
  const stored = await control.prepare(`INSERT INTO hosted_publication_candidate(slot,candidate_sha256,body,signature)
    SELECT 1,?,?,? WHERE NOT EXISTS (${outstanding})
    ON CONFLICT(slot) DO UPDATE SET candidate_sha256=excluded.candidate_sha256, body=excluded.body, signature=excluded.signature
    WHERE hosted_publication_candidate.signature IS ? RETURNING signature`)
    .bind(id, envelope.body, envelope.signature, candidate.active.workerVersion, previous?.signature ?? null).first();
  assert.ok(stored?.signature === envelope.signature, "Publication queue changed during enqueue");
  return { outcome: "queued", candidateSha256: id };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [mode, input, output] = process.argv.slice(2);
  assert.ok(input && ["stamp", "seal", "seal-generation", "stage-generation", "enqueue"].includes(mode) && (mode === "enqueue" || output),
    "Supply stamp, seal, seal-generation, stage-generation or enqueue with a private input file and an output path when producing a file");
  const json = readFileSync(input, "utf8").replace(/^\uFEFF/, "");
  if (mode === "stamp") {
    const { settings, inspectedAssets, cataloguePaths } = await prepareHostedPublicationArtifacts(JSON.parse(json));
    writeFileSync(output, JSON.stringify(settings) + "\n", { flag: "wx", mode: 0o600 });
    console.log(JSON.stringify({ inspectedAssets, cataloguePaths }));
  } else if (mode === "seal" || mode === "seal-generation" || mode === "stage-generation") {
    const key = Buffer.from(process.env.CATALOGUE_PUBLISHER_SIGNING_KEY ?? "", "base64");
    try {
      let staged;
      if (mode === "stage-generation") {
        const env = process.env;
        const config = JSON.parse(env.CATALOGUE_PUBLISHER_CONFIG ?? "null");
        assert.ok(config?.workerName === "verdictgames-offline-scoped-preview", "Missing exact production publication configuration");
        const { accountId, workerName, visibilityDatabaseId } = config;
        const readToken = env.CATALOGUE_PUBLISHER_CF_READ_TOKEN;
        const cloud = createScopedRenewalCloudflare({ accountId, workerName, visibilityDatabaseId,
          workerReadToken: readToken, ledgerReadToken: readToken });
        const control = createPublicationD1({ accountId, databaseId: visibilityDatabaseId, readToken });
        staged = await prepareAndStageHostedGeneration(JSON.parse(json), { config, cloud, control,
          writeToken: env.CATALOGUE_PUBLISHER_WORKER_WRITE_TOKEN,
          openPrior: envelope => openHostedPublication(envelope, key) });
      }
      const body = mode === "seal" ? json : JSON.stringify(staged?.candidate ?? await prepareHostedGenerationCandidate(JSON.parse(json)));
      const envelope = { body, signature: publicationSignature(body, key) };
      const { id } = openHostedPublication(envelope, key);
      writeFileSync(output, JSON.stringify(envelope) + "\n", { flag: "wx", mode: 0o600 });
      console.log(JSON.stringify({ candidateSha256: id, ...(staged && { files: staged.files, uploaded: staged.uploaded,
        transferredBytes: staged.transferredBytes, workerVersion: staged.candidate.successor.workerVersion }) }));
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
    const readToken = env.CATALOGUE_PUBLISHER_CF_READ_TOKEN;
    const control = createPublicationD1({ accountId, databaseId: visibilityDatabaseId, readToken,
      writeToken: env.CATALOGUE_PUBLISHER_D1_WRITE_TOKEN });
    const cloud = createScopedRenewalCloudflare({ accountId, visibilityDatabaseId, workerName,
      workerReadToken: readToken, ledgerReadToken: readToken });
    const hold = createPublicationWriteBudget(control, () => readPublicationQuota({ ...config,
      analyticsToken: readToken, billingToken: readToken }));
    console.log(JSON.stringify(await enqueueHostedPublication({ envelope, ...opened, control, cloud, hold, config })));
  }
}
