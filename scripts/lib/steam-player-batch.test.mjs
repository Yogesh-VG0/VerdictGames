import assert from "node:assert/strict";
import { test } from "node:test";
import { steamSnapshotMode, applySteamObservations, isSteamObservationDue, legacySteamRotationLimit, readLegacySteamPlayerBatch, readSteamPlayerBatch, selectSteamPriority, withSteamObservationWriter } from "./steam-player-batch.mjs";

test("sets the mirror marker inside the same transaction as the observation write", async () => {
  const events = [];
  const tx = async parts => events.push(parts[0]);
  const sql = { begin: async operation => {
    events.push("begin");
    const value = await operation(tx);
    events.push("commit");
    return value;
  } };
  assert.equal(await withSteamObservationWriter(sql, false, writer => writer), sql);
  assert.deepEqual(events, []);
  assert.equal(await withSteamObservationWriter(sql, true, writer => {
    assert.equal(writer, tx);
    events.push("observation");
    return 36;
  }), 36);
  assert.deepEqual(events, ["begin", "SELECT set_config('application_name', 'verdict-steam-observation-writer', true)", "observation", "commit"]);
});

test("persists a Steam observation only while the sampled AppID still belongs to the game", async () => {
  const timestamp = "2026-12-07T04:00:00Z";
  const updates = [{ id: "a", appId: 1701800, players: 0 }, { id: "b", appId: 730, players: 10 }];
  const sql = (parts) => {
    if (!parts.raw) {
      assert.deepEqual(parts, [["a", 1701800, 0], ["b", 730, 10]]);
      return "values";
    }
    const statement = parts.join("?");
    if (statement.startsWith("concat(")) {
      assert.match(statement, /rival.steam_app_id = g.steam_app_id AND rival.id <> g.id/);
      assert.match(statement, /claim.game_id IS DISTINCT FROM g.id/);
      return "unique";
    }
    if (statement.includes("pg_catalog.pg_attribute")) return [{mode:"identity"}];
    assert.match(statement, /g\.id = incoming\.id AND g\.steam_app_id = incoming\.app_id/);
    assert.match(statement, /g\.players_updated_at IS NULL OR g\.players_updated_at </);
    assert.match(statement, /snap\.steam_app_id = incoming\.app_id/);
    assert.match(statement, /INSERT INTO public\.player_snapshots\(game_id, steam_app_id, player_count, recorded_at\)/);
    assert.match(statement, /interval '27 hours'/);
    assert.match(statement, /interval '21 hours'/);
    assert.match(statement, /ORDER BY abs.*interval '24 hours'/);
    return [{ id: "a", current_players: 0 }];
  };
  assert.deepEqual(await applySteamObservations(sql, updates, timestamp), [{ id: "a", current_players: 0 }]);
  await assert.rejects(applySteamObservations(sql, [{ id: "a", players: 0 }], timestamp), /Invalid Steam observation/);
});

test("a short recovery window reduces only the native hourly rotation and preserves its cursor", async () => {
  const active = { playersOnly: true, eventName: "schedule", now: Date.parse("2026-11-29T13:30:00Z"),
    recoveryWindow: "2026-11-29T13:13:00.000Z/2026-11-29T14:13:00.000Z", recoverySlot: "2026-11-29T13:13:00.000Z" };
  assert.equal(legacySteamRotationLimit(active), 12);
  for (const change of [{ playersOnly: false }, { eventName: "workflow_dispatch" },
    { now: Date.parse("2026-11-29T14:00:00Z") }, { recoveryWindow: "2026-11-29T12:00:00Z/2026-11-30T14:00:00Z" }]) {
    assert.equal(legacySteamRotationLimit({ ...active, ...change }), 24);
  }
  const priority = Array.from({ length: 12 }, (_, index) => ({ id: index + 1 }));
  const rotation = Array.from({ length: 12 }, (_, index) => ({ id: index + 13 }));
  const reads = [priority, [], rotation];
  const calls = [];
  const batch = await readLegacySteamPlayerBatch(async (parts, ...values) => {
    if (parts[0].startsWith("concat(")) return "unique";
    calls.push(values);
    return reads.shift();
  }, active);
  assert.equal(calls[0].at(-1), 12);
  assert.equal(calls[2].at(-1), 12);
  assert.deepEqual(batch.rows, [...priority, ...rotation]);
  assert.equal(batch.cursor, 24);
});

