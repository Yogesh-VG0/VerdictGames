import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { migrationDigest } from "./reconcile-current-data.mjs";
import { stageDirtyCatalogue } from "./stage-dirty-catalogue.mjs";

const volatileFields = new Set(["current_players", "peak_players_24h", "players_updated_at", "momentum", "trending", "updated_at"]);
const batchSize = 20;

function group(rows, key) {
  const result = new Map();
  for (const row of rows) {
    const id = row[key];
    if (!result.has(id)) result.set(id, []);
    result.get(id).push(row);
  }
  return result;
}

function projectedRows(projection) {
  const observations = group(projection.players, "game_id");
  const stores = group(projection.mobile, "game_id");
  return new Map(projection.games.map(game => {
    const fields = Object.entries(game);
    return [game.id, {
      game: { fields: Object.fromEntries(fields.filter(([key]) => !volatileFields.has(key))), stores: stores.get(game.id) ?? [] },
      activity: { fields: Object.fromEntries(fields.filter(([key]) => volatileFields.has(key))), players: observations.get(game.id) ?? [] },
    }];
  }));
}

/** Compute deterministic upserts and removals. Impact flags still require
 * surface dependency checks before serving or reusing static assets.
 */
export function planDirtyDistribution(prior, staged) {
  assert.equal(prior.before, staged.start, "Distribution does not start at the certified projection");
  assert.equal(migrationDigest(staged.projection), staged.projectionDigest, "Distribution has altered source bytes");
  const old = projectedRows(prior);
  const next = projectedRows(staged.projection);
  const ids = [...new Set([...old.keys(), ...next.keys()])].sort();
  const changes = [];
  for (const id of ids) {
    for (const kind of ["game", "activity"]) {
      const before = old.get(id)?.[kind] ?? null;
      const after = next.get(id)?.[kind] ?? null;
      if (migrationDigest(before) !== migrationDigest(after)) changes.push({ id, kind, value: after });
    }
  }
  assert.ok(changes.length <= 1600, "Distribution exceeds the staged source window");
  const header = { priorDigest: migrationDigest(prior), projectionDigest: staged.projectionDigest,
    start: prior.before, before: staged.projection.before, batches: Math.ceil(changes.length / batchSize) };
  return { ...header, distribution: migrationDigest({ header, changes }), changes };
}

export const dirtyDistributionSchema = [
  `CREATE TABLE IF NOT EXISTS dirty_delta_v1 (distribution TEXT NOT NULL, game_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('game','activity')), payload TEXT NOT NULL,
    PRIMARY KEY(distribution,game_id,kind)) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS dirty_delta_batch_v1 (distribution TEXT NOT NULL, ordinal INTEGER NOT NULL, digest TEXT NOT NULL,
    PRIMARY KEY(distribution,ordinal)) WITHOUT ROWID`,
];

/** Execute one atomic batch using the existing trusted D1 binding or REST batch.
 * A hosted caller must reserve quota for this exact isolated target and write count.
 */
export async function distributeDirtyBatch(db, plan, ordinal, reserveWrites) {
  const { distribution, changes, ...header } = plan;
  assert.equal(migrationDigest({ header, changes }), distribution, "Distribution was altered");
  assert.ok(Number.isInteger(ordinal) && ordinal >= 0 && ordinal < header.batches, "Invalid distribution batch");
  const rows = changes.slice(ordinal * batchSize, (ordinal + 1) * batchSize);
  const digest = migrationDigest(rows);
  const find = db.prepare("SELECT digest FROM dirty_delta_batch_v1 WHERE distribution=? AND ordinal=?").bind(distribution, ordinal);
  const existing = await find.first();
  if (existing) {
    assert.equal(existing.digest, digest, "Conflicting D1 batch receipt");
    return { outcome: "already-staged", writes: 0 };
  }
  const values = rows.map(({ id, kind, value }) => {
    const payload = JSON.stringify(value);
    assert.ok(new TextEncoder().encode(payload).byteLength <= 256_000, "Delta row exceeds transport budget");
    return db.prepare("INSERT INTO dirty_delta_v1 VALUES (?,?,?,?) ON CONFLICT DO NOTHING")
      .bind(distribution, id, kind, payload);
  });
  const writes = values.length + 1;
  assert.equal(await reserveWrites({ distribution, ordinal, writes }), true, "Delta write reservation unavailable");
  const result = await db.batch([...values, db.prepare("INSERT INTO dirty_delta_batch_v1 VALUES (?,?,?) ON CONFLICT DO NOTHING")
    .bind(distribution, ordinal, digest)]);
  assert.ok(result.length === writes && result.every(row => row.success), "D1 batch did not complete");
  assert.equal((await find.first())?.digest, digest, "D1 did not retain exact batch receipt");
  return { outcome: "staged", writes };
}

