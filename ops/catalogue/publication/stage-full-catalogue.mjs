import { openAdministrativeReadBudget } from "./administrative-read-budget.mjs";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { projectCurrentPublicGame } from "../database/public-catalogue-projection.mjs";
import { createPublicationD1, readPublicationQuota } from "./hosted-publication-adapters.mjs";
import { createPublicationWriteBudget } from "./publication-write-budget.mjs";
import { migrationDigest } from "./reconcile-current-data.mjs";

const sha = /^[0-9a-f]{64}$/;
const maxGames = 20_000;
const maxBatchRows = 20;
const maxBatchBytes = 256_000;
const writeWeight = 2;

export const fullCatalogueStageSchema = [
  `CREATE TABLE IF NOT EXISTS full_catalogue_stage_game (
    stage TEXT NOT NULL, ordinal INTEGER NOT NULL, payload TEXT NOT NULL CHECK (json_valid(payload)),
    PRIMARY KEY(stage,ordinal)) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS full_catalogue_stage_batch (
    stage TEXT NOT NULL, ordinal INTEGER NOT NULL, digest TEXT NOT NULL,
    PRIMARY KEY(stage,ordinal)) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS full_catalogue_stage_receipt (
    stage TEXT PRIMARY KEY, receipt TEXT NOT NULL CHECK (json_valid(receipt))) WITHOUT ROWID`,
];

function attach(rows, byId, field) {
  for (const [ordinal, row] of rows.entries()) {
    const target = byId.get(row.game_id);
    assert.ok(target, "Sealed related row lacks a visible game");
    target[field].push([ordinal, row]);
  }
}

export function planFullCatalogueStage({ source, projection, d1Receipt }) {
  assert.ok(source?.kind === "frozen-projection" && source.complete === true &&
    sha.test(source.controlsSha256 ?? "") && source.projectionSha256 === migrationDigest(projection) &&
    d1Receipt?.before === projection.before && d1Receipt.projectionDigest === source.projectionSha256,
  "The full catalogue stage requires the matching sealed source and D1 detail receipt");
  const { games, players, mobile, schemaVersion, before } = projection;
  assert.ok(schemaVersion === 1 && games.length > 0 && games.length <= maxGames, "Invalid full catalogue scope");
  const rows = games.map(game => {
    const projected = projectCurrentPublicGame(game);
    assert.ok(projected && migrationDigest(projected) === migrationDigest(game), "Nonpublic game in full catalogue");
    return { game, players: [], mobile: [] };
  });
  const byId = new Map(rows.map(row => [row.game.id, row]));
  assert.equal(byId.size, games.length, "Duplicate full catalogue game UUID");
  assert.equal(new Set(games.map(game => game.slug)).size, games.length, "Duplicate full catalogue slug");
  const visibleIdentitySha256 = migrationDigest(games.map(({ id, slug }) => [id, slug]).sort());
  assert.equal(visibleIdentitySha256, d1Receipt.visibleIdentitySha256);
  attach(players, byId, "players");
  attach(mobile, byId, "mobile");
  const batches = [];
  let batch = [];
  let size = 0;
  for (const [ordinal, row] of rows.entries()) {
    const payload = JSON.stringify(row);
    const bytes = Buffer.byteLength(payload);
    assert.ok(bytes <= maxBatchBytes, "A sealed game exceeds the batch transport budget");
    if (batch.length === maxBatchRows || size + bytes > maxBatchBytes) {
      batches.push(batch);
      batch = [];
      size = 0;
    }
    batch.push([ordinal, payload]);
    size += bytes;
  }
  batches.push(batch);
  const descriptor = { kind: "full-catalogue-stage-v1", schemaVersion, before, games: games.length,
    players: players.length, mobile: mobile.length, sourceControlsSha256: source.controlsSha256,
    projectionSha256: source.projectionSha256, visibleIdentitySha256,
    batchesSha256: batches.map(migrationDigest) };
  return { receipt: { ...descriptor, stage: migrationDigest(descriptor) }, batches };
}

