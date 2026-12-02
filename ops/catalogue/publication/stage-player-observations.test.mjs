import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { stagedPlayerObservationSchema, stagePlayerObservations } from "./stage-player-observations.mjs";

const games = ["10000000-0000-4000-8000-000000000001", "10000000-0000-4000-8000-000000000002"];
const observation = index => ({ id: `20000000-0000-4000-8000-${String(index).padStart(12,"0")}`,
  game_id: games[0], recorded_at: "2026-12-01 23:58:59.991023+00", player_count: index - 1 });

function database() {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE game(id TEXT PRIMARY KEY)");
  db.prepare("INSERT INTO game VALUES (?)").run(games[0]);
  db.exec(stagedPlayerObservationSchema);
  return db;
}

function run(db, rows) {
  const [insert, check] = stagePlayerObservations(rows);
  const { changes } = db.prepare(insert.sql).run(...insert.params);
  return [changes, { ...db.prepare(check.sql).get(...check.params) }];
}

test("staging preserves UUIDs, precision and measured zero counts across retries", () => {
  const db = database();
  const rows = [observation(1), observation(2)];
  const receipt = { expected: 2, matched: 2, missing_games: 0 };
  assert.deepEqual(run(db, rows), [2, receipt]);
  assert.deepEqual(run(db, rows), [0, receipt]);
  assert.deepEqual({ ...db.prepare("SELECT * FROM player_observation WHERE id=?").get(rows[0].id) }, rows[0]);
  db.prepare("DELETE FROM game WHERE id=?").run(games[0]);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM player_observation").get().n, 2);
  db.close();
});

test("a conflicting identity or missing game leaves the whole incoming batch unwritten", () => {
  const db = database();
  run(db, [observation(1)]);
  assert.deepEqual(run(db, [{ ...observation(1), player_count: 51 }, observation(2)]),
    [0, { expected: 2, matched: 0, missing_games: 0 }]);
  assert.deepEqual(run(db, [{ ...observation(3), game_id: games[1] }, observation(4)]),
    [0, { expected: 2, matched: 0, missing_games: 1 }]);
  assert.throws(() => stagePlayerObservations([observation(1), observation(1)]), /duplicate/);
  db.close();
});