test("keeps six high engagement anchors and rotates stale contenders within the existing quota", () => {
  const now = Date.parse("2026-11-27T07:00:00Z");
  const list = Array.from({ length: 36 }, (_, index) => ({ id: index + 1, steam_app_id: index + 1,
    players_updated_at: "2026-11-27T06:00:00Z" }));
  for (const row of list.slice(20, 26)) row.players_updated_at = "2026-11-26T21:00:00Z";
  list[10].steam_app_id = 1;
  const selected = selectSteamPriority(list, now);
  assert.deepEqual(selected.map(row => row.id), [1, 2, 3, 4, 5, 6, 21, 22, 23, 24, 25, 26]);
  assert.equal(new Set(selected.map(row => row.steam_app_id)).size, 12);
  for (const row of selected) row.players_updated_at = new Date(now).toISOString();
  assert.deepEqual(selectSteamPriority(list, now).map(row => row.id), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 13]);
});

test("hourly Steam refresh reuses recent observations and reserves slots for stale contenders", async () => {
  const now = Date.parse("2026-12-06T15:00:00Z");
  const priority = Array.from({ length: 72 }, (_, index) => ({
    id: index + 1,
    steam_app_id: index + 1,
    players_updated_at: index >= 54 ? "2026-12-05T15:00:00Z" : "2026-12-06T14:00:00Z",
  }));
  const rotation = Array.from({ length: 48 }, (_, index) => ({ id: index + 73, steam_app_id: index + 73 }));
  rotation[0].steam_app_id = 55;
  rotation[1].players_updated_at = "2026-12-06T14:55:00Z";
  const reads = [priority, [{ cursor: "example-cursor" }], rotation];
  const calls = [];
  const batch = await readLegacySteamPlayerBatch(async (parts, ...values) => {
    if (parts[0].startsWith("concat(")) return "unique";
    calls.push(values);
    return reads.shift();
  }, { playersOnly: true, eventName: "workflow_dispatch", now });
  assert.equal(calls[0].at(-1), 72);
  assert.deepEqual(calls[2].slice(1), ["example-cursor", [55, 56, 57, 58, 59, 60, 61, 62, 63, 64, 65, 66], 48]);
  assert.equal(batch.rows.length, 36);
  assert.equal(new Set(batch.rows.map(row => row.steam_app_id)).size, 36);
  assert.equal(batch.deferred, 2);
  assert.equal(batch.cursor, 98);
  assert.ok(!batch.rows.some(row => row.id > batch.cursor));
});

test("hourly refresh skips only sufficiently recent observations and advances the scanned cursor", async () => {
  const now = Date.parse("2026-11-28T10:00:00Z");
  const row = (id, players, age) => ({ id, steam_app_id: id, current_players: players,
    players_updated_at: new Date(now - age * 60_000).toISOString() });
  const priority = Array.from({ length: 36 }, (_, i) => row(i + 1, 1000, i < 6 ? 60 : 90));
  const rotation = Array.from({ length: 24 }, (_, i) => row(i + 37, 100, i < 8 ? 180 : 240));
  const run = playersOnly => {
    const reads = [priority, [], rotation];
    return readSteamPlayerBatch(async parts => parts[0].startsWith("concat(") ? "unique" : reads.shift(), { playersOnly, now });
  };
  const full = await run(false);
  const hourly = await run(true);
  assert.equal(full.rows.length, 36);
  assert.equal(hourly.rows.length, 22);
  assert.equal(hourly.deferred, 14);
  assert.equal(hourly.cursor, full.cursor);
  assert.equal(Math.max(...[...full.rows].filter(item => !hourly.rows.includes(item) && item.current_players >= 1000)
    .map(item => (now - Date.parse(item.players_updated_at)) / 60_000)), 60);
  assert.equal(isSteamObservationDue(row(1, 100, -1), now), true);
  assert.equal(isSteamObservationDue({ ...row(1, 1500, 60), players_updated_at: null }, now), true);
  assert.equal(isSteamObservationDue(row(1, 1500, 90), now), true);
});

test('pre-migration observations check ownership and never attribute legacy history', async () => {
  const seen = [];
  const sql = parts => {
    if (!parts.raw) return 'values';
    const text = parts.join('?');
    if (text.includes('pg_catalog.pg_attribute')) return [{mode:'current-only'}];
    seen.push(text);
    return [];
  };
  await applySteamObservations(sql, [{id:'a',appId:1234,players:9}], '2026-12-17T02:00:00Z');
  assert.equal(seen.length,2);
  assert.match(seen[0], /claim.game_id IS DISTINCT FROM g.id/);
  assert.match(seen[1], /momentum = 0/);
  assert.match(seen[1], /g.steam_app_id = incoming.app_id/);
  assert.match(seen[1], /g.players_updated_at </);
  assert.doesNotMatch(seen[1], /player_snapshots/);
  await assert.rejects(steamSnapshotMode(() => [{mode:'invalid'}]), /Unsupported/);
  await assert.rejects(steamSnapshotMode(() => {throw Error('offline')}), /offline/);
});
