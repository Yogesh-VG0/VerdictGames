import assert from "node:assert/strict";
import { reconcileStoreRelease } from "../../../src/lib/utils/store-release-history.mjs";
import { catalogueRows, insertRankIndex, placeholders, schema, statements } from "../database/catalogue-d1.mjs";
import { createSearchSource, searchSourceInsert, searchSourceSchema } from "../database/search-source-index.mjs";
import { migrationDigest } from "./reconcile-current-data.mjs";
import { publicationWriteHoldReadLimit, publicationWriteSettlementReadLimit } from "./publication-write-budget.mjs";
import { planFullCatalogueStage, restrictFrozenStage } from "./stage-full-catalogue.mjs";

const tables = ["game", "facet", "game_search", "search_source", "search_text"];
const maxBatchRows = 32;
const indexedReadLimit = 4;
const insertReadLimit = 256;
const batchReadLimit = publicationWriteHoldReadLimit + publicationWriteSettlementReadLimit +
  3 * indexedReadLimit + (maxBatchRows + 1) * insertReadLimit;
const checkpointReadLimit = plan => plan.batches.length + indexedReadLimit;
export const servingPassReadLimit = plan => checkpointReadLimit(plan) + batchReadLimit;
const maxBatchBytes = 256_000;
const schemaReadLimit = 4_096;
// Initial schema probe, receipt transaction, confirmation and one ambiguous-response check.
export const servingCompletionReadLimit = 4 * schemaReadLimit + publicationWriteHoldReadLimit + 20;
const servingCompletionSchema = `CREATE TABLE next_catalogue_verified (
  digest TEXT PRIMARY KEY, stage TEXT NOT NULL, receipt TEXT NOT NULL) WITHOUT ROWID`;
export const maxServingBatchesPerSlot = 96;
// D1 counts the table write and each ordinary secondary index. Local D1 reports
// one write for the sampled FTS inserts. Allow two per FTS row until the first
// separately metered hosted batch confirms the production figures.
const rowWriteReserve = { game: 4, facet: 1, game_search: 2, search_source: 1, search_text: 2 };
const stagedName = name => "next_catalogue_" + name;
const replaceTableNames = sql => sql.replace(/\b(game|facet|game_search|search_source|search_text|game_rank)\b/g, stagedName);

export const servingCandidateSchema = [
  ...[...schema, insertRankIndex, ...searchSourceSchema].map(replaceTableNames),
  `CREATE TABLE next_catalogue_plan (
    slot INTEGER PRIMARY KEY CHECK(slot=1), digest TEXT NOT NULL)`,
  `CREATE TABLE next_catalogue_batch (
    ordinal INTEGER PRIMARY KEY, digest TEXT NOT NULL)`,
];

const candidateInserts = {
  game: replaceTableNames(statements.game),
  facet: replaceTableNames(statements.facets),
  game_search: replaceTableNames(statements.search),
  search_source: replaceTableNames(searchSourceInsert.source),
  search_text: replaceTableNames(searchSourceInsert.texts),
};
const readbackColumns = {
  game: ["id", "slug", "title", "title_key", "developer_key", "publisher_key", "rank", "card", "detail", "facets"],
  facet: ["kind", "key", "rank", "game_id"],
  game_search: ["rowid", "title_key", "developer_key", "publisher_key"],
  search_source: ["ordinal", "evidence"],
};

