import assert from "node:assert/strict";
import { closeSync, openSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { catalogueRows, schema, insertRankIndex, statements, placeholders } from "../database/catalogue-d1.mjs";
import { createSearchSource, searchSourceInsert, searchSourceSchema } from "../database/search-source-index.mjs";
import { projectCurrentPublicGame } from "../database/public-catalogue-projection.mjs";
import { migrationDigest } from "./reconcile-current-data.mjs";

/** Materialize the serving schema in a new, isolated local database. */
export function materializeD1Catalogue(db, { games, players, mobile }, recordReceipt = () => {}) {
  assert.ok(games.length > 0, "Empty source catalogue");
  for (const game of games) {
    const allowed = projectCurrentPublicGame(game);
    assert.ok(allowed && migrationDigest(allowed) === migrationDigest(game), "Unsupported or nonpublic game projection");
  }
  const history = new Map(games.map(game => [game.id, []]));
  for (const row of players) {
    assert.deepEqual(Object.keys(row).sort(), ["game_id", "player_count", "recorded_at"], "Unsupported observation fields");
    assert.ok(history.has(row.game_id), "Unknown observation game");
    history.get(row.game_id).push([row.recorded_at, row.player_count]);
  }
  for (const row of mobile) {
    assert.deepEqual(Object.keys(row).sort(), ["game_id", "is_verified", "store"], "Unsupported mobile listing fields");
  }
  const visibleIdentitySha256 = migrationDigest(games.map(row => [row.id, row.slug]).sort());
  db.exec("PRAGMA foreign_keys=ON");
  db.exec("BEGIN");
  try {
    for (const statement of [...schema, insertRankIndex, ...searchSourceSchema]) db.exec(statement);
    const writes = Object.fromEntries(Object.entries(statements).map(([key, statement]) => {
      const size = { game: 10, search: 4, facets: 4 }[key];
      return [key, db.prepare(statement + " " + placeholders(new Array(size).fill(null)))];
    }));
    for (const row of catalogueRows(games.map(game => ({ ...game, player_history: history.get(game.id) })))) {
      writes.game.run(...row.game);
      writes.search.run(...row.search);
      for (const facet of row.facets) writes.facets.run(...facet);
    }
    const search = createSearchSource(games, mobile);
    for (const [table, rows] of Object.entries(search)) {
      const write = db.prepare(searchSourceInsert[table]);
      for (const row of rows) write.run(...row);
    }
    assert.equal(migrationDigest(db.prepare("SELECT id,slug FROM game ORDER BY id").all().map(row => [row.id, row.slug])),
      visibleIdentitySha256, "Materialized catalogue identity differs");
    assert.equal(db.prepare("SELECT count(*) AS count FROM search_source").get().count, games.length);
    assert.equal(db.prepare("PRAGMA quick_check").get().quick_check, "ok");
    const receipt = recordReceipt(visibleIdentitySha256);
    db.exec("COMMIT");
    return receipt ?? { visibleIdentitySha256 };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

/** Build the existing dirty-publication artifact with its source-bound receipt. */
export function buildDirtyD1Artifact(db, projection, expectedDigest) {
  assert.equal(migrationDigest(projection), expectedDigest, "Projection digest mismatch");
  return materializeD1Catalogue(db, projection, visibleIdentitySha256 => {
    const receipt = { before: projection.before, projectionDigest: expectedDigest, visibleIdentitySha256 };
    db.exec("CREATE TABLE dirty_publication_receipt (slot INTEGER PRIMARY KEY CHECK(slot=1), receipt TEXT NOT NULL)");
    db.prepare("INSERT INTO dirty_publication_receipt VALUES (1, ?)").run(JSON.stringify(receipt));
    return receipt;
  });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [source, digest, output] = process.argv.slice(2);
  const projection = JSON.parse(readFileSync(source, "utf8"));
  closeSync(openSync(output, "wx"));
  const db = new DatabaseSync(output);
  try {
    console.log(JSON.stringify(buildDirtyD1Artifact(db, projection, digest)));
  } finally {
    db.close();
  }
}