export async function verifyDirtyDistribution(db, plan) {
  const { distribution, changes, ...header } = plan;
  assert.equal(migrationDigest({ header, changes }), distribution, "Distribution was altered");
  const receipts = await db.prepare("SELECT ordinal,digest FROM dirty_delta_batch_v1 WHERE distribution=? ORDER BY ordinal LIMIT 81")
    .bind(distribution).all();
  assert.equal(receipts.results.length, header.batches, "Incomplete D1 distribution");
  for (const [index, { ordinal, digest }] of receipts.results.entries()) {
    assert.equal(ordinal, index, "Missing D1 distribution ordinal");
    assert.equal(digest, migrationDigest(changes.slice(ordinal * batchSize, (ordinal + 1) * batchSize)),
      "D1 distribution digest differs");
  }
  return { distribution, projectionDigest: header.projectionDigest, before: header.before, batches: header.batches,
    receiptDigest: migrationDigest(receipts.results.map(({ ordinal, digest }) => [ordinal, digest])) };
}

/** Build from the hosted payload bytes after independently checking the plan and receipts. */
export async function replayDirtyDistribution(db, plan, prior) {
  const receipt = await verifyDirtyDistribution(db, plan);
  assert.equal(migrationDigest(prior), plan.priorDigest, "Prior distribution checkpoint changed");
  assert.equal(prior.before, plan.start, "Prior distribution watermark changed");
  const { results } = await db.prepare(`SELECT game_id, kind, payload FROM dirty_delta_v1
    WHERE distribution=? ORDER BY game_id, kind LIMIT ?`).bind(plan.distribution, plan.changes.length + 1).all();
  assert.equal(results.length, plan.changes.length, "Hosted distribution payload count changed");
  const updated = projectedRows(prior);
  const ids = new Set();
  const expected = new Map(plan.changes.map(change => [change.id + ":" + change.kind, change.value]));
  for (const { game_id: id, kind, payload } of results) {
    assert.ok(["game", "activity"].includes(kind) && typeof payload === "string", "Invalid hosted payload");
    const key = id + ":" + kind;
    const value = JSON.parse(payload);
    assert.ok(expected.has(key) && migrationDigest(value) === migrationDigest(expected.get(key)),
      "Hosted D1 payload differs from its certified delta");
    expected.delete(key);
    if (!updated.has(id)) updated.set(id, {});
    updated.get(id)[kind] = value;
    ids.add(id);
  }
  assert.equal(expected.size, 0, "Missing hosted delta");

  const delta = { start: plan.start, before: plan.before, ids: [...ids], games: [], players: [], mobile: [] };
  for (const id of ids) {
    const { game, activity } = updated.get(id);
    if (game === null && activity === null) continue;
    assert.ok(game?.fields?.id === id && activity?.fields, "Missing hosted game or activity");
    delta.games.push({ ...game.fields, ...activity.fields });
    delta.players.push(...activity.players);
    delta.mobile.push(...game.stores);
  }
  const staged = stageDirtyCatalogue(prior, delta, plan.priorDigest, 800);
  assert.equal(staged.projectionDigest, plan.projectionDigest, "Hosted delta replay did not reconstruct the exact staged projection");
  return { ...staged, receipt };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [priorFile, stagedFile, output] = process.argv.slice(2);
  assert.ok(priorFile && stagedFile && output, "Supply prior projection, staged result and a new private plan path");
  const plan = planDirtyDistribution(JSON.parse(readFileSync(priorFile, "utf8")),
    JSON.parse(readFileSync(stagedFile, "utf8")));
  writeFileSync(output, JSON.stringify(plan), { flag: "wx", mode: 0o600 });
  console.log(JSON.stringify({ distribution: plan.distribution, batches: plan.batches, changedRows: plan.changes.length }));
}