/** Recover the exact public projection from a local copy of the certified staging plan. */
export function openServingCatalogueStage({ receipt, batches }) {
  assert.equal(receipt.batchesSha256.length, batches.length, "Incomplete full catalogue stage");
  const games = [];
  const players = [];
  const mobile = [];
  for (const [index, batch] of batches.entries()) {
    assert.equal(migrationDigest(batch), receipt.batchesSha256[index], "Full catalogue batch digest differs");
    for (const [ordinal, payload] of batch) {
      assert.equal(ordinal, games.length, "Full catalogue stage has a gap");
      const row = JSON.parse(payload);
      games.push(row.game);
      players.push(...row.players);
      mobile.push(...row.mobile);
    }
  }
  function ordered(rows, count) {
    assert.equal(rows.length, count, "Full catalogue related row count differs");
    return rows.sort(([a], [b]) => a - b).map(([ordinal, row], index) => {
      assert.equal(ordinal, index, "Related full catalogue row is missing or repeated");
      return row;
    });
  }
  const projection = { schemaVersion: receipt.schemaVersion, before: receipt.before, games,
    players: ordered(players, receipt.players), mobile: ordered(mobile, receipt.mobile) };
  const source = { kind: "frozen-projection", complete: true, controlsSha256: receipt.sourceControlsSha256,
    projectionSha256: receipt.projectionSha256 };
  const d1Receipt = { before: receipt.before, projectionDigest: receipt.projectionSha256,
    visibleIdentitySha256: receipt.visibleIdentitySha256 };
  assert.deepEqual(planFullCatalogueStage({ source, projection, d1Receipt }).receipt, receipt,
    "Local serving source does not reproduce the independently verified full stage");
  return { projection, d1Receipt };
}

// Only a separately approved discovery generation may carry a chart day.
// Never derive membership from the clock on a later staging pass.
export function validateServingChartDay(day, discovery, today = new Date().toISOString().slice(0, 10)) {
  assert.ok(discovery && typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day) &&
    Number.isFinite(Date.parse(day)) && new Date(day).toISOString().slice(0, 10) === day && day <= today,
    'Chart day requires discovery facets and a real, nonfuture UTC date');
}

/** Produce deterministic, byte-bounded serving-table batches without touching the incumbent or player overlays. */
export function prepareServingCatalogue(stage, expectedStage, discoveryEvidence, chartDay, prior) {
  assert.equal(stage.receipt.stage, expectedStage, "Serving preparation requires the independently verified stage ID");
  if (chartDay !== undefined) validateServingChartDay(chartDay, discoveryEvidence instanceof Map);
  const { projection, d1Receipt } = openServingCatalogueStage(stage);
  return assembleServingRows(projection, d1Receipt, expectedStage, discoveryEvidence, chartDay, prior);
}

// Reproduce a legacy plan ONLY as a digest-pinned key source. Its rows never
// become eligible for publication by this operation.
export function deriveRestrictedServingPlan(receipt, projection, manifest, denied, day, { reviewed = false } = {}) {
  const restricted = restrictFrozenStage(receipt, projection, manifest.fullCatalogueStage, denied);
  const base = assembleServingRows(projection, { before: receipt.before, projectionDigest: receipt.projectionSha256,
    visibleIdentitySha256: receipt.visibleIdentitySha256 }, receipt.stage);
  assert.equal(base.servingPlanSha256, manifest.servingPlanSha256, "Legacy physical keys cannot be reproduced");
  const plan = prepareServingCatalogue(restricted.stage, restricted.stage.receipt.stage, new Map(), day,
    { plan: base, expectedDigest: manifest.servingPlanSha256, historicalReplay: !reviewed });
  const identical = plan.batchesSha256.filter((hash, i) => hash === base.batchesSha256[i]).length;
  return { restricted, plan, identical, base };
}

