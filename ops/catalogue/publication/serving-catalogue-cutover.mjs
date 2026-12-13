import assert from "node:assert/strict";
import { migrationDigest } from "./reconcile-current-data.mjs";
import { readServingCatalogueCompletion, servingCatalogueSwap } from "./prepare-serving-catalogue.mjs";
import { verifyFullCatalogueStageReceipt } from "./stage-full-catalogue.mjs";
import { verifySourceMutationPrefix } from "../transactions/guarded-source-mutations.mjs";

const digest = /^[a-f0-9]{64}$/;
const marker = "serving_catalogue_activation";
const schema = `CREATE TABLE ${marker} (
  slot INTEGER PRIMARY KEY CHECK(slot=1), generation TEXT NOT NULL,
  stage TEXT NOT NULL, plan TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('active','rolled-back')))`;
const schemaLimit = 128;
const schemaReads = 512;
const metadataReads = 8_192;
// These statements only rename tables and update their SQLite schema entries.
// Keep separate write envelopes for the forward and inverse transactions.
const swapWrites = 10 * schemaLimit + 2;
const tables = ["game", "facet", "game_search", "search_source", "search_text"];

export function servingCutoverBinding(candidate, { requireStagedRollback = true } = {}) {
  const { manifest } = candidate.plan ?? {};
  if (manifest?.fullCatalogueStage === undefined && manifest?.servingPlanSha256 === undefined &&
      manifest?.servingStaticCheckpointSha256 === undefined && !candidate.servingRollback) return null;
  assert.ok(candidate.kind === "generation" && digest.test(manifest.fullCatalogueStage ?? "") &&
    digest.test(manifest.servingPlanSha256 ?? "") && digest.test(manifest.servingStaticCheckpointSha256 ?? "") &&
    digest.test(candidate.successor?.generation ?? "") && candidate.canaries?.runtime === true &&
    candidate.successor.generation === migrationDigest(manifest) && candidate.active?.epoch === candidate.successor.epoch &&
    candidate.plan.expectedActive === candidate.active.generation && !candidate.withdrawal && !candidate.replacement &&
    !manifest.dirtySource && !manifest.steamScoreCorrection && !manifest.incumbentWithdrawal &&
    !manifest.providerMetadata && !manifest.providerRefresh && !manifest.discovery,
  "Signed serving cutover must be a standalone frozen catalogue generation");
  const { active, successor, servingRollback } = candidate;
  const { release, manifest: rollback } = servingRollback ?? {};
  assert.ok(release && rollback && digest.test(release.generation ?? "") &&
    migrationDigest(rollback) === release.generation && release.generation !== active.generation &&
    release.generation !== successor.generation && rollback.servingRollbackOf === successor.generation &&
    (!requireStagedRollback || (release.workerVersion !== active.workerVersion && release.workerVersion !== successor.workerVersion &&
      /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(release.workerVersion ?? "") &&
      digest.test(release.workerContentEtag ?? ""))) &&
    release.assetSha256 === active.assetSha256 && rollback.artifacts?.static === active.assetSha256 &&
    release.sitemapSha256 === active.sitemapSha256 && release.projectionSha256 === active.projectionSha256 &&
    rollback.sourceDigest === active.projectionSha256 && release.sourceControlsSha256 === successor.sourceControlsSha256 &&
    release.routingVersion === active.routingVersion && release.epoch === active.epoch && rollback.epoch === active.epoch &&
    Number.isSafeInteger(release.expiresAt) && release.expiresAt === rollback.expiresAt && release.expiresAt > candidate.until &&
    rollback.tombstonesSha256 === manifest.tombstonesSha256,
  "Serving cutover requires a distinct signed rollback certificate and staged Worker");
  return { stage: manifest.fullCatalogueStage, plan: manifest.servingPlanSha256, generation: successor.generation };
}

const suspension = candidate => "serving-cutover:" + candidate.successor.generation;

export function matchesServingSuspension(state, candidate) {
  return state.generation === candidate.active.generation && state.epoch === candidate.active.epoch &&
    state.manifestSha256 === suspension(candidate) && state.pending === 0;
}