function checkDescriptor(receipt) {
  const { stage, ...descriptor } = receipt;
  assert.ok(descriptor.kind === "full-catalogue-stage-v1" && stage === migrationDigest(descriptor) &&
    descriptor.schemaVersion === 1 && Number.isSafeInteger(descriptor.games) && descriptor.games > 0 &&
    descriptor.games <= maxGames && [descriptor.players, descriptor.mobile].every(n => Number.isSafeInteger(n) && n >= 0) &&
    [descriptor.sourceControlsSha256, descriptor.projectionSha256, descriptor.visibleIdentitySha256].every(s => sha.test(s)) &&
    descriptor.batchesSha256.length > 0 && descriptor.batchesSha256.length <= descriptor.games &&
    descriptor.batchesSha256.every(s => sha.test(s)), "Invalid full catalogue stage descriptor");
}

// Restrict a previously sealed snapshot under today's public policy. This is
// preparation only. It cannot authorize staging, replace a source mutation
// proof or confer a new observation time on the retained rows.
export function restrictFrozenStage(receipt, projection, expectedStage, denied) {
  checkDescriptor(receipt);
  assert.ok(receipt.stage === expectedStage && projection.schemaVersion === receipt.schemaVersion &&
    projection.before === receipt.before && projection.games.length === receipt.games &&
    projection.players.length === receipt.players && projection.mobile.length === receipt.mobile &&
    migrationDigest(projection) === receipt.projectionSha256 &&
    migrationDigest(projection.games.map(g => [g.id, g.slug]).sort()) === receipt.visibleIdentitySha256,
  "Replacement source differs from the pinned frozen inventory");
  assert.ok(Array.isArray(denied) && new Set(denied).size === denied.length &&
    denied.every(id => typeof id === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)),
  "Invalid withdrawal inventory");
  const hidden = new Set(denied);
  const original = new Set(projection.games.map(game => game.id));
  assert.equal(original.size, receipt.games, "Duplicate frozen identity");
  const games = projection.games.filter(game => !hidden.has(game.id) && projectCurrentPublicGame(game));
  const visible = new Set(games.map(game => game.id));
  const retain = row => {
    assert.ok(original.has(row.game_id), "Unowned frozen evidence");
    return visible.has(row.game_id);
  };
  const next = { ...projection, games, players: projection.players.filter(retain), mobile: projection.mobile.filter(retain) };
  const source = { kind: "frozen-projection", complete: true, controlsSha256: receipt.sourceControlsSha256,
    projectionSha256: migrationDigest(next) };
  const d1Receipt = { before: receipt.before, projectionDigest: source.projectionSha256,
    visibleIdentitySha256: migrationDigest(games.map(({ id, slug }) => [id, slug]).sort()) };
  const stage = planFullCatalogueStage({ source, projection: next, d1Receipt });
  const excluded = [...original].filter(id => !visible.has(id)).sort();
  return { stage, projection: next, lineage: { parent: expectedStage, stage: stage.receipt.stage,
    deniedSha256: migrationDigest([...hidden].sort()), excluded } };
}

export function bindFullCatalogueStage(manifest, source, receipt) {
  checkDescriptor(receipt);
  const withdrawal = manifest.servingSourceWithdrawal;
  const matchesControls = withdrawal === undefined
    ? receipt.sourceControlsSha256 === source.controlsSha256
    : withdrawal?.before === receipt.before && withdrawal.sealedControlsSha256 === receipt.sourceControlsSha256 &&
      withdrawal.currentControlsSha256 === source.controlsSha256;
  assert.ok(manifest.fullCatalogueStage === receipt.stage && !manifest.dirtySource &&
    source.kind === "frozen-projection" && source.complete === true &&
    matchesControls && receipt.projectionSha256 === source.projectionSha256 &&
    receipt.projectionSha256 === manifest.sourceDigest && receipt.visibleIdentitySha256 === manifest.visibleIdentitySha256,
  "Signed full catalogue stage does not match the sealed release");
  return receipt;
}