function assembleServingRows(projection, d1Receipt, expectedStage, discoveryEvidence, chartDay, prior) {
  const observations = new Map(projection.games.map(row => [row.id, []]));
  for (const { game_id, recorded_at, player_count } of projection.players) {
    observations.get(game_id).push([recorded_at, player_count]);
  }
  // Keep the archived source intact. A new discovery generation must materialize
  // the same verified release milestone into cards, details and both indexes.
  const reviewed = discoveryEvidence && !prior?.historicalReplay;
  const games = projection.games.map(game => ({ ...(reviewed ? reconcileStoreRelease(game) : game),
    player_history: observations.get(game.id) }));
  // A replacement may anchor physical keys to an independently verified prior plan.
  // Never use a prior score, card or ranking decision to select the new membership.
  const ranks = [], ordinals = [], charts = [];
  if (prior) {
    const descriptor = readServingCataloguePlan(prior.plan);
    assert.equal(prior.expectedDigest, prior.plan.servingPlanSha256, "Replacement base plan changed");
    assert.ok(!descriptor.chartDay || chartDay, "Replacement cannot discard chart indexes");
    for (const [i, batch] of prior.plan.batches.entries()) {
      assert.equal(migrationDigest(batch), descriptor.batchesSha256[i], "Replacement checkpoint changed");
      for (const [table, fields] of batch) {
        if (table === "game") ranks.push([fields[0], fields[6]]);
        if (table === "search_source") ordinals.push([JSON.parse(fields[1]).id, fields[0]]);
        if (table === "facet" && fields[0] === "chart") charts.push(fields);
      }
    }
    assert.equal(ranks.length, descriptor.counts.game);
    assert.equal(ordinals.length, descriptor.counts.search_source);
  }
  const search = createSearchSource(games, projection.mobile, ordinals);
  const batches = [];
  const counts = Object.fromEntries(tables.map(table => [table, 0]));
  let batch = [];
  let bytes = 0;
  function add(table, fields) {
    const row = [table, fields];
    const size = Buffer.byteLength(JSON.stringify(row)) + 1;
    assert.ok(size + 2 <= maxBatchBytes, "One serving record exceeds the transport limit");
    if (batch.length === maxBatchRows || bytes + size + 2 > maxBatchBytes) {
      batches.push(batch);
      batch = [];
      bytes = 0;
    }
    batch.push(row);
    bytes += size;
    counts[table]++;
  }
  for (const row of catalogueRows(games, ranks, discoveryEvidence, chartDay && { day: chartDay, previous: charts })) {
    add("game", row.game);
    add("game_search", row.search);
    for (const facet of row.facets) add("facet", facet);
  }
  for (const row of search.source) add("search_source", row);
  for (const row of search.texts) add("search_text", row);
  if (batch.length) batches.push(batch);
  if (chartDay) {
    const ready = new Set();
    for (const chunk of batches) for (const [table, fields] of chunk)
      if (table === 'facet' && fields[0] === 'discovery-ready') ready.add(fields[1]);
    for (const chart of ['highest-rated', 'most-reviewed', 'hidden-gems', 'verdict-250'])
      assert.ok(ready.has(chart + '-v2'), 'Incomplete ranking projection: ' + chart);
  }
  if (prior) {
    // Preserve complete batch preimages where possible. Rebuild changed batches
    // from the new rows and append new facets after their parent games.
    const key = ([table, values]) => JSON.stringify([table, ...values.slice(0, table === "facet" ? 3 : 1)]);
    const pending = new Map(batches.flat().map(row => [key(row), row]));
    assert.equal(pending.size, Object.values(counts).reduce((n, count) => n + count, 0), "Duplicate replacement row");
    batches.length = 0;
    for (const table of tables) counts[table] = 0;
    const flush = () => {
      if (batch.length) batches.push(batch);
      batch = [];
      bytes = 0;
    };
    batch = [];
    bytes = 0;
    const inserted = new Set();
    for (const old of prior.plan.batches) {
      for (const previous of old) {
        const k = key(previous);
        const row = pending.get(k);
        if (!row || (row[0] === "facet" && !inserted.has(row[1][3]))) continue;
        if (row[0] === "game") inserted.add(row[1][0]);
        add(...row);
        pending.delete(k);
      }
      flush();
    }
    for (const row of pending.values()) add(...row);
    flush();
  }
  const descriptor = { stage: expectedStage, d1Receipt, counts, ...(prior && { replaces: prior.expectedDigest }), ...(chartDay && { chartDay }), batchesSha256: batches.map(migrationDigest) };
  return { ...descriptor, servingPlanSha256: migrationDigest(descriptor), batches };
}

export function readServingCataloguePlan(plan) {
  const { batches, servingPlanSha256, ...descriptor } = plan;
  assert.equal(migrationDigest(descriptor), servingPlanSha256, "Serving plan identity differs");
  assert.equal(batches.length, descriptor.batchesSha256.length, "Missing serving batches");
  return descriptor;
}

