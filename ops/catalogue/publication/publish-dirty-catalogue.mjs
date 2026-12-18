import { reviewedOriginalEarlyAccessDay } from "../../../src/lib/utils/reviewed-release-timing.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { activatePlannedCatalogue, planCatalogueGeneration } from "./plan-catalogue-generation.mjs";
import { migrationDigest } from "./reconcile-current-data.mjs";
import { readDirtyPublicProjection, validSourceBinding } from "./read-dirty-public-projection.mjs";
import { stageDirtyCatalogue } from "./stage-dirty-catalogue.mjs";
import { distributeDirtyBatch, planDirtyDistribution, replayDirtyDistribution } from "./distribute-dirty-catalogue.mjs";
import { resumeDirtyStaging } from "./resume-dirty-staging.mjs";
import { verifyCapturedWithdrawals } from "./activate-captured-catalogue.mjs";
import { verifySourceMutationPrefix } from "../transactions/guarded-source-mutations.mjs";
import { currentIgdbInventory, igdbInventoryPath } from "./plan-igdb-playtime.mjs";
import { gameApiAssetPath, verifyGameApiAssets } from "./game-api-projections.mjs";

// Wire fields of the public Browse card only. Account, review and editorial
// payloads must never be copied into a sealed search response.
const publicCardFields = new Set(`id slug title subtitle coverImage headerImage screenshots platforms genres tags developer publisher
  releaseDate releaseTiming releaseDateTba description score verdictLabel verdictSummary pros cons monetization performanceNotes
  monetizationNotes steamUrl playStoreUrl steamAppId reviewCount userScore featured trending priceCurrent priceCurrency priceLowest
  priceDealUrl isFree currentPlayers peakPlayers24h playersUpdatedAt trailerUrl trailerThumbnail igdbRating igdbUrl wikipediaUrl
  wikipediaExcerpt metacriticUrl websiteUrl redditUrl steamRatingLabel steamReviewCount originalEarlyAccessDay rawgMetacritic rawgRating scoreSource lastEnrichedAt
  enrichmentSources hltbMain hltbExtras hltbCompletionist franchise isFeaturedManual isTrendingManual trendingReason momentum
  isProvisional releaseStatus confidence communityScore criticScore verdictScore`.split(/\s+/));
const pageFields = new Set(["items", "page", "pageSize", "total", "totalIsExact", "hasMore", "next", "notice"]);
const scalar = value => value === null || ["string", "boolean", "number"].includes(typeof value);

function verifiedCardEvidence(item) {
  if (Object.hasOwn(item, "steamReviewCount") &&
      (!Number.isSafeInteger(item.steamAppId) || item.steamAppId <= 0 || item.steamAppId > 4294967295 ||
       !Number.isSafeInteger(item.steamReviewCount) || item.steamReviewCount <= 0)) return false;
  return !Object.hasOwn(item, "originalEarlyAccessDay") ||
    (typeof item.originalEarlyAccessDay === "string" &&
      reviewedOriginalEarlyAccessDay(item.slug, item.steamAppId, item.releaseDate, item.id) === item.originalEarlyAccessDay);
}

export function verifyPublicPreparedPage(body, visible) {
  const page = JSON.parse(body);
  assert.ok(page?.success === true && Object.keys(page).every(key => key === "success" || key === "data") &&
    Array.isArray(page.data?.items) && page.data.items.length <= 25 &&
    Object.entries(page.data).every(([key, value]) => pageFields.has(key) && (key === "items" || scalar(value))) &&
    page.data.items.every(item => item && visible.has(item.id) && verifiedCardEvidence(item) && Object.entries(item).every(([key, value]) =>
      publicCardFields.has(key) && (key === "releaseTiming" && value !== null && typeof value === "object"
        ? Object.entries(value).every(([field, timing]) => ["precision", "value"].includes(field) && typeof timing === "string")
        : Array.isArray(value) ? value.every(scalar) : scalar(value)))),
    "Prepared catalogue contains an unverified game or nonpublic fields");
}

export async function stageCurrentCatalogue(sql, prior, expectedPriorDigest) {
  const delta = await readDirtyPublicProjection(sql, prior.before);
  if (!delta) return null;
  return stageDirtyCatalogue(prior, delta, expectedPriorDigest);
}