export async function verifyFullCatalogueStageReceipt(db, manifest, source) {
  const { fullCatalogueStage } = manifest;
  assert.match(fullCatalogueStage ?? "", sha);
  const row = await db.prepare("SELECT receipt FROM full_catalogue_stage_receipt WHERE stage=?", 4).bind(fullCatalogueStage).first();
  assert.ok(row?.receipt, "Signed full catalogue stage lacks its independently verified hosted receipt");
  return bindFullCatalogueStage(manifest, source, JSON.parse(row.receipt));
}

async function readBatch(db, stage, ordinal) {
  return db.prepare("SELECT digest FROM full_catalogue_stage_batch WHERE stage=? AND ordinal=?").bind(stage, ordinal).first();
}

export async function stageFullCatalogueBatch(db, receipt, ordinal, batch, hold, clock = Date.now) {
  checkDescriptor(receipt);
  const { stage } = receipt;
  const digest = receipt.batchesSha256[ordinal];
  assert.ok(digest && batch.length > 0 && batch.length <= maxBatchRows && digest === migrationDigest(batch) &&
    batch.reduce((size, [, payload]) => size + Buffer.byteLength(payload), 0) <= maxBatchBytes,
  "Full catalogue batch differs from the verified plan");
  const prior = await readBatch(db, stage, ordinal);
  if (prior) {
    assert.equal(prior.digest, digest, "Conflicting full catalogue checkpoint");
    return "already-staged";
  }
  const writes = (batch.length + 1) * writeWeight;
  const batchSha256 = migrationDigest({ stage, ordinal, digest });
  const permit = await hold({ batchSha256, writes });
  if (permit?.batchSha256 !== batchSha256 || permit.rows !== writes || clock() >= permit.deadline) return "deferred";
  const statements = batch.map(([position, payload]) => db.prepare(`INSERT INTO full_catalogue_stage_game
    (stage,ordinal,payload) VALUES (?,?,?) ON CONFLICT DO NOTHING`).bind(stage, position, payload));
  statements.push(db.prepare(`INSERT INTO full_catalogue_stage_batch (stage,ordinal,digest)
    VALUES (?,?,?) ON CONFLICT DO NOTHING`).bind(stage, ordinal, digest));
  const result = await db.batch(statements).catch(async error => {
    if ((await readBatch(db, stage, ordinal))?.digest !== digest) throw error;
    return null;
  });
  if (result) assert.ok(result.length === statements.length && result.every(row => row.success) &&
    result.reduce((sum, row) => sum + row.meta.rows_written, 0) <= writes,
  "Full catalogue batch did not complete within its write hold");
  assert.equal((await readBatch(db, stage, ordinal))?.digest, digest, "Full catalogue checkpoint did not verify");
  return "staged";
}