export async function installServingCatalogueStage(db, plan, hold, clock = Date.now, { allowInstall = true } = {}) {
  const descriptor = readServingCataloguePlan(plan);
  const names = servingCandidateSchema.map(sql => sql.match(/^CREATE (?:VIRTUAL TABLE|TABLE|UNIQUE INDEX) (\w+)/)[1]);
  const existing = await db.prepare(`SELECT name,sql FROM sqlite_schema WHERE name IN (${names.map(() => "?").join(",")}) ORDER BY name`)
    .bind(...names).all();
  const verify = async () => {
    const scope = await db.prepare("SELECT digest FROM next_catalogue_plan WHERE slot=1").bind().first();
    assert.equal(scope?.digest, plan.servingPlanSha256, "Candidate serving scope changed");
  };
  if (existing.results.length) {
    assert.deepEqual(existing.results.map(row => row.sql).sort(), [...servingCandidateSchema].sort(),
      "Candidate serving schema is incomplete or differs");
    await verify();
    return { outcome: "already-installed" };
  }
  if (!allowInstall) return { outcome: "serving-install-awaits-full-read-budget" };
  const writes = 256;
  const batchSha256 = migrationDigest({ purpose: "install-serving-catalogue-stage", descriptor, servingCandidateSchema });
  const permit = await hold({ batchSha256, writes });
  if (permit?.batchSha256 !== batchSha256 || permit.rows !== writes || clock() >= permit.deadline) return { outcome: "quota-deferred" };
  try {
    const result = await db.batch([...servingCandidateSchema.map(sql => db.prepare(sql).bind()),
      db.prepare("INSERT INTO next_catalogue_plan VALUES (1,?)").bind(plan.servingPlanSha256)]);
    assert.ok(result.length === servingCandidateSchema.length + 1 && result.every(row => row.success),
      "Candidate serving installer failed");
  } catch (error) {
    try { await verify(); } catch { throw error; }
  }
  await verify();
  return { outcome: "installed" };
}

/** The candidate tables retain their own FTS indexes and are invisible to production queries. */
export async function stageServingCatalogueBatch(db, plan, ordinal, hold, clock = Date.now) {
  const descriptor = readServingCataloguePlan(plan);
  const rows = plan.batches[ordinal];
  assert.ok(Number.isSafeInteger(ordinal) && rows?.length > 0 && rows.length <= maxBatchRows &&
    Buffer.byteLength(JSON.stringify(rows)) <= maxBatchBytes, "Invalid serving batch");
  const digest = migrationDigest(rows);
  assert.equal(digest, descriptor.batchesSha256[ordinal], "Serving batch digest differs");
  const scope = await db.prepare("SELECT digest FROM next_catalogue_plan WHERE slot=1", indexedReadLimit).bind().first();
  assert.equal(scope?.digest, plan.servingPlanSha256, "Candidate tables belong to a different serving plan");
  const checkpoint = () => db.prepare("SELECT digest FROM next_catalogue_batch WHERE ordinal=?", indexedReadLimit).bind(ordinal).first();
  const prior = await checkpoint();
  if (prior) {
    assert.equal(prior.digest, digest, "Serving batch checkpoint differs");
    return { outcome: "already-staged" };
  }
  const operations = rows.map(([table, values]) => {
    assert.ok(Object.hasOwn(candidateInserts, table), "Unexpected serving table");
    const base = candidateInserts[table];
    return db.prepare(base.endsWith("VALUES") ? base + " " + placeholders(values) : base, insertReadLimit).bind(...values);
  });
  const writes = 1 + rows.reduce((sum, [table]) => sum + rowWriteReserve[table], 0);
  const batchSha256 = migrationDigest({ purpose: "stage-serving-catalogue", plan: plan.servingPlanSha256, ordinal, digest });
  const permit = await hold({ batchSha256, writes });
  if (permit?.batchSha256 !== batchSha256 || permit.rows !== writes || clock() >= permit.deadline) {
    return { outcome: "quota-deferred" };
  }
  let results;
  try {
    results = await db.batch([...operations, db.prepare("INSERT INTO next_catalogue_batch VALUES (?,?)", insertReadLimit).bind(ordinal, digest)]);
  } catch (error) {
    if ((await checkpoint())?.digest !== digest) throw error;
    return { outcome: "reconciled" };
  }
  assert.ok(results.length === operations.length + 1 && results.every(result => result.success &&
    Number.isSafeInteger(result.meta?.rows_written) && result.meta.rows_written >= 0), "Unverified serving batch write result");
  const rowsWritten = results.reduce((sum, result) => sum + result.meta.rows_written, 0);
  assert.ok(rowsWritten <= writes, "Serving batch exceeded its reserved writes");
  assert.equal((await checkpoint())?.digest, digest, "Serving batch checkpoint missing");
  const releasedWrites = await permit.settle?.(rowsWritten);
  return { outcome: "staged", rowsWritten, ...(releasedWrites && { releasedWrites }) };
}

