import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { collectSteamActivity, readSteamActivityCohort } from "./regenerate-steam-activity.mjs";

const day = Date.parse("2026-12-03T07:30:00.000Z");
const gameId = n => n.toString(16).padStart(8, "0") + "-0000-4000-8000-000000000000";
const game = n => ({ id: gameId(n), steam_app_id: n });
const payload = (player_count, result = 1) => Response.json({ response: { result, player_count } });

test("selects a bounded indexed cohort and excludes withdrawals before provider requests", async t => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec("CREATE TABLE game(id TEXT PRIMARY KEY, slug TEXT, rank INTEGER, detail TEXT); CREATE INDEX rank ON game(rank)");
  const insert = db.prepare("INSERT INTO game VALUES (?,?,?,?)");
  for (let n = 1; n <= 500; n++) insert.run(gameId(n), `game-${n}`, n, JSON.stringify(game(n)));
  insert.run(gameId(501), "lunistice", 0, JSON.stringify({ steam_app_id: 1327120 }));
  insert.run(gameId(502), "counter-strike-global-offensive", 0, JSON.stringify({ steam_app_id: 730 }));
  insert.run(gameId(503), "marble-madness", 0, JSON.stringify({ steam_app_id: 2963370 }));
  insert.run(gameId(504), "ninja", 0, JSON.stringify({ steam_app_id: 2488180 }));
  const binding = {
    prepare: sql => ({ bind: (...params) => () => ({ results: db.prepare(sql).all(...params) }) }),
    batch: statements => statements.map(query => query()),
  };
  const denied = [gameId(1), gameId(2), gameId(20)];
  const cohort = await readSteamActivityCohort(binding, denied, day);
  assert.equal(cohort.length, 24);
  assert.equal(cohort[0].id, gameId(3));
  assert.ok(cohort.every(row => !denied.includes(row.id)));
  const legacy = new Set([501, 502, 503, 504].map(gameId));
  assert.ok(cohort.every(row => !legacy.has(row.id)));
});

test("groups exact Steam mappings, preserves confirmed zeros and skips missing evidence", async () => {
  const options = { clock: () => day, send: async url => new URL(url).searchParams.get("appid") === "1" ? payload(0) : payload(0, 2) };
  const cohort = [game(1), game(2), { ...game(3), steam_app_id: 1 }];
  const result = await collectSteamActivity(cohort, options);
  assert.equal(result.requests, 2);
  assert.equal(result.successfulApps, 1);
  assert.deepEqual(result.observations.map(row => [row.game_id, row.player_count]), [[gameId(1), 0], [gameId(3), 0]]);
  assert.deepEqual(await collectSteamActivity(cohort, options), result);
  assert.notEqual(result.observations[0].id, result.observations[1].id);
});

test("stops after a throttled batch and never follows redirects", async () => {
  let calls = 0;
  const result = await collectSteamActivity(Array.from({ length: 12 }, (_, n) => game(n + 1)), {
    clock: () => day,
    send: async (_, options) => {
      assert.equal(options.redirect, "manual");
      return new Response(null, { status: ++calls === 1 ? 429 : 302 });
    },
  });
  assert.equal(result.requests, 4);
  assert.equal(result.throttled, true);
  assert.deepEqual(result.observations, []);
});