export async function readFullCatalogueStage(db, receipt) {
  checkDescriptor(receipt);
  const { stage, batchesSha256 } = receipt;
  const checkpoints = await db.prepare(`SELECT ordinal,digest FROM full_catalogue_stage_batch
    WHERE stage=? ORDER BY ordinal LIMIT ?`, batchesSha256.length + 4).bind(stage, batchesSha256.length + 1).all();
  assert.deepEqual(checkpoints.results.map(({ ordinal, digest }) => [ordinal, digest]),
    batchesSha256.map((digest, ordinal) => [ordinal, digest]), "Full catalogue checkpoints are incomplete");
  const games = [];
  const players = [];
  const mobile = [];
  for (let next = 0; next < receipt.games;) {
    const { results } = await db.prepare(`SELECT ordinal,payload FROM full_catalogue_stage_game
      WHERE stage=? AND ordinal>=? AND ordinal<? ORDER BY ordinal LIMIT 64`, 68).bind(stage, next, receipt.games).all();
    assert.ok(results.length > 0, "Full catalogue stage has missing rows");
    for (const { ordinal, payload } of results) {
      assert.equal(ordinal, next++, "Full catalogue stage has a gap");
      const row = JSON.parse(payload);
      games.push(row.game);
      players.push(...row.players);
      mobile.push(...row.mobile);
    }
  }
  assert.equal(games.length, receipt.games);
  // The (stage,ordinal) key seeks directly to the first unexpected row.
  // A generic scan reservation cannot fit after two full projection reads.
  assert.equal(await db.prepare("SELECT 1 FROM full_catalogue_stage_game WHERE stage=? AND ordinal>=? LIMIT 1", 4)
    .bind(stage, receipt.games).first(), null, "Full catalogue stage has extra rows");
  function ordered(rows, count) {
    assert.equal(rows.length, count);
    return rows.sort(([a], [b]) => a - b).map(([ordinal, row], index) => {
      assert.equal(ordinal, index, "Related row ordinal is missing or repeated");
      return row;
    });
  }
  const projection = { schemaVersion: receipt.schemaVersion, before: receipt.before, games,
    players: ordered(players, receipt.players), mobile: ordered(mobile, receipt.mobile) };
  assert.equal(migrationDigest(projection), receipt.projectionSha256, "Hosted full catalogue bytes differ from sealed source");
  assert.equal(migrationDigest(games.map(({ id, slug }) => [id, slug]).sort()), receipt.visibleIdentitySha256);
  return projection;
}

// Recompute the projection from D1 even when a receipt exists. A prior seal
// alone cannot establish that an interrupted replacement is still intact.
export async function verifyRecoveredSource(db, expected) {
  checkDescriptor(expected);
  const row = await db.prepare("SELECT receipt FROM full_catalogue_stage_receipt WHERE stage=?", 4)
    .bind(expected.stage).first();
  assert.ok(row?.receipt, "Recovered source is not certified");
  assert.deepEqual(JSON.parse(row.receipt), expected, "Recovered source receipt changed");
  return readFullCatalogueStage(db, expected);
}

export async function certifyFullCatalogueStage(db, receipt, hold, clock = Date.now) {
  await readFullCatalogueStage(db, receipt);
  const { stage } = receipt;
  const select = () => db.prepare("SELECT receipt FROM full_catalogue_stage_receipt WHERE stage=?", 4).bind(stage).first();
  const prior = await select();
  if (prior) {
    assert.deepEqual(JSON.parse(prior.receipt), receipt, "Stored full catalogue receipt differs");
    return true;
  }
  const batchSha256 = migrationDigest({ stage, purpose: "certify-full-catalogue-stage" });
  const permit = await hold({ batchSha256, writes: writeWeight });
  if (permit?.batchSha256 !== batchSha256 || permit.rows !== writeWeight || clock() >= permit.deadline) return false;
  try {
    await db.prepare(`INSERT INTO full_catalogue_stage_receipt (stage,receipt) VALUES (?,?) ON CONFLICT DO NOTHING`)
      .bind(stage, JSON.stringify(receipt)).all();
  } catch (error) {
    if (!(await select())) throw error;
  }
  assert.deepEqual(JSON.parse((await select())?.receipt ?? "null"), receipt);
  return true;
}