export async function runServingCatalogueStaging(db, plan, hold, { limit = 1, clock = Date.now, deadline = Infinity, remainingReads = () => Infinity, verify = true, sealOnly = false } = {}) {
  assert.ok(Number.isSafeInteger(limit) && limit > 0 && limit <= maxServingBatchesPerSlot, "Invalid serving staging batch limit");
  const descriptor = readServingCataloguePlan(plan);
  const rows = await db.prepare("SELECT ordinal,digest FROM next_catalogue_batch ORDER BY ordinal LIMIT ?", checkpointReadLimit(plan))
    .bind(plan.batches.length + 1).all();
  for (const { ordinal, digest } of rows.results) {
    assert.equal(digest, descriptor.batchesSha256[ordinal], "Candidate serving checkpoint differs");
  }
  const done = new Set(rows.results.map(({ ordinal }) => ordinal));
  const pending = plan.batches.map((_, ordinal) => ordinal).filter(ordinal => !done.has(ordinal));
  if (sealOnly) assert.equal(pending.length, 0, "Seal recovery requires all checkpoints");
  let spent = 0;
  let releasedWrites = 0;
  for (const ordinal of pending.slice(0, limit)) {
    if (clock() >= deadline || remainingReads() < batchReadLimit) break;
    const result = await stageServingCatalogueBatch(db, plan, ordinal, hold, clock);
    if (result.outcome === "quota-deferred") return { outcome: "quota-deferred", completed: done.size, spent,
      ...(releasedWrites && { releasedWrites }) };
    spent += result.rowsWritten ?? 0;
    releasedWrites += result.releasedWrites ?? 0;
    done.add(ordinal);
  }
  const progress = { completed: done.size, total: plan.batches.length, spent, ...(releasedWrites && { releasedWrites }) };
  if (done.size !== plan.batches.length) return { outcome: "checkpointed", ...progress };
  if (!verify || clock() >= deadline || remainingReads() < servingVerificationReadLimit(plan) + servingCompletionReadLimit) {
    return { outcome: "serving-stage-awaits-full-read-budget", ...progress };
  }
  return { outcome: "serving-stage-verified", ...progress, receipt: await verifyServingCatalogueStage(db, plan) };
}

function countReadLimit(table, count) {
  return table === "search_text" ? 22_000 : count + 4;
}

// A chart generation has many more facets. Verify cardinality in the same
// ordered pass that validates every facet digest, including an end sentinel.
const inlineFacetCount = (plan, table) => Boolean(plan.chartDay) && table === 'facet';
// FTS5 scans the preceding rowids again on each cursor page. The stored
// search terms fit in one bounded response. Include an extra row to detect
// additions and retain the exact per-record digest check below.
function pageSize(table, count) {
  return table === "game_search" ? count + 1 : 512;
}
function pageReads(table, count) {
  return pageSize(table, count) + 8;
}

export function servingVerificationReadLimit(plan) {
  const inventories = tables.reduce((sum, table) => sum + (inlineFacetCount(plan, table) ? 0 : countReadLimit(table, plan.counts[table])), 0);
  const pages = Object.keys(readbackColumns).reduce((sum, table) => {
    const count = plan.counts[table];
    return sum + Math.ceil(count / pageSize(table, count)) * pageReads(table, count);
  }, 0);
  // Schema probe and at most 1,500 immutable blocks, 32 per range read.
  const chartReads = plan.chartBlocks ? 4096 + (1 + Math.floor(1500 / 32)) * 68 : 0;
  return chartReads + indexedReadLimit + plan.batches.length + 4 + inventories + pages + plan.counts.game + 4;
}

