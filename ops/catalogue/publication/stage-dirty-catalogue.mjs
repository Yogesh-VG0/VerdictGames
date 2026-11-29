import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { migrationDigest } from "./reconcile-current-data.mjs";

/** Reconstruct the existing D1 importer input from a certified prior projection.
 * These bytes are staging inputs, not a publication or acknowledgement.
 */
export function stageDirtyCatalogue(prior, delta, expectedPriorDigest, maxKeys = 100) {
  assert.equal(prior.schemaVersion, 1);
  assert.equal(migrationDigest(prior), expectedPriorDigest, "Prior projection does not match its certified digest");
  assert.equal(prior.before, delta.start, "Dirty projection does not resume its certified checkpoint");
  assert.ok(BigInt(delta.before) > BigInt(delta.start), "Source cursor did not advance");
  const touched = new Set(delta.ids);
  assert.ok(Number.isInteger(maxKeys) && maxKeys >= 1 && maxKeys <= 800 &&
    touched.size === delta.ids.length && touched.size <= maxKeys, "Invalid dirty key batch");
  const replacements = new Set(delta.games.map(game => game.id));
  assert.ok(replacements.size === delta.games.length && [...replacements].every(id => touched.has(id)),
    "Projected games do not match the dirty keys");
  assert.ok([...delta.players, ...delta.mobile].every(row => replacements.has(row.game_id)),
    "Dependent projection references a hidden or untouched game");
  const games = [...prior.games.filter(row => !touched.has(row.id)), ...delta.games]
    .sort((left, right) => left.id.localeCompare(right.id));
  assert.equal(new Set(games.map(row => row.slug)).size, games.length, "Conflicting canonical slug");
  const players = [...prior.players.filter(row => !touched.has(row.game_id)), ...delta.players]
    .sort((a, b) => a.game_id.localeCompare(b.game_id) || a.recorded_at.localeCompare(b.recorded_at) || a.player_count - b.player_count);
  const mobile = [...prior.mobile.filter(row => !touched.has(row.game_id)), ...delta.mobile]
    .sort((a, b) => a.game_id.localeCompare(b.game_id) || a.store.localeCompare(b.store));
  const projection = { schemaVersion: 1, before: delta.before, games, players, mobile };
  return { start: delta.start, projection, projectionDigest: migrationDigest(projection) };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [baselineFile, deltaFile, expectedPriorDigest, output] = process.argv.slice(2);
  const { projection, projectionDigest } = stageDirtyCatalogue(JSON.parse(readFileSync(baselineFile, "utf8")),
    JSON.parse(readFileSync(deltaFile, "utf8")), expectedPriorDigest);
  writeFileSync(output, JSON.stringify(projection), { flag: "wx" });
  console.log(JSON.stringify({ projectionDigest, games: projection.games.length, before: projection.before }));
}