export async function runFullCatalogueStaging({ db, plan, hold, limit = 12, clock = Date.now }) {
  const { receipt, batches } = plan;
  checkDescriptor(receipt);
  assert.ok(batches.length === receipt.batchesSha256.length && Number.isSafeInteger(limit) && limit > 0 && limit <= 24,
    "Invalid full catalogue staging run");
  const status = await db.prepare(`SELECT ordinal,digest FROM full_catalogue_stage_batch
    WHERE stage=? ORDER BY ordinal LIMIT ?`).bind(receipt.stage, batches.length + 1).all();
  const stored = new Set();
  for (const row of status.results) {
    assert.equal(row.digest, receipt.batchesSha256[row.ordinal], "Hosted full catalogue checkpoint differs");
    stored.add(row.ordinal);
  }
  const pending = batches.map((_, ordinal) => ordinal).filter(ordinal => !stored.has(ordinal));
  for (const ordinal of pending.slice(0, limit)) {
    const result = await stageFullCatalogueBatch(db, receipt, ordinal, batches[ordinal], hold, clock);
    if (result === "deferred") return { outcome: "quota-deferred", stage: receipt.stage, staged: stored.size, total: batches.length };
    stored.add(ordinal);
  }
  if (stored.size < batches.length) return { outcome: "checkpointed", stage: receipt.stage, staged: stored.size, total: batches.length };
  const certified = await certifyFullCatalogueStage(db, receipt, hold, clock);
  return { outcome: certified ? "verified-stage" : "receipt-quota-deferred", stage: receipt.stage,
    staged: stored.size, total: batches.length };
}

// This authorizes only an additive namespace in the full source archive.
// No serving table, queue, certificate or routing update is reachable here.
export function restrictedStageWindow(input, env, now = Date.now()) {
  const fields = ['chartDay','from','plan','restrictedSource','stage','until'];
  if (Object.hasOwn(input, 'resumeAt')) {
    assert.ok(Number.isSafeInteger(input.resumeAt) && input.resumeAt > 0 && input.resumeAt <= 512);
    fields.push('resumeAt');
  }
  assert.deepEqual(Object.keys(input).sort(), fields.sort());
  assert.ok(input.restrictedSource === true && env.CATALOGUE_SCOPED_PUBLICATION_HOLD === 'true' &&
    env.GITHUB_ACTOR_ID === '175027490' && env.GITHUB_EVENT_NAME === 'workflow_dispatch' &&
    env.CATALOGUE_PUBLISHER_MODE === 'stage-serving-catalogue' && !env.CATALOGUE_SERVING_STAGE_SLOT &&
    [input.stage, input.plan].every(value => sha.test(value)) &&
    Number.isSafeInteger(input.from) && Number.isSafeInteger(input.until) && input.from <= now &&
    input.until > now + 120_000 && input.until - input.from <= 60 * 60_000,
  'Restricted source requires a fresh owner window, publication hold and exact plan');
  return { stage: input.stage, plan: input.plan, chartDay: input.chartDay };
}