export async function verifyServingCatalogueStage(db, plan, logicalPlan) {
  if (plan.chartBlocks !== undefined || plan.logicalPlan !== undefined) {
    assert.ok(logicalPlan && logicalPlan.servingPlanSha256 === plan.logicalPlan, 'Missing logical chart plan');
    const { compactServingPlan, verifyChartBlocks } = await import('./isolated-chart-stage.mjs');
    const expected = compactServingPlan(logicalPlan, plan.chartBlocks);
    assert.equal(expected.servingPlanSha256, plan.servingPlanSha256, 'Physical chart plan changed');
    assert.deepEqual(plan.batches.map(migrationDigest), expected.batchesSha256);
    await verifyChartBlocks(db, logicalPlan, plan.chartBlocks);
  }
  const descriptor = readServingCataloguePlan(plan);
  const scope = await db.prepare("SELECT digest FROM next_catalogue_plan WHERE slot=1", indexedReadLimit).bind().first();
  assert.equal(scope?.digest, plan.servingPlanSha256, "Candidate serving scope changed");
  const checkpoints = await db.prepare("SELECT ordinal,digest FROM next_catalogue_batch ORDER BY ordinal LIMIT ?", plan.batches.length + 4)
    .bind(plan.batches.length + 1).all();
  assert.deepEqual(checkpoints.results.map(({ ordinal, digest }) => [ordinal, digest]),
    descriptor.batchesSha256.map((digest, ordinal) => [ordinal, digest]), "Serving batches are incomplete");
  for (const table of tables) {
    if (inlineFacetCount(plan, table)) continue;
    const name = stagedName(table);
    const expected = descriptor.counts[table];
    const bound = countReadLimit(table, expected);
    const row = table === "search_text"
      ? await db.prepare(`SELECT count(*) AS count FROM (SELECT rowid FROM ${name} WHERE ${name} MATCH ? LIMIT ?)`, bound)
        .bind('shorts : "|all|"', expected + 1).first()
      : await db.prepare(`SELECT count(*) AS count FROM (SELECT 1 FROM ${name} LIMIT ?)`, bound).bind(expected + 1).first();
    assert.equal(row?.count, expected, "Serving row count changed for " + table);
  }
  const ordinaryRows = Object.fromEntries(Object.keys(readbackColumns).map(table => [table, new Map()]));
  for (const batch of plan.batches) {
    for (const [table, values] of batch) {
      if (!Object.hasOwn(ordinaryRows, table)) continue;
      const key = JSON.stringify(values.slice(0, table === "facet" ? 3 : 1));
      ordinaryRows[table].set(key, migrationDigest(values));
    }
  }
  for (const [table, columns] of Object.entries(readbackColumns)) {
    const keys = columns.slice(0, table === "facet" ? 3 : 1);
    const key = keys.join(",");
    let cursor = [];
    const size = pageSize(table, descriptor.counts[table]);
    for (let offset = 0; offset < descriptor.counts[table]; offset += size) {
      const where = cursor.length ? `WHERE (${key}) > ${placeholders(keys)}` : "";
      const left = descriptor.counts[table] - offset;
      const checkCount = inlineFacetCount(plan, table);
      const limit = checkCount && left <= size ? left + 1 : size;
      const { results } = await db.prepare(`SELECT ${columns.join(",")} FROM ${stagedName(table)}
        ${where} ORDER BY ${key} LIMIT ${limit}`, pageReads(table, descriptor.counts[table])).bind(...cursor).all();
      if (checkCount) assert.equal(results.length, Math.min(size, left), "Serving facet count changed");
      assert.ok(results.length > 0, "Serving readback ended before the expected row count");
      for (const row of results) {
        const values = columns.map(column => row[column]);
        const rowKey = JSON.stringify(values.slice(0, table === "facet" ? 3 : 1));
        const expected = ordinaryRows[table].get(rowKey);
        assert.equal(migrationDigest(values), expected, "Serving record differs from the exact plan: " + table);
        ordinaryRows[table].delete(rowKey);
      }
      cursor = keys.map(column => results.at(-1)[column]);
    }
    assert.equal(ordinaryRows[table].size, 0, "Serving readback is missing rows: " + table);
  }
  const { results } = await db.prepare("SELECT id,slug FROM next_catalogue_game ORDER BY id LIMIT ?", descriptor.counts.game + 4)
    .bind(descriptor.counts.game + 1).all();
  assert.equal(migrationDigest(results.map(row => [row.id, row.slug])), descriptor.d1Receipt.visibleIdentitySha256,
    "Serving catalogue identities differ from the sealed stage");
  return { ...descriptor.d1Receipt, servingPlanSha256: plan.servingPlanSha256 };
}