export async function suspendServingCertificate(control, candidate) {
  const { active, successor } = candidate;
  assert.ok(servingCutoverBinding(candidate), "Serving suspension needs the exact signed cutover");
  const row = await control.prepare(`UPDATE visibility_certificate SET manifest_sha256=?
    WHERE generation=? AND epoch=? AND manifest_sha256=?
    AND EXISTS (SELECT 1 FROM visibility_epoch WHERE slot=1 AND active_generation=? AND epoch=?)
    AND NOT EXISTS (SELECT 1 FROM source_mutation_barrier INDEXED BY one_pending_source_mutation WHERE outcome IS NULL)
    AND NOT EXISTS (SELECT 1 FROM visibility_command INDEXED BY pending_visibility_cursor WHERE source_revision IS NULL)
    AND EXISTS (SELECT 1 FROM hosted_publication_transition h
      WHERE h.predecessor=? AND h.target=? AND h.candidate_sha256=? AND h.accepted_utc IS NULL
      AND EXISTS (SELECT 1 FROM hosted_publication_transition_event e
        WHERE e.predecessor=h.predecessor AND e.claim_utc=h.claim_utc AND e.event='promotion-intent'
        AND e.candidate_sha256=h.candidate_sha256 AND e.target=h.target)
      AND NOT EXISTS (SELECT 1 FROM hosted_publication_transition_event e
        WHERE e.predecessor=h.predecessor AND e.claim_utc=h.claim_utc
        AND e.event IN ('rollback-intent','activation-intent','recovered')
        AND e.candidate_sha256=h.candidate_sha256 AND e.target=h.target))
    RETURNING generation`, 32).bind(suspension(candidate), active.generation, active.epoch, active.generation,
    active.generation, successor.epoch, active.workerVersion, successor.workerVersion, migrationDigest(candidate)).first();
  assert.equal(row?.generation, active.generation, "The incumbent certificate could not be suspended safely");
}

export async function archiveServingSuspension(control, candidate, release, hold, clock = Date.now) {
  const { active } = candidate;
  assert.ok(release.generation === candidate.successor.generation ||
    release.generation === candidate.servingRollback.release.generation, "Invalid replacement for the suspended certificate");
  const historical = await control.prepare("SELECT manifest_sha256 FROM visibility_certificate WHERE generation=? AND epoch=?", 4)
    .bind(active.generation, active.epoch).first();
  if (historical?.manifest_sha256 === active.generation) return;
  assert.equal(historical?.manifest_sha256, suspension(candidate), "Historical serving certificate changed");
  const batchSha256 = migrationDigest({ purpose: "archive-serving-suspension", generation: release.generation,
    minute: Math.floor(clock() / 60_000) });
  const permit = await hold({ batchSha256, writes: 1 });
  assert.ok(permit?.batchSha256 === batchSha256 && permit.rows === 1 && clock() < permit.deadline,
    "Historical serving certificate cleanup is outside its write budget");
  // Restoring historical bytes cannot reopen the incumbent. The active pointer
  // must already be on one of the two distinct signed replacement certificates.
  const row = await control.prepare(`UPDATE visibility_certificate SET manifest_sha256=?
    WHERE generation=? AND epoch=? AND manifest_sha256=?
    AND EXISTS (SELECT 1 FROM visibility_epoch e JOIN visibility_certificate c
      ON c.generation=e.active_generation AND c.epoch=e.epoch
      WHERE e.slot=1 AND c.generation=? AND c.manifest_sha256=? AND c.epoch=?)
    RETURNING generation`, 24)
    .bind(active.generation, active.generation, active.epoch, suspension(candidate),
      release.generation, release.generation, release.epoch).first();
  assert.equal(row?.generation, active.generation, "Historical serving certificate cleanup lost its replacement fence");
}

export async function verifyServingCutoverReceipt(db, control, candidate) {
  const binding = servingCutoverBinding(candidate);
  assert.ok(binding, "Serving cutover is missing its signed plan");
  const { manifest } = candidate.plan;
  const sourceStage = await verifyFullCatalogueStageReceipt(db, manifest, candidate.source);
  const receipt = await readServingCatalogueCompletion(db, binding.stage, binding.plan);
  assert.ok(receipt && receipt.before === sourceStage.before && receipt.projectionDigest === sourceStage.projectionSha256 &&
    receipt.visibleIdentitySha256 === sourceStage.visibleIdentitySha256 && migrationDigest(receipt) === manifest.artifacts.d1,
  "Signed serving cutover does not match the durable completion receipt");
  assert.ok(await verifySourceMutationPrefix(control, receipt.before, candidate.successor.epoch),
    "Source mutations have advanced beyond the sealed serving stage");
  return binding;
}