/** Resume source pages and D1 delivery with a bounded number of operations.
 * The distribution namespace must already be provisioned on the isolated binding.
 */
export async function prepareDirtyRelease({ db, reserveWrites, holdPublicationWrites, batchBudget = 2, ...sourceOptions }) {
  assert.ok(Number.isInteger(batchBudget) && batchBudget > 0 && batchBudget <= 4, "Invalid distribution step budget");
  const staged = await resumeDirtyStaging(sourceOptions);
  if (staged.outcome !== "staged") return staged;
  const plan = planDirtyDistribution(sourceOptions.prior, staged);
  const { results } = await db.prepare("SELECT ordinal FROM dirty_delta_batch_v1 WHERE distribution=? ORDER BY ordinal LIMIT 81")
    .bind(plan.distribution).all();
  const existing = new Set(results.map(row => row.ordinal));
  const pending = Array.from({ length: plan.batches }, (_, ordinal) => ordinal).filter(ordinal => !existing.has(ordinal));
  const reserve = holdPublicationWrites ? async ({ distribution, ordinal, writes }) => {
    const batchSha256 = migrationDigest({ distribution, ordinal, writes });
    const held = await holdPublicationWrites({ batchSha256, writes });
    return held?.batchSha256 === batchSha256 && held.rows === writes && Date.now() < held.deadline;
  } : reserveWrites;
  if (typeof reserve !== "function") throw new TypeError("Publication requires a quota reservation");
  for (const ordinal of pending.slice(0, batchBudget)) {
    await distributeDirtyBatch(db, plan, ordinal, reserve);
  }
  if (pending.length > batchBudget) return {
    outcome: "distribution-checkpointed", distribution: plan.distribution,
    completedBatches: existing.size + batchBudget,
  };
  const { receipt, ...replayed } = await replayDirtyDistribution(db, plan, sourceOptions.prior);
  return { outcome: "distributed", staged: replayed, distribution: plan, receipt };
}

export function staticRouteIdentityDigest(games, visibleAliases) {
  return migrationDigest([
    games.map(game => [game.id, game.slug, game.developer ?? null, Boolean(game.cover_image)]).sort(),
    [...visibleAliases].sort(),
  ]);
}