export async function readServingCatalogueCompletion(db, stage, digest) {
  const schema = await db.prepare("SELECT sql FROM sqlite_schema WHERE type='table' AND name='next_catalogue_verified' LIMIT 1",
    schemaReadLimit).bind().first();
  if (!schema) return null;
  assert.equal(schema.sql, servingCompletionSchema, "Serving completion schema changed");
  const row = await db.prepare("SELECT stage,receipt FROM next_catalogue_verified WHERE digest=?", indexedReadLimit).bind(digest).first();
  if (!row) return null;
  const receipt = JSON.parse(row.receipt);
  const scope = await db.prepare("SELECT digest FROM next_catalogue_plan WHERE slot=1", indexedReadLimit).bind().first();
  assert.ok(row.stage === stage && receipt.servingPlanSha256 === digest && scope?.digest === digest,
    "Serving completion differs from its staged scope");
  return receipt;
}

export async function sealServingCatalogueCompletion(db, plan, receipt, hold, clock = Date.now) {
  const expected = { ...plan.d1Receipt, servingPlanSha256: plan.servingPlanSha256 };
  assert.deepEqual(receipt, expected, "Serving completion requires the exact verified receipt");
  const prior = await readServingCatalogueCompletion(db, plan.stage, plan.servingPlanSha256);
  if (prior) {
    assert.deepEqual(prior, expected, "Durable serving receipt changed");
    return true;
  }
  const batchSha256 = migrationDigest({ purpose: "seal-serving-stage", stage: plan.stage, receipt });
  const writes = 8;
  const permit = await hold({ batchSha256, writes });
  if (permit?.batchSha256 !== batchSha256 || permit.rows !== writes || clock() >= permit.deadline) return false;
  try {
    const results = await db.batch([
      db.prepare(servingCompletionSchema.replace("CREATE TABLE ", "CREATE TABLE IF NOT EXISTS "), schemaReadLimit).bind(),
      db.prepare(`INSERT INTO next_catalogue_verified(digest,stage,receipt) VALUES (?,?,?)
        ON CONFLICT(digest) DO NOTHING`, indexedReadLimit).bind(plan.servingPlanSha256, plan.stage, JSON.stringify(receipt)),
    ]);
    assert.ok(results.length === 2 && results.every(row => row.success && Number.isSafeInteger(row.meta?.rows_written)) &&
      results.reduce((total, row) => total + row.meta.rows_written, 0) <= writes, "Serving receipt exceeded its write reservation");
  } catch (error) {
    if (!await readServingCatalogueCompletion(db, plan.stage, plan.servingPlanSha256)) throw error;
  }
  assert.deepEqual(await readServingCatalogueCompletion(db, plan.stage, plan.servingPlanSha256), expected,
    "Durable serving receipt did not verify");
  return true;
}

/** Execute these statements together under the protected publication fence. */
export function servingCatalogueSwap(direction) {
  assert.ok(direction === "activate" || direction === "rollback", "Unknown serving swap direction");
  return tables.flatMap(table => {
    const next = stagedName(table);
    const previous = "previous_catalogue_" + table;
    return direction === "activate"
      ? [`ALTER TABLE ${table} RENAME TO ${previous}`, `ALTER TABLE ${next} RENAME TO ${table}`]
      : [`ALTER TABLE ${table} RENAME TO ${next}`, `ALTER TABLE ${previous} RENAME TO ${table}`];
  });
}
