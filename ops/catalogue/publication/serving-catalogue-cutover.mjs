import { bridgeWindow } from './bridge-window.mjs';
import assert from "node:assert/strict";
import { refreshedBridgeRollback } from "./refreshed-bridge-rollback.mjs";
import { migrationDigest } from "./reconcile-current-data.mjs";
import { readServingCatalogueCompletion, servingCatalogueSwap } from "./prepare-serving-catalogue.mjs";
import { verifyFullCatalogueStageReceipt } from "./stage-full-catalogue.mjs";
import { verifySourceMutationPrefix } from "../transactions/guarded-source-mutations.mjs";

const digest = /^[a-f0-9]{64}$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const xid = /^[1-9]\d{0,19}$/;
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

export async function verifyServingSourceReconciliation(control, candidate, before) {
  const proof = candidate.plan.manifest.servingSourceWithdrawal;
  const { epoch } = candidate.successor;
  if (!proof) return verifySourceMutationPrefix(control, before, epoch);
  if (proof.before !== before) return false;

  // The extra sentinel rejects an unaccounted commit, including a tied XID.
  // The optional second settlement can only extend a withdrawal. It must
  // preserve the entire original hidden inventory and the intermediate seal.
  const chain = withdrawalChain(proof);
  if (!chain || !proof.gameIds.every(id => candidate.denied?.includes(id))) return false;
  const row = await control.prepare(`SELECT epoch,
      EXISTS(SELECT 1 FROM source_mutation_barrier INDEXED BY one_pending_source_mutation WHERE outcome IS NULL) AS pending,
      (SELECT json_group_array(json_array(command_id,source_xid,intent_sha256,receipt_sha256,
        automation_intent,hidden_games_json,deleted_games_json))
        FROM (
          SELECT command_id,source_xid,intent_sha256,receipt_sha256,automation_intent,hidden_games_json,deleted_games_json
          FROM source_mutation_barrier INDEXED BY source_mutation_committed_xid
          WHERE outcome='committed' ORDER BY length(source_xid) DESC,source_xid DESC LIMIT ${chain.length + 1}
        ) WHERE (length(source_xid), source_xid) >= (length(?), ?)) AS commits
    FROM visibility_epoch WHERE slot=1`, 24).bind(before, before).first();
  if (row?.epoch !== epoch || row.pending !== 0) return false;
  const commits = JSON.parse(row.commits);
  if (commits.length !== chain.length) return false;
  for (const [i, step] of chain.entries()) {
    const [command, sourceXid, intent, receipt, automation, hidden, deleted] = commits[chain.length - 1 - i];
    if (command !== step.commandId || sourceXid !== step.sourceXid || intent !== step.intentSha256 ||
        receipt !== step.receiptSha256 || automation !== null || !Array.isArray(JSON.parse(deleted)) ||
        JSON.parse(deleted).length !== 0 || migrationDigest(JSON.parse(hidden).sort()) !== migrationDigest(step.gameIds)) return false;
    const ids = step.gameIds.map(() => "?").join(",");
    const matches = await control.prepare(`SELECT count(*) AS matched FROM source_hidden_game
      WHERE game_id IN (${ids}) AND command_id=?`, 8 + step.gameIds.length * 4).bind(...step.gameIds, command).first();
    if (matches?.matched !== step.gameIds.length) return false;
  }
  return true;
}

function withdrawalChain(proof) {
  if (!Array.isArray(proof.gameIds) || proof.gameIds.length < 1 || proof.gameIds.length > 100 ||
      !proof.gameIds.every((id,i) => uuid.test(id) && (!i || proof.gameIds[i-1] < id))) return null;
  if (!Object.hasOwn(proof,'priorSettlement')) return [proof];
  const prior = proof.priorSettlement;
  if (!prior || Object.hasOwn(prior,'priorSettlement') || !withdrawalChain(prior) ||
      prior.before !== proof.before || !xid.test(proof.before) || !xid.test(prior.sourceXid) || !xid.test(proof.sourceXid) ||
      BigInt(prior.sourceXid) < BigInt(proof.before) || BigInt(proof.sourceXid) <= BigInt(prior.sourceXid) ||
      !uuid.test(prior.commandId) || prior.commandId === proof.commandId ||
      ![prior.intentSha256,prior.receiptSha256,prior.currentControlsSha256,prior.sealedControlsSha256].every(v=>digest.test(v)) ||
      prior.sealedControlsSha256 !== proof.sealedControlsSha256 ||
      prior.currentControlsSha256 !== proof.intermediateControlsSha256 ||
      prior.gameIds.length !== 6 || proof.gameIds.length !== 7 ||
      !prior.gameIds.every(id => proof.gameIds.includes(id))) return null;
  return [prior,{...proof,gameIds:proof.gameIds.filter(id => !prior.gameIds.includes(id))}];
}