export async function readServingCutoverState(db, binding) {
  const { results } = await db.prepare(`SELECT name,sql FROM sqlite_schema LIMIT ${schemaLimit + 1}`, schemaReads).bind().all();
  assert.ok(results.length <= schemaLimit, "Serving cutover schema exceeds its reservation");
  const entries = new Map(results.map(({ name, sql }) => [name, sql]));
  assert.ok(tables.every(table => entries.has(table)), "A live serving table is missing");
  const markerSchema = entries.get(marker);
  assert.ok(!markerSchema || markerSchema === schema, "Serving activation marker schema differs");
  const row = markerSchema && await db.prepare(`SELECT generation,stage,plan,state FROM ${marker} WHERE slot=1`, 4).bind().first();
  const next = tables.filter(table => entries.has("next_catalogue_" + table)).length;
  const previous = tables.filter(table => entries.has("previous_catalogue_" + table)).length;
  if (row) {
    const { state, ...record } = row;
    assert.deepEqual(record, binding, "Another signed serving generation owns the table swap");
    assert.ok(state === "active" ? previous === tables.length && next === 0 :
      state === "rolled-back" && next === tables.length && previous === 0, "Serving tables do not match the swap record");
    return state;
  }
  assert.ok(next === tables.length && previous === 0, "Staged serving tables do not match the swap record");
  return "staged";
}

export async function reserveServingCutover(binding, hold, { recovery = false, clock = Date.now } = {}) {
  const writes = recovery ? swapWrites : 2 * swapWrites;
  const batchSha256 = migrationDigest({ purpose: recovery ? "recover-serving-cutover" : "serving-cutover",
    ...binding, minute: Math.floor(clock() / 60_000) });
  const permit = await hold({ batchSha256, writes });
  return permit?.batchSha256 === batchSha256 && permit.rows === writes && clock() < permit.deadline
    ? { ...permit, binding } : null;
}

export async function switchServingCutover(db, binding, direction, permit, { admit, clock = Date.now } = {}) {
  const forward = direction === "activate";
  assert.ok(forward || direction === "rollback", "Invalid serving cutover direction");
  const target = forward ? "active" : "rolled-back";
  const before = await readServingCutoverState(db, binding);
  if (before === target) return { state: target, writes: 0 };
  assert.ok(!forward || before === "staged", "The serving swap was already reversed");
  assert.deepEqual(permit?.binding, binding, "Serving cutover needs its exact write reservation");
  assert.ok(permit.rows >= swapWrites && clock() < permit.deadline, "Serving cutover write reservation expired");
  await admit();
  assert.ok(clock() < permit.deadline, "Serving cutover write reservation expired before submission");

  const { stage, plan, generation } = binding;
  const current = `SELECT 1 FROM ${marker} WHERE slot=1`;
  const hasActiveSwap = before === "active";
  const exact = hasActiveSwap ? `EXISTS (${current} AND generation=? AND stage=? AND plan=? AND state='active')`
    : `NOT EXISTS (${current})`;
  const guard = db.prepare(`SELECT json_extract(CASE WHEN ${exact}
    AND EXISTS (SELECT 1 FROM next_catalogue_plan WHERE slot=1 AND digest=?)
    AND EXISTS (SELECT 1 FROM next_catalogue_verified WHERE digest=? AND stage=?)
    AND (unixepoch()+1)*1000 <= ?
    THEN '[1]' ELSE 'serving cutover state changed or expired' END,'$[0]')`, 16)
    .bind(...(hasActiveSwap ? [generation, stage, plan] : []), plan, plan, stage, permit.deadline);
  const batch = [
    db.prepare(schema.replace("CREATE TABLE ", "CREATE TABLE IF NOT EXISTS "), schemaReads).bind(),
    guard,
    ...(forward || hasActiveSwap ? servingCatalogueSwap(direction).map(sql => db.prepare(sql, metadataReads).bind()) : []),
    hasActiveSwap
      ? db.prepare(`UPDATE ${marker} SET state='rolled-back' WHERE slot=1`, 4).bind()
      : db.prepare(`INSERT INTO ${marker}(slot,generation,stage,plan,state) VALUES (1,?,?,?,?)`, 4)
        .bind(generation, stage, plan, target),
  ];
  let results;
  try {
    results = await db.batch(batch);
  } catch (error) {
    if (error?.name === 'D1ReadBudgetError' || error?.code === 'ERR_ASSERTION') throw error;
    if (await readServingCutoverState(db, binding) !== target) throw error;
    return { state: target, reconciled: true };
  }
  assert.ok(results.length === batch.length && results.every(row => row.success && Number.isSafeInteger(row.meta?.rows_written) &&
    row.meta.rows_written >= 0), "Serving cutover metering is incomplete");
  const writes = results.reduce((sum, row) => sum + row.meta.rows_written, 0);
  assert.ok(writes <= swapWrites, "Serving cutover exceeded its write reservation");
  assert.equal(await readServingCutoverState(db, binding), target, "Serving cutover did not verify");
  return { state: target, writes };
}
