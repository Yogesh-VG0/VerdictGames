import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { openHostedPublication, publicationSignature, verifyPublicationDeployment,
  verifyPublicationSourceSettlement, verifyWithdrawalSettlement } from "./hosted-publication.mjs";
import { createPublicationD1, openPublicationSource, readPublicationQuota, readRoutingCredential,
  verifyPublicationRouting, verifyPublicationSource, verifyStagedWorker } from "./hosted-publication-adapters.mjs";
import { publicationEventsAvailable, publicationJournalWriteKey, transitionJournal, unrecoveredPublicationClaim } from "./publication-transition-journal.mjs";
import { inspectCompactVisibility, createIdentityInventory } from "./visibility-export.mjs";
import { createPublicationWriteBudget } from "./publication-write-budget.mjs";
import { migrationDigest } from "./reconcile-current-data.mjs";
import { bindCurrentPublicDocuments } from "./build-current-public-documents.mjs";
import { createScopedRenewalCloudflare } from "./renew-scoped-publication.mjs";
import { servingCutoverBinding, verifyServingSourceReconciliation } from "./serving-catalogue-cutover.mjs";
import { stageHostedGeneration } from "./stage-hosted-generation.mjs";
import { deriveSteamRecoveryInput, expiredSteamUploadPredecessor, verifySteamPublicationIncumbent,
  verifySteamRecoveryPair } from "./steam-score-publication.mjs";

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
  state, hashes, settings, d1Receipt, canaries, distribution, withdrawal, replacement, servingRollback },
  { requireStagedRollback = true } = {}) {
  const manifest = plan?.manifest;
  assert.ok(manifest && plan.generation === migrationDigest(manifest) && plan.manifestSha256 === plan.generation &&
    plan.expectedActive === (replacement?.ledgerGeneration ?? active.generation) && plan.generation !== active.generation &&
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
  const candidate = { kind: "generation", plan, active, successor, source, from: window.from, until: window.until,
    denied: state.denied, canaries: { ...canaries, ...(Object.keys(changedDocuments).length && { changedDocuments }) },
    ...(withdrawal && { withdrawal }),
    ...(replacement && { replacement }),
    ...(distribution && { distribution }),
    ...(servingRollback && { servingRollback: { release: servingRollback.release, manifest: servingRollback.manifest,
      ...(servingRollback.previousBridge !== undefined && { previousBridge: servingRollback.previousBridge }) } }) };
  const serving = servingCutoverBinding(candidate, { requireStagedRollback });
  if (serving) assert.ok(d1Receipt.servingPlanSha256 === serving.plan && /^[1-9]\d{0,19}$/.test(d1Receipt.before ?? "") &&
    (!manifest.servingSourceWithdrawal || manifest.servingSourceWithdrawal.before === d1Receipt.before),
    "The signed serving generation lacks the verified completion receipt");
  return candidate;
}

export async function prepareAndStageHostedGeneration(input, { config, cloud, control, writeToken, openPrior, verifyRouting, clock = Date.now }) {
  const candidate = await prepareHostedGenerationCandidate({ ...input, worker: {} }, { requireStagedRollback: false });
  const { active, successor, from, until } = candidate;
  const now = clock();
  assert.ok(Number.isSafeInteger(from) && Number.isSafeInteger(until) && until > from &&
    until - from <= 86_400_000 && until > now && until < successor.expiresAt,
  "Changed-generation release window is invalid");
  const withdrawalProof = candidate.plan.manifest.servingSourceWithdrawal;
  if (withdrawalProof) assert.ok(await verifyServingSourceReconciliation(control, candidate, withdrawalProof.before),
    "The signed serving withdrawal no longer matches the protected source ledger");
  let stagedFrom;
  if (candidate.plan.manifest.steamScoreCorrection?.purpose === 'recovery') {
    assert.ok(typeof openPrior === 'function', 'Steam recovery staging requires the prior signed successor');
    const prior = openPrior(input.priorEnvelope ?? {}).candidate;
    verifySteamRecoveryPair(prior, candidate);
    assert.equal(input.bundleSha256, candidate.plan.manifest.steamScoreCorrection.bundleSha256,
      'Steam recovery must bind its inspected Worker bundle');
    assert.ok(now < prior.until, 'The signed Steam successor review window expired');
    await verifySteamPublicationIncumbent(cloud, control, prior.active);
    stagedFrom = prior.active;
  } else if (candidate.plan.manifest.steamScoreCorrection?.purpose === 'successor') {
    assert.equal(input.bundleSha256, candidate.plan.manifest.steamScoreCorrection.bundleSha256,
      'The Steam successor must bind its inspected Worker bundle');
    await verifySteamPublicationIncumbent(cloud, control, active);
  }
  let trustedLatest;
  if (candidate.replacement) {
    assert.equal(typeof openPrior, 'function', 'Replacement staging requires the prior signed candidate');
    const prior = openPrior(input.priorEnvelope);
    assert.equal(prior.id, candidate.replacement.priorCandidate, 'Replacement staging predecessor changed');
    trustedLatest = prior.candidate.successor;
  }
  const deadline = Math.min(until, now + 240_000);
  let expectedLatest = input.expectedLatest ?? trustedLatest?.workerVersion;
  if (input.expiredSteamPair !== undefined) {
    assert.ok(candidate.servingRollback && !candidate.servingRollback.release.workerVersion &&
      typeof openPrior === "function" && typeof verifyRouting === "function",
    "Steam pin handoff requires a new serving rollback and protected signing context");
    const prior = openPrior(input.expiredSteamPair.successor ?? {}).candidate;
    const recovery = openPrior(input.expiredSteamPair.recovery ?? {}).candidate;
    trustedLatest = expiredSteamUploadPredecessor(prior, recovery, active, now);
    await Promise.all([verifySteamPublicationIncumbent(cloud, control, active), verifyRouting(active)]);
    const queue = await control.prepare(`SELECT q.body->>'$.successor.workerVersion' AS target,
      h.accepted_utc AS accepted FROM hosted_publication_candidate q
      LEFT JOIN hosted_publication_transition h ON h.predecessor=q.body->>'$.active.workerVersion'
        AND h.candidate_sha256=q.candidate_sha256 AND h.target=q.body->>'$.successor.workerVersion'
      WHERE q.slot=1`, 16).bind().first();
    assert.ok(queue?.target === active.workerVersion && queue.accepted,
      "An unaccepted candidate still owns the protected queue");
    assert.ok(expectedLatest === undefined || expectedLatest === trustedLatest.workerVersion,
      "The requested upload pin differs from the expired Steam pair");
    expectedLatest = trustedLatest.workerVersion;
  }
  if (candidate.servingRollback) {
    const draft = input.servingRollback;
    const { release } = draft;
    if (release.workerVersion || release.workerContentEtag) {
      servingCutoverBinding(candidate);
      await verifyStagedWorker(cloud, release, config, clock);
      trustedLatest = release;
    } else {
      assert.equal(draft.hashes?.["sitemap-catalogue.xml"], active.sitemapSha256, "Serving rollback sitemap changed");
      const staged = await stageHostedGeneration({ config, cloud, writeToken, active, release, servingRollback: true,
        directory: draft.directory, hashes: draft.hashes, bundle: readFileSync(draft.bundle), bundleSha256: draft.bundleSha256,
        expectedLatest, trustedLatest, deadline, clock });
      trustedLatest = staged.successor;
      candidate.servingRollback = { manifest: draft.manifest, release: trustedLatest };
    }
    expectedLatest = trustedLatest.workerVersion;
  }
  const upload = await stageHostedGeneration({ config, cloud, writeToken, active, release: successor, stagedFrom,
    directory: input.directory, hashes: input.hashes, bundle: readFileSync(input.bundle), bundleSha256: input.bundleSha256,
    expectedLatest, replacement: candidate.replacement, trustedLatest, deadline, clock });
  const ready = { ...candidate, successor: upload.successor };
  servingCutoverBinding(ready);
  return { candidate: ready,
    files: upload.files, uploaded: upload.uploaded, transferredBytes: upload.transferredBytes };
}

export async function enqueueHostedPublication({ envelope, id, candidate, control, cloud, hold, config,
  expectedPrevious, openPrior, verifySource, now = Date.now }) {
  if (candidate.replacement) {
    return enqueueWithdrawalReplacement({ envelope, id, candidate, control, cloud, hold, config, openPrior, verifySource, now });
  }
  assert.ok(now() < candidate.until && await cloud.readDeployment() === candidate.active.workerVersion,
    "No eligible incumbent deployment for the candidate queue");
  if (candidate.plan?.manifest?.steamScoreCorrection?.purpose === "successor") {
    await verifyPublicationSourceSettlement(control, candidate);
  }
  await verifyStagedWorker(cloud, candidate.successor, config, now);
  if (servingCutoverBinding(candidate)) {
    const proof = candidate.plan.manifest.servingSourceWithdrawal;
    if (proof) assert.ok(await verifyServingSourceReconciliation(control, candidate, proof.before),
      "The signed serving withdrawal no longer matches the protected source ledger");
    await verifyStagedWorker(cloud, candidate.servingRollback.release, config, now);
  }
  const previous = await control.prepare(`SELECT signature, body->>'$.replacement.priorCandidate' IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM hosted_publication_transition WHERE candidate_sha256=q.candidate_sha256
      AND predecessor=q.body->>'$.active.workerVersion' AND accepted_utc IS NOT NULL) AS recovery_pending
    FROM hosted_publication_candidate q WHERE slot=?`).bind(1).first();
  if (previous?.signature === envelope.signature) return { outcome: "already-queued", candidateSha256: id };
  assert.ok(!previous?.recovery_pending, 'An unaccepted withdrawal replacement owns the queue');
  if (expectedPrevious !== undefined) {
    assert.equal(previous?.signature ?? null, expectedPrevious, "A new signed candidate replaced the renewal base");
  }
  const handoff = candidate.retireExpiredServing !== undefined;
  if (handoff) assert.ok(expectedPrevious && candidate.withdrawal && candidate.scopedWithdrawalRecovery,
    "A serving handoff requires the signed queue predecessor");
  const outstanding = handoff
    ? "SELECT 1 FROM hosted_publication_transition WHERE predecessor=?"
    : unrecoveredPublicationClaim(await publicationEventsAvailable(control));
  assert.equal(await control.prepare(outstanding)
    .bind(candidate.active.workerVersion).first(), null, "An incumbent transition already has a claim");
  const batchSha256 = migrationDigest({ purpose: "queue-publication", id });
  const permit = await hold({ batchSha256, writes: 1 });
  assert.ok(permit?.batchSha256 === batchSha256 && permit.rows === 1 && now() < permit.deadline, "Publication queue is outside its budget");
  if (handoff) assert.ok(now() < candidate.until, "Serving handoff expired before queue admission");
  const stored = await control.prepare(`INSERT INTO hosted_publication_candidate(slot,candidate_sha256,body,signature)
    SELECT 1,?,?,? WHERE NOT EXISTS (${outstanding})
    ${handoff ? `AND EXISTS (SELECT 1 FROM hosted_publication_candidate WHERE slot=1 AND candidate_sha256=? AND signature=?)
      AND EXISTS (SELECT 1 FROM visibility_epoch WHERE slot=1 AND epoch=? AND active_generation=?
        AND NOT EXISTS (SELECT 1 FROM visibility_certificate WHERE epoch=visibility_epoch.epoch
          AND generation=visibility_epoch.active_generation))
      AND NOT EXISTS (SELECT 1 FROM visibility_command WHERE source_revision IS NULL)
      AND NOT EXISTS (SELECT 1 FROM source_mutation_barrier WHERE outcome IS NULL)
      AND (SELECT count(*) FROM visibility_denied_games)=?
      AND NOT EXISTS (SELECT game_id FROM visibility_denied_games WHERE game_id NOT IN (SELECT value FROM json_each(?)))` : ""}
    ON CONFLICT(slot) DO UPDATE SET candidate_sha256=excluded.candidate_sha256, body=excluded.body, signature=excluded.signature
    WHERE hosted_publication_candidate.signature IS ? RETURNING signature`)
    .bind(id, envelope.body, envelope.signature, candidate.active.workerVersion,
      ...(handoff ? [candidate.retireExpiredServing, expectedPrevious, candidate.successor.epoch,
        candidate.active.generation, candidate.denied.length, JSON.stringify(candidate.denied)] : []), previous?.signature ?? null).first();
  assert.ok(stored?.signature === envelope.signature, "Publication queue changed during enqueue");
  return { outcome: "queued", candidateSha256: id };
}

async function enqueueWithdrawalReplacement({ envelope, id, candidate, control, cloud, hold, config, openPrior, verifySource, now }) {
  const { replacement, active, successor, withdrawal, denied } = candidate;
  assert.ok(typeof openPrior === 'function' && typeof verifySource === 'function' && now() >= candidate.from && now() < candidate.until &&
    await publicationEventsAvailable(control), 'Replacement requires the protected queue and signing context');
  const priorEnvelope = await control.prepare(`SELECT candidate_sha256,body,signature
    FROM hosted_publication_candidate WHERE slot=1`).bind().first();
  if (priorEnvelope?.signature === envelope.signature) return { outcome: 'already-queued', candidateSha256: id };
  const prior = openPrior(priorEnvelope);
  const before = prior.candidate;
  const journal = transitionJournal(control, hold, now);
  const claim = await journal.read(before.active.workerVersion);
  assert.ok(before.withdrawal && prior.id === replacement.priorCandidate && claim?.managed && !claim.recovered &&
    claim.claim_utc === replacement.claimedAt && claim.candidate_sha256 === prior.id &&
    claim.target === before.successor.workerVersion && successor.epoch === before.successor.epoch + 1 &&
    successor.generation !== before.successor.generation &&
    withdrawal.commandId === before.withdrawal.commandId && withdrawal.receiptSha256 === before.withdrawal.receiptSha256 &&
    migrationDigest(withdrawal.targets) === migrationDigest(before.withdrawal.targets) &&
    migrationDigest([...denied].sort()) === migrationDigest([...before.denied].sort()),
  'Replacement must preserve the exact settled withdrawal and prior claim');
  const fence = await cloud.readLedger();
  const deploymentDrift = replacement.deployment.version !== before.successor.workerVersion;
  const replaceCommitted = fence.generation === before.successor.generation &&
    fence.manifestSha256 === before.successor.generation &&
    (now() >= before.successor.expiresAt || deploymentDrift);
  const fenced = !claim.accepted_utc && fence.manifestSha256 === null &&
    fence.generation === (before.replacement?.ledgerGeneration ?? before.active.generation);
  assert.ok((replaceCommitted || fenced) && fence.epoch === before.successor.epoch && fence.pending === 0 &&
    fence.generation === replacement.ledgerGeneration &&
    migrationDigest(active) === migrationDigest(claim.accepted_utc ? before.successor : before.active) &&
    now() - Date.parse(claim.claim_utc) >= 120_000 &&
    (replaceCommitted || now() >= (before.withdrawal.recoveryUntil ?? before.until) || claim.activation_retried || deploymentDrift),
  'Outstanding withdrawal is still recoverable or its visibility fence changed');
  await verifyPublicationDeployment(cloud, candidate);
  await verifyWithdrawalSettlement(control, candidate);
  await verifyStagedWorker(cloud, successor, config, now);
  await verifySource(candidate);
  const readSchema = () => control.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name='hosted_withdrawal_replacement'").bind().first();
  if (!await readSchema()) {
    const batchSha256 = publicationJournalWriteKey({ purpose: 'provision-withdrawal-replacement' }, now());
    const budget = await hold({ batchSha256, writes: 4 });
    assert.ok(budget?.batchSha256 === batchSha256 && budget.rows === 4 && now() < Math.min(budget.deadline, candidate.until),
      'Withdrawal replacement trigger provisioning is outside its write budget');
    await control.prepare(replacementTrigger.replace('CREATE TRIGGER', 'CREATE TRIGGER IF NOT EXISTS')).bind().all();
  }
  assert.equal((await readSchema())?.sql, replacementTrigger, 'Exact withdrawal replacement trigger is required');
  const budgetKey = publicationJournalWriteKey({ purpose: 'queue-withdrawal-replacement', id }, now());
  const permit = await hold({ batchSha256: budgetKey, writes: 3 });
  assert.ok(permit?.batchSha256 === budgetKey && permit.rows === 3 && now() < Math.min(permit.deadline, candidate.until),
    'Replacement queue is outside its write budget');
  await verifyPublicationDeployment(cloud, candidate);
  await verifySource(candidate);
  assert.ok(now() < Math.min(permit.deadline, candidate.until), 'Replacement queue window expired');
  const stmt = (sql, ...values) => control.prepare(sql).bind(...values);
  const exactFence = `slot=1 AND epoch=? AND active_generation=?
    AND (SELECT manifest_sha256 FROM visibility_certificate WHERE epoch=visibility_epoch.epoch
      AND generation=visibility_epoch.active_generation) IS ?
    AND NOT EXISTS (SELECT 1 FROM visibility_command WHERE source_revision IS NULL)
    AND NOT EXISTS (SELECT 1 FROM source_mutation_barrier WHERE outcome IS NULL)`;
  // One SQL statement and its triggers are atomic through the REST API.
  const stored = await stmt(`UPDATE hosted_publication_candidate SET candidate_sha256=?, body=?, signature=?
      WHERE slot=1 AND candidate_sha256=? AND signature=?
      AND EXISTS (SELECT 1 FROM visibility_epoch WHERE ${exactFence})
      AND (SELECT count(*) FROM visibility_denied_games)=?
      AND NOT EXISTS (SELECT game_id FROM visibility_denied_games WHERE game_id NOT IN (SELECT value FROM json_each(?)))
      AND EXISTS (SELECT 1 FROM hosted_publication_transition WHERE predecessor=? AND claim_utc=?
        AND candidate_sha256=? AND target=? AND accepted_utc IS ?)
      RETURNING candidate_sha256`, id, envelope.body, envelope.signature, prior.id, priorEnvelope.signature,
    fence.epoch, fence.generation, fence.manifestSha256, denied.length, JSON.stringify(denied),
    before.active.workerVersion, claim.claim_utc, prior.id, before.successor.workerVersion, claim.accepted_utc).first();
  assert.equal(stored?.candidate_sha256, id, 'Replacement queue or visibility state changed');
  return { outcome: 'withdrawal-replacement-queued', candidateSha256: id, epoch: successor.epoch };
}

export const replacementTrigger = `CREATE TRIGGER hosted_withdrawal_replacement
AFTER UPDATE OF candidate_sha256 ON hosted_publication_candidate
WHEN NEW.candidate_sha256 <> OLD.candidate_sha256 AND NEW.body->>'$.replacement.priorCandidate' IS NOT NULL
BEGIN
  SELECT CASE WHEN NEW.body->>'$.replacement.priorCandidate' IS NOT OLD.candidate_sha256
    THEN RAISE(ABORT, 'Replacement candidate predecessor changed') END;
  UPDATE visibility_epoch SET epoch=epoch+1 WHERE slot=1 AND epoch=OLD.body->>'$.successor.epoch'
    AND epoch+1=NEW.body->>'$.successor.epoch'
    AND active_generation=NEW.body->>'$.replacement.ledgerGeneration'
    AND NOT EXISTS (SELECT 1 FROM visibility_command WHERE source_revision IS NULL)
    AND NOT EXISTS (SELECT 1 FROM source_mutation_barrier WHERE outcome IS NULL);
  SELECT CASE WHEN changes() <> 1 THEN RAISE(ABORT, 'Replacement visibility epoch changed') END;
  INSERT INTO hosted_publication_transition_event(predecessor,claim_utc,candidate_sha256,target,event,observed_utc,proof)
  SELECT predecessor,claim_utc,candidate_sha256,target,'recovered',strftime('%Y-%m-%dT%H:%M:%fZ','now'),
    json_object('reason','signed-withdrawal-replacement','replacement',NEW.candidate_sha256,
      'envelope',json_object('candidate_sha256',OLD.candidate_sha256,'body',OLD.body,'signature',OLD.signature))
  FROM hosted_publication_transition WHERE predecessor=OLD.body->>'$.active.workerVersion'
    AND claim_utc=NEW.body->>'$.replacement.claimedAt' AND candidate_sha256=OLD.candidate_sha256
    AND target=OLD.body->>'$.successor.workerVersion' AND accepted_utc IS NULL;
END`;

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [mode, input, output] = process.argv.slice(2);
  assert.ok(input && ["stamp", "seal", "seal-generation", "stage-generation", "stage-steam-recovery", "enqueue"].includes(mode) &&
    (mode === "enqueue" || output), "Supply a publication mode, private input file and output path when producing a file");
  const json = readFileSync(input, "utf8").replace(/^\uFEFF/, "");
  if (mode === "stamp") {
    const { settings, inspectedAssets, cataloguePaths } = await prepareHostedPublicationArtifacts(JSON.parse(json));
    writeFileSync(output, JSON.stringify(settings) + "\n", { flag: "wx", mode: 0o600 });
    console.log(JSON.stringify({ inspectedAssets, cataloguePaths }));
  } else if (mode === "seal" || mode === "seal-generation" || mode === "stage-generation" || mode === "stage-steam-recovery") {
    const key = Buffer.from(process.env.CATALOGUE_PUBLISHER_SIGNING_KEY ?? "", "base64");
    try {
      let staged;
      if (mode === "stage-generation" || mode === "stage-steam-recovery") {
        const env = process.env;
        const config = JSON.parse(env.CATALOGUE_PUBLISHER_CONFIG ?? "null");
        assert.ok(config?.workerName === "verdictgames-offline-scoped-preview", "Missing exact production publication configuration");
        const { accountId, workerName, visibilityDatabaseId } = config;
        const readToken = env.CATALOGUE_PUBLISHER_CF_READ_TOKEN;
        const cloud = createScopedRenewalCloudflare({ accountId, workerName, visibilityDatabaseId,
          workerReadToken: readToken, ledgerReadToken: readToken });
        const control = createPublicationD1({ accountId, databaseId: visibilityDatabaseId, readToken });
        const request = JSON.parse(json);
        const staging = mode === "stage-steam-recovery"
          ? { ...deriveSteamRecoveryInput(request, openHostedPublication(request.priorEnvelope ?? {}, key).candidate),
            priorEnvelope: request.priorEnvelope }
          : request;
        staged = await prepareAndStageHostedGeneration(staging, { config, cloud, control,
          writeToken: env.CATALOGUE_PUBLISHER_WORKER_WRITE_TOKEN,
          openPrior: envelope => openHostedPublication(envelope, key),
          verifyRouting: async release => verifyPublicationRouting(config,
            await readRoutingCredential(config, env), release) });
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
    let sql;
    try {
      const opened = openHostedPublication(envelope, key);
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
      if (opened.candidate.replacement) sql = await openPublicationSource(config, env);
      console.log(JSON.stringify(await enqueueHostedPublication({ envelope, ...opened, control, cloud, hold, config,
        openPrior: previous => openHostedPublication(previous, key),
        verifySource: candidate => verifyPublicationSource(candidate, sql, control) })));
    } finally {
      key.fill(0);
      await sql?.end({ timeout: 1 });
    }
  }
}