export function servingProjectionBinding(candidate) {
  const { manifest } = candidate.plan ?? {};
  if (manifest?.fullCatalogueStage === undefined && manifest?.servingPlanSha256 === undefined &&
      manifest?.servingStaticCheckpointSha256 === undefined && manifest?.servingSourceWithdrawal === undefined &&
      !candidate.servingRollback) return null;
  assert.ok(candidate.kind === "generation" && digest.test(manifest.fullCatalogueStage ?? "") &&
    digest.test(manifest.servingPlanSha256 ?? "") && digest.test(manifest.servingStaticCheckpointSha256 ?? "") &&
    digest.test(candidate.successor?.generation ?? "") && candidate.canaries?.runtime === true &&
    candidate.successor.generation === migrationDigest(manifest) && candidate.active?.epoch === candidate.successor.epoch &&
    candidate.plan.expectedActive === candidate.active.generation && !candidate.withdrawal && !candidate.replacement &&
    !manifest.dirtySource && !manifest.steamScoreCorrection && !manifest.incumbentWithdrawal &&
    !manifest.providerMetadata && !manifest.providerRefresh && !manifest.discovery,
  "Signed serving cutover must be a standalone frozen catalogue generation");
  if (manifest.servingSourceWithdrawal !== undefined) {
    const proof = manifest.servingSourceWithdrawal;
    assert.ok(proof && withdrawalChain(proof) && uuid.test(proof.commandId ?? "") && digest.test(proof.intentSha256 ?? "") &&
      digest.test(proof.receiptSha256 ?? "") && xid.test(proof.before ?? "") &&
      digest.test(proof.sealedControlsSha256 ?? "") && digest.test(proof.currentControlsSha256 ?? "") &&
      proof.currentControlsSha256 === candidate.successor.sourceControlsSha256 &&
      xid.test(proof.sourceXid ?? "") && BigInt(proof.sourceXid) >= BigInt(proof.before) &&
      Array.isArray(proof.gameIds) && proof.gameIds.length > 0 && proof.gameIds.length <= 100 &&
      proof.gameIds.every((id, i) => typeof id === "string" && uuid.test(id) &&
        (i === 0 || proof.gameIds[i - 1] < id) && candidate.denied?.includes(id)),
    "Invalid signed serving source withdrawal proof");
  }
  return { stage: manifest.fullCatalogueStage, plan: manifest.servingPlanSha256, generation: candidate.successor.generation };
}

export function servingCutoverBinding(candidate, { requireStagedRollback = true } = {}) {
  const binding = servingProjectionBinding(candidate);
  if (!binding) return null;
  const { manifest } = candidate.plan;
  const { active, successor, servingRollback } = candidate;
  const { release, manifest: rollback } = servingRollback ?? {};
  const prior = servingRollback?.previousBridge;
  const repeat = prior?.fullCatalogueStage !== undefined;
  const markerGeneration = servingRollback?.tableGeneration;
  // A repeated restoration certifies the same active tables. The signer
  // checks the marker against the previous accepted, signed queue entry.
  if (repeat) {
    assert.ok(digest.test(markerGeneration ?? "") && candidate.recoveryPredecessor &&
      digest.test(candidate.recoveryPredecessor) && prior.fullCatalogueStage === binding.stage &&
      prior.servingPlanSha256 === binding.plan && prior.artifacts.d1 === manifest.artifacts.d1 &&
      migrationDigest(prior) === active.generation && active.generation !== successor.generation &&
      prior.expiresAt === active.expiresAt && successor.expiresAt > active.expiresAt);
  } else assert.equal(markerGeneration, undefined);
  let rollbackAssets = active.assetSha256;
  // A sealed withdrawal may have expired before the serving table swap.
  // Require the entire prior manifest to reproduce the acknowledged generation.
  // Neither changing just a date nor substituting an arbitrary package is valid.
  if (servingRollback?.previousBridge !== undefined) {
    assert.ok(manifest.servingSourceWithdrawal && bridgeWindow(candidate) &&
      (repeat || manifest.artifacts.static !== active.assetSha256) && digest.test(manifest.frozenDocumentsSha256 ?? ""));
    const expected = refreshedBridgeRollback(servingRollback.previousBridge, candidate);
    assert.deepEqual(rollback, expected.manifest);
    const pins = { ...release };
    delete pins.workerVersion;
    delete pins.workerContentEtag;
    assert.deepEqual(pins, expected.release);
    rollbackAssets = successor.assetSha256;
  }
  assert.ok(release && rollback && digest.test(release.generation ?? "") &&
    migrationDigest(rollback) === release.generation && release.generation !== active.generation &&
    release.generation !== successor.generation && rollback.servingRollbackOf === successor.generation &&
    (!requireStagedRollback || (release.workerVersion !== active.workerVersion && release.workerVersion !== successor.workerVersion &&
      /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(release.workerVersion ?? "") &&
      digest.test(release.workerContentEtag ?? ""))) &&
    release.assetSha256 === rollbackAssets && rollback.artifacts?.static === rollbackAssets &&
    release.sitemapSha256 === active.sitemapSha256 && release.projectionSha256 === active.projectionSha256 &&
    rollback.sourceDigest === active.projectionSha256 && release.sourceControlsSha256 === successor.sourceControlsSha256 &&
    release.routingVersion === active.routingVersion && release.epoch === active.epoch && rollback.epoch === active.epoch &&
    Number.isSafeInteger(release.expiresAt) && release.expiresAt === rollback.expiresAt && release.expiresAt > candidate.until &&
    rollback.tombstonesSha256 === manifest.tombstonesSha256,
  "Serving cutover requires a distinct signed rollback certificate and staged Worker");
  return repeat ? { ...binding, generation: markerGeneration } : binding;
}

export function servingInitialState(candidate) {
  return candidate.servingRollback?.tableGeneration ? "active" : "staged";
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
  assert.ok(await verifyServingSourceReconciliation(control, candidate, receipt.before),
    "Source mutations have advanced beyond the sealed serving stage");
  const withdrawal = manifest.servingSourceWithdrawal;
  if (withdrawal) {
    const state = await readServingCutoverState(db, binding);
    if (candidate.servingRollback.tableGeneration) assert.equal(state, "active");
    const table = state === "active" ? "game" : "next_catalogue_game";
    const ids = withdrawal.gameIds.map(() => "?").join(",");
    const exposed = await db.prepare(`SELECT id FROM ${table} WHERE id IN (${ids}) LIMIT 1`,
      8 + withdrawal.gameIds.length * 4).bind(...withdrawal.gameIds).first();
    assert.ok(!exposed, "A reconciled withdrawal is present in the sealed serving catalogue");
  }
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