// An interrupted dispatcher may have retained a reservation for its first
// unwritten batch. Never consume or release that reservation. A reviewed
// resume requires the exact contiguous prefix and a separate group hold.
async function resumeRestrictedSource({ db, plan, approval, deadline, clock, remaining, hold }) {
  const { receipt, batches } = plan;
  checkDescriptor(receipt);
  const { stage, batchesSha256 } = receipt;
  assert.deepEqual(batches.map(migrationDigest), batchesSha256);
  const total = batches.length;
  let staged = approval.resumeAt;
  assert.ok(staged <= total);
  const prefix = await db.prepare(`SELECT ordinal,digest FROM full_catalogue_stage_batch
    WHERE stage=? ORDER BY ordinal LIMIT ?`, total + 4).bind(stage, total + 1).all();
  assert.deepEqual(prefix.results.map(row => [row.ordinal, row.digest]),
    batchesSha256.slice(0, staged).map((digest, i) => [i, digest]), 'Source checkpoint prefix changed');
  const first = batches.slice(0, staged).reduce((n, batch) => n + batch.length, 0);
  const inventory = await db.prepare(`SELECT count(*) AS n,max(ordinal) AS last FROM
    (SELECT ordinal FROM full_catalogue_stage_game WHERE stage=? ORDER BY ordinal LIMIT ?)`,
    2 * receipt.games + 8).bind(stage, receipt.games + 1).first();
  assert.ok(inventory.n === first && inventory.last === first - 1, 'Partial or unexpected source rows');
  const progress = outcome => ({ outcome, stage, staged, total });
  while (staged < total && clock() < deadline && remaining() >= 50_000) {
    const statements = [];
    let end = staged, size = 0, count = 0;
    while (end < total && end < staged + 4) {
      const batch = batches[end];
      const bytes = Buffer.byteLength(JSON.stringify(batch));
      if (end > staged && size + bytes > 384_000) break;
      assert.ok(batch.length > 0 && batch.length <= maxBatchRows &&
        batch.reduce((n, [, payload]) => n + Buffer.byteLength(payload), 0) <= maxBatchBytes);
      const values = batch.map(() => '(?,?,?)').join(',');
      statements.push(db.prepare('INSERT INTO full_catalogue_stage_game(stage,ordinal,payload) VALUES ' + values, 256)
        .bind(...batch.flatMap(([position, payload]) => [stage, position, payload])));
      statements.push(db.prepare('INSERT INTO full_catalogue_stage_batch(stage,ordinal,digest) VALUES (?,?,?)', 256)
        .bind(stage, end, batchesSha256[end]));
      size += bytes;
      count += batch.length + 1;
      end++;
    }
    const batchSha256 = migrationDigest({ purpose: 'restricted-source-resume-v1', stage, staged, end,
      hashes: batchesSha256.slice(staged, end) });
    const writes = count * writeWeight;
    const permit = await hold({ batchSha256, writes });
    if (permit?.batchSha256 !== batchSha256 || permit.rows !== writes || clock() >= permit.deadline)
      return progress('quota-deferred');
    const result = await db.batch(statements);
    assert.ok(result.length === statements.length && result.every(row => row.success &&
      Number.isSafeInteger(row.meta?.rows_written) && row.meta.rows_written >= 0) &&
      result.reduce((n, row) => n + row.meta.rows_written, 0) <= writes, 'Unverified grouped source write');
    const verified = await db.prepare(`SELECT ordinal,digest FROM full_catalogue_stage_batch
      WHERE stage=? AND ordinal>=? ORDER BY ordinal LIMIT ?`, 12).bind(stage, staged, end - staged + 1).all();
    assert.deepEqual(verified.results.map(row => [row.ordinal, row.digest]),
      batchesSha256.slice(staged, end).map((digest, i) => [staged + i, digest]), 'Group readback changed');
    staged = end;
  }
  // A final independent pass reads every source row. Reserve time to finish
  // that pass, or leave an exact checkpoint for a new authorized dispatch.
  if (staged < total || deadline - clock() < 100_000 || remaining() < 50_000) return progress('checkpointed');
  return progress(await certifyFullCatalogueStage(db, receipt, hold, clock) ? 'verified-stage' : 'receipt-quota-deferred');
}

export async function stageRestrictedSource({ db, plan, hold, approval, deadline, clock = Date.now, remaining }) {
  assert.equal(plan.receipt.stage, approval.stage);
  assert.ok(plan.receipt.games <= 10_000 && plan.batches.length <= 512 && deadline <= approval.until);
  const guarded = async request => {
    if (clock() >= deadline || remaining() < 25_000) return null;
    const permit = await hold(request);
    return permit ? { ...permit, deadline: Math.min(permit.deadline, deadline) } : null;
  };
  if (approval.resumeAt !== undefined) {
    assert.ok(Number.isSafeInteger(approval.resumeAt) && approval.resumeAt > 0);
    return resumeRestrictedSource({ db, plan, approval, deadline, clock, remaining, hold: guarded });
  }
  let result;
  for (let pass = 0; pass < 22 && clock() < deadline && remaining() >= 50_000; pass++) {
    result = await runFullCatalogueStaging({ db, plan, hold: guarded, clock, limit: 24 });
    if (result.outcome !== 'checkpointed') return result;
  }
  return result ?? { outcome: 'restricted-stage-deferred', stage: approval.stage };
}

