import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { hostedPlayerObservationSchema, runHostedPlayerObservations } from "./hosted-player-observations.mjs";
import { stagedPlayerObservationSchema } from "./stage-player-observations.mjs";

const gameId = "10000000-0000-4000-8000-000000000000";
const observation = { id: "20000000-0000-8000-a000-000000000000", game_id: gameId,
  recorded_at: "2026-12-03T09:13:30.000Z", player_count: 0 };
const clock = () => Date.parse("2026-12-03T09:14:00.000Z");
const cutoff = Date.parse("2026-12-03T08:59:58.000Z");
const fence = { cutoff, expiresAt: cutoff + 45 * 60_000, sha256: "a".repeat(64) };

function fixture(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec("CREATE TABLE game (id TEXT PRIMARY KEY, slug TEXT NOT NULL, rank INTEGER NOT NULL, detail TEXT NOT NULL)");
  db.prepare("INSERT INTO game VALUES (?,?,?,?)").run(gameId, "demo", 1, JSON.stringify({ steam_app_id: 21 }));
  for (const sql of [stagedPlayerObservationSchema, ...hostedPlayerObservationSchema]) db.exec(sql);
  db.prepare("INSERT INTO player_observation VALUES (?,?,?,?)").run("30000000-0000-4000-8000-000000000000",
    gameId, "2026-11-17 08:24:39.576795+00", 17);
  let calls = 0;
  let lost = false;
  const catalogue = {
    prepare: sql => ({ bind: (...params) => ({ sql, params, first: async () => db.prepare(sql).get(...params) ?? null }) }),
    async batch(rows) {
      db.exec("BEGIN");
      let values;
      try {
        values = rows.map(({ sql, params }) => {
          if (/^SELECT/i.test(sql)) return { results: db.prepare(sql).all(...params) };
          return { meta: { rows_written: db.prepare(sql).run(...params).changes } };
        });
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
      if (lost && values.some(x => x.meta)) throw new Error("Test transport lost the acknowledgement");
      return values;
    },
  };
  const args = { slot: "2026-12-03T09:13:00.000Z", expectedFence: fence, readFence: async () => fence,
    readVisibility: async () => ({ generation: "b".repeat(64), epoch: 0, pending: 0, denied: [] }), catalogue, clock,
    hold: async ({ batchSha256, writes }) => ({ batchSha256, rows: writes, deadline: clock() + 60_000 }),
    collect: async cohort => {
      calls++;
      assert.deepEqual(cohort.map(row => [row.id, row.steam_app_id]), [[gameId, 21]]);
      return { observations: [observation], successfulApps: 1, throttled: false };
    } };
  return { db, args, calls: () => calls, loseResponse: () => { lost = true; } };
}

test("commits a measured zero after the cutoff, preserves history and earns one durable slot", async t => {
  const { db, args, calls } = fixture(t);
  assert.deepEqual(await runHostedPlayerObservations(args), { outcome: "player-slot-persisted", observations: 1, rowsWritten: 3 });
  assert.equal(db.prepare("SELECT COUNT(*) n FROM player_observation").get().n, 2);
  assert.equal(db.prepare("SELECT player_count FROM hosted_player_latest WHERE game_id=?").get(gameId).player_count, 0);
  assert.equal((await runHostedPlayerObservations(args)).outcome, "player-slot-already-persisted");
  assert.equal(calls(), 1);
});

test("reconciles a lost acknowledgement without duplicating the observation", async t => {
  const { db, args, loseResponse } = fixture(t);
  loseResponse();
  assert.deepEqual(await runHostedPlayerObservations(args), { outcome: "player-slot-persisted", observations: 1, rowsWritten: null });
  assert.equal(db.prepare("SELECT COUNT(*) n FROM hosted_player_slot").get().n, 1);
});

test("blocks early and drifted ownership and rolls back a conflicting authoritative UUID", async t => {
  const { db, args, calls } = fixture(t);
  await assert.rejects(runHostedPlayerObservations({ ...args, expectedFence: { ...fence, cutoff: clock() } }), /post-cutoff/);
  await assert.rejects(runHostedPlayerObservations({ ...args, expectedFence: { ...fence, expiresAt: clock() } }), /post-cutoff/);
  await assert.rejects(runHostedPlayerObservations({ ...args, readFence: async () => ({ ...fence, cutoff: cutoff + 1 }) }), /fence changed/);
  assert.equal(calls(), 0);
  db.prepare("INSERT INTO player_observation VALUES (?,?,?,?)").run(observation.id, gameId, observation.recorded_at, 99);
  await assert.rejects(runHostedPlayerObservations(args), /exact player slot did not persist/);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM hosted_player_latest").get().n, 0);
  assert.equal(db.prepare("SELECT player_count FROM player_observation WHERE id=?").get(observation.id).player_count, 99);
});