/** Bind materialized D1 bytes to the exact independently reconciled plan. */
export function planDirtyPublication(input, priorProjection, staged, d1Receipt, distributionReceipt) {
  const plan = planCatalogueGeneration(input);
  assert.ok(input.sourceBinding === undefined || validSourceBinding(input.sourceBinding), "Invalid publication source authority");
  const { projection, projectionDigest } = staged;
  assert.equal(staged.start, priorProjection.before, "Staged source window has a different starting fence");
  assert.equal(migrationDigest(priorProjection.games.map(game => [game.id, game.slug]).sort()),
    migrationDigest(input.source.baseline.games.filter(game => game.visible).map(game => [game.id, game.slug]).sort()),
    "Prior projected inventory differs from H0");
  assert.equal(migrationDigest(projection), projectionDigest, "Staged projection was changed");
  assert.equal(d1Receipt.projectionDigest, projectionDigest, "D1 has different projection bytes");
  assert.equal(d1Receipt.before, projection.before, "D1 has a different source fence");
  assert.equal(input.surfaces.d1.artifactSha256, migrationDigest(d1Receipt), "D1 receipt is not bound to the publication");
  assert.equal(d1Receipt.visibleIdentitySha256, plan.manifest.visibleIdentitySha256, "D1 has a different visible inventory");
  assert.equal(migrationDigest(projection.games.map(game => [game.id, game.slug]).sort()),
    plan.manifest.visibleIdentitySha256, "Independent source and staged identities differ");
  const discovery = new Map(projection.games.map(game => [game.id, { players: [], mobile: [] }]));
  for (const row of projection.players) discovery.get(row.game_id).players.push(row);
  for (const row of projection.mobile) discovery.get(row.game_id).mobile.push(row);
  const visibleSource = new Map(input.source.final.games.filter(game => game.visible).map(game => [game.id, game]));
  for (const game of projection.games) {
    const evidence = visibleSource.get(game.id);
    assert.ok(evidence?.metadataSha256 === migrationDigest(game) &&
      evidence.discoverySha256 === migrationDigest(discovery.get(game.id)), "Staged facts differ from the independent source");
  }
  assert.ok(BigInt(priorProjection.before) < BigInt(projection.before), "Source cursor did not advance");
  const visible = new Set(projection.games.map(game => game.id));
  const visibleAliases = input.source.final.aliases.filter(alias => visible.has(alias.id))
    .map(alias => [alias.slug, alias.id]).sort(([left], [right]) => left.localeCompare(right));
  const removed = priorProjection.games.map(game => game.id).filter(id => !visible.has(id)).sort();
  if (distributionReceipt) assert.ok(distributionReceipt.before === projection.before &&
    distributionReceipt.projectionDigest === projectionDigest && /^[a-f0-9]{64}$/.test(distributionReceipt.distribution),
  "Distribution receipt differs from the staged projection");
  const prepared = input.surfaces.preparedCatalogue;
  if (prepared !== undefined) {
    assert.ok(distributionReceipt && prepared.projectionDigest === projectionDigest &&
      Array.isArray(prepared.entries) && prepared.entries.length >= 1 && prepared.entries.length <= 24 &&
      prepared.sha256 === migrationDigest(prepared.entries), "Prepared catalogue differs from distributed projection");
    const keys = new Set();
    for (const { key, from, until, body } of prepared.entries) {
      assert.ok(typeof key === "string" && key.length <= 768 && !keys.has(key) &&
        Number.isSafeInteger(from) && Number.isSafeInteger(until) && from < until && until <= plan.manifest.expiresAt &&
        typeof body === "string" && Buffer.byteLength(body) <= 384 * 1024, "Invalid prepared catalogue entry");
      keys.add(key);
      verifyPublicPreparedPage(body, visible);
    }
  }
  const manifest = { ...plan.manifest, dirtySource: {
    start: priorProjection.before, before: projection.before, projectionDigest, removed,
    ...(input.sourceBinding && { sourceBinding: input.sourceBinding }),
    staticRouteIdentitySha256: staticRouteIdentityDigest(projection.games, visibleAliases),
    ...(distributionReceipt && { distributionReceipt }),
    // The base generation scopes the ranking cursors before response bytes
    // exist. The final generation additionally commits to those exact bytes.
    ...(prepared && { cursorGeneration: plan.generation, preparedPagesSha256: prepared.sha256 }),
  } };
  if (input.surfaces.static.servePublicDocuments === true) {
    assert.ok(distributionReceipt, "Public document activation requires verified D1 delivery");
    assert.ok(visibleAliases.length <= 1000, "Alias ownership verification exceeds its publication budget");
    manifest.dirtySource.publicDocuments = true;
    manifest.dirtySource.aliasOwners = visibleAliases;
    if (input.surfaces.static.gameApiAssets || Object.keys(input.surfaces.static.files).some(path => gameApiAssetPath.test(path))) {
      verifyGameApiAssets(input.surfaces.static.gameApiAssets, projection.games, input.surfaces.static.files,
        projectionDigest, manifest.expiresAt);
      manifest.dirtySource.gameApiAssets = input.surfaces.static.gameApiAssets;
    }
    if (Object.hasOwn(input.surfaces.static.files, igdbInventoryPath)) {
      const igdbInventorySha256 = createHash("sha256").update(currentIgdbInventory(projection)).digest("hex");
      assert.equal(input.surfaces.static.files[igdbInventoryPath], igdbInventorySha256,
        "IGDB inventory differs from the independently reconciled current projection");
      manifest.dirtySource.igdbInventorySha256 = igdbInventorySha256;
    }
  }
  const digest = migrationDigest(manifest);
  return { ...plan, manifest, generation: digest, manifestSha256: digest,
    ...(prepared && { preparedPack: { generation: digest, manifestSha256: digest,
      expiresAt: manifest.expiresAt, entries: prepared.entries, preparedOnly: true } }) };
}