export async function installFullCatalogueStage(db, hold, clock = Date.now) {
  const statements = fullCatalogueStageSchema.map(statement => statement.replace(" IF NOT EXISTS", ""));
  const names = ["full_catalogue_stage_batch", "full_catalogue_stage_game", "full_catalogue_stage_receipt"];
  const readback = () => db.prepare("SELECT name,sql FROM sqlite_schema WHERE type='table' AND name IN (?,?,?) ORDER BY name")
    .bind(...names).all();
  const verify = ({ results }) => assert.deepEqual(results.map(row => row.sql).sort(), statements.sort(),
    "Full catalogue staging schema differs from the reviewed definition");
  const existing = await readback();
  if (existing.results.length) {
    verify(existing);
    return { outcome: "stage-schema-already-installed" };
  }
  const batchSha256 = migrationDigest({ purpose: "install-full-catalogue-stage", schema: fullCatalogueStageSchema });
  const permit = await hold({ batchSha256, writes: 12 });
  assert.ok(permit?.batchSha256 === batchSha256 && permit.rows === 12 && clock() < permit.deadline,
    "No metered allowance for the reviewed additive staging schema");
  const result = await db.batch(fullCatalogueStageSchema.map(statement => db.prepare(statement).bind()));
  assert.ok(result.every(row => row.success), "Full catalogue schema installation failed");
  verify(await readback());
  return { outcome: "stage-schema-installed" };
}

async function runProtectedCommand(mode, plan, env, limit = "12") {
  const config = JSON.parse(env.CATALOGUE_PUBLISHER_CONFIG ?? "null");
  assert.ok(config?.sourceProjectRef === "vjzsvnaswronkctazarn" &&
    config.workerName === "verdictgames-offline-scoped-preview" &&
    config.catalogueDatabaseId === "1426deb1-88c9-49b3-9aa4-90e59df13f3e",
  "Full catalogue staging only targets the reviewed production binding");
  assert.equal(env.CATALOGUE_FULL_STAGE_APPROVAL, plan.receipt.stage, "The exact full-stage plan has not been approved");
  const readToken = env.CATALOGUE_PUBLISHER_CF_READ_TOKEN;
  const writeToken = env.CATALOGUE_PUBLISHER_D1_WRITE_TOKEN;
  const options = { accountId: config.accountId, readToken, writeToken };
  const accounting = createPublicationD1({ ...options, databaseId: config.visibilityDatabaseId });
  const quota = () => readPublicationQuota({ ...config, billingToken: readToken, analyticsToken: readToken });
  const readBudget = await openAdministrativeReadBudget({ control: accounting, readUsage: quota, limit: 150_000 });
  try {
    const db = createPublicationD1({ ...options, databaseId: config.catalogueDatabaseId, readBudget });
    const control = createPublicationD1({ ...options, databaseId: config.visibilityDatabaseId, readBudget, defaultReadRows: 4_096 });
    const hold = createPublicationWriteBudget(control, quota, { protectedWrites: 5_000 });
    if (mode === "install") return await installFullCatalogueStage(db, hold);
    return await runFullCatalogueStaging({ db, plan, hold, limit: Number(limit) });
  } finally {
    await readBudget.close();
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [input, output] = process.argv.slice(2);
  assert.ok(input && output, "Supply sealed render evidence and a new private plan path");
  if (input === "stage" || input === "install") {
    const plan = JSON.parse(readFileSync(output, "utf8"));
    console.log(JSON.stringify(await runProtectedCommand(input, plan, process.env, process.argv[4])));
  } else {
    const plan = planFullCatalogueStage(JSON.parse(readFileSync(input, "utf8")));
    writeFileSync(output, JSON.stringify(plan), { flag: "wx", mode: 0o600 });
    console.log(JSON.stringify({ stage: plan.receipt.stage, games: plan.receipt.games, batches: plan.batches.length,
      conservativeWrites: (plan.receipt.games + plan.batches.length + 1) * writeWeight }));
  }
}