export function verifiedDirtyServingPack(plan, now = Date.now()) {
  const { manifest, preparedPack: pack } = plan;
  const { dirtySource: window, ...baseManifest } = manifest;
  const digest = migrationDigest(manifest);
  assert.ok(plan.generation === digest && plan.manifestSha256 === digest &&
    Number.isSafeInteger(manifest.expiresAt) && now < manifest.expiresAt, "Generation is invalid or expired");
  assert.ok(window?.distributionReceipt?.before === window?.before &&
    window?.distributionReceipt?.projectionDigest === window?.projectionDigest &&
    /^[a-f0-9]{64}$/.test(window?.distributionReceipt?.receiptDigest ?? "") &&
    window?.cursorGeneration === migrationDigest(baseManifest) &&
    /^[a-f0-9]{64}$/.test(window?.preparedPagesSha256 ?? "") &&
    pack?.preparedOnly === true && pack.generation === digest && pack.manifestSha256 === digest &&
    pack.expiresAt === manifest.expiresAt && Array.isArray(pack.entries) && pack.entries.length > 0 &&
    migrationDigest(pack.entries) === window.preparedPagesSha256, "Prepared catalogue serving pack changed");
  return pack;
}

/** Resume with the same durably stored plan after lost activation or source ACK.
 * readD1Receipt must come from the staged immutable catalogue binding.
 */
export async function activateDirtyPublication({ plan, readD1Receipt, readDistributionReceipt, documents, ledger, acknowledge, now }) {
  const window = plan.manifest.dirtySource;
  assert.ok(window && BigInt(window.start) < BigInt(window.before), "Missing source projection fence");
  if (window.preparedPagesSha256 || plan.preparedPack) verifiedDirtyServingPack(plan, now);
  const receipt = await readD1Receipt();
  assert.deepEqual(receipt, { before: window.before, projectionDigest: window.projectionDigest,
    visibleIdentitySha256: plan.manifest.visibleIdentitySha256 }, "Staged D1 receipt changed");
  if (window.distributionReceipt) {
    assert.deepEqual(await readDistributionReceipt(), window.distributionReceipt, "D1 distribution receipt changed");
  }
  const state = await ledger.publicationState();
  assert.ok(state.pending === 0 && state.epoch === plan.manifest.epoch &&
    migrationDigest([...state.denied].sort()) === plan.manifest.tombstonesSha256 &&
    window.removed.every(id => state.denied.includes(id)), "D1 withdrawal coverage or epoch changed");
  if (window.publicDocuments === true) {
    assert.ok(documents?.source && documents.primaryLedger && typeof documents.readHandoff === "function" &&
      typeof documents.readHostedReceipt === "function" && Array.isArray(window.aliasOwners) &&
      typeof documents.verifySourceCutoff === "function" &&
      window.aliasOwners.length <= 1000 && (window.aliasOwners.length === 0 || typeof documents.readAliasOwners === "function"),
    "Public documents require live hosted, alias and withdrawal verification");
    const hosted = await documents.readHostedReceipt();
    assert.ok(hosted?.generation === plan.generation && hosted.staticSha256 === plan.manifest.artifacts.static &&
      /^[a-f0-9-]{36}$/.test(hosted.versionId) && hosted.workerFirst === true,
      "Hosted documents do not match the exact Worker-first generation");
    await verifyCapturedWithdrawals({ source: documents.source, readHandoff: documents.readHandoff, ledger, plan });
    for (let offset = 0; offset < window.aliasOwners.length; offset += 100) {
      const expected = window.aliasOwners.slice(offset, offset + 100);
      const observed = await documents.readAliasOwners(expected.map(([name]) => name));
      assert.deepEqual(observed, expected, "Legacy alias no longer matches the authoritative owner");
    }
    assert.ok(window.sourceBinding === undefined || validSourceBinding(window.sourceBinding), "Invalid publication source authority");
    assert.equal(await documents.verifySourceCutoff(window.before, window.sourceBinding), true,
      "Current dirty source authority or checkpoint no longer matches the candidate");
    assert.equal(await verifySourceMutationPrefix(documents.primaryLedger, window.before, plan.manifest.epoch), true,
      "Source mutation receipt is pending or newer than the candidate");
  }
  await activatePlannedCatalogue(ledger, plan, now);
  assert.equal(await acknowledge(window.start, window.before), true, "Active publication acknowledgement needs recovery");
  return plan.generation;
}

/** The separate trusted acknowledgement connection is never the projection reader. */
export async function acknowledgeDirtyPublication(sql, start, before) {
  const [result] = await sql`SELECT catalogue_dirty.acknowledge(${start}::xid8,${before}::xid8) AS saved`;
  if (result.saved) return true;
  const [row] = await sql`SELECT acknowledged_before::text AS checkpoint FROM catalogue_dirty.publisher_checkpoint WHERE singleton`;
  return row?.checkpoint === before;
}
