import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { observedSteamPlayers, readSteamPlayerBatch, selectSteamPriority } from "./steam-player-batch.mjs";

const { games } = JSON.parse(readFileSync(process.argv[2], "utf8"));
const rows = games.filter(game => Number.isInteger(game.steam_app_id) && game.steam_app_id > 0);
const hour = 3_600_000;
const start = Math.max(...rows.map(row => Date.parse(row.players_updated_at ?? "") || 0));
const cycles = 2 * Math.ceil(rows.length / 24) + 48;
const limit = (values, count) => values.slice(0, count);

async function replay(adaptive) {
  const catalogue = structuredClone(rows).sort((a, b) => a.id.localeCompare(b.id));
  const priority = catalogue.filter(row => row.trending || row.is_featured_manual || row.current_players >= 1000);
  const active = new Set(selectSteamPriority([...priority].sort((a, b) =>
    (b.current_players ?? -1) - (a.current_players ?? -1)), start).slice(0, 6).map(row => row.id));
  let cursor;
  const visited = new Set();
  const updated = new Set();
  const selected = new Set();
  const ages = [];
  const result = { calls: 0, selectionStatements: 0, selectedRows: 0, successfulWrites: 0, failedCalls: 0,
    zeroObservations: 0, sameCountObservations: 0, cursorWraps: 0, chunks: 0, maxActiveAgeHours: 0 };
  for (let cycle = 0; cycle < cycles; cycle++) {
    const now = start + cycle * hour;
    const trending = cycle % 12 === 0;
    const sql = async (parts, ...values) => {
      const query = parts.join("?");
      result.selectionStatements++;
      let found;
      if (query.includes("scheduler_runs")) found = cursor ? [{ cursor }] : [];
      else if (query.includes("current_players DESC")) found = limit([...priority].sort((a, b) =>
        (b.current_players ?? -1) - (a.current_players ?? -1) || a.id.localeCompare(b.id)), values[0]);
      else {
        const [boundary, excluded, size] = values;
        const wrap = query.includes("id <=");
        found = limit(catalogue.filter(row => (wrap ? row.id <= boundary : row.id > boundary) && !excluded.includes(row.id)), size);
        for (const row of found) visited.add(row.id);
      }
      result.selectedRows += found.length;
      return found;
    };
    const batch = await readSteamPlayerBatch(sql, { playersOnly: adaptive && !trending, now });
    if (cursor && batch.cursor < cursor) result.cursorWraps++;
    cursor = batch.cursor;
    for (const row of batch.rows) selected.add(row.id);
    const apps = Map.groupBy(batch.rows, row => row.steam_app_id);
    result.calls += apps.size;
    for (const [app, group] of apps) {
      const prior = group[0].current_players ?? 0;
      // A deterministic synthetic provider adds failures and verified zero
      // without inventing historical Steam values for the archive.
      const signal = (app + cycle) % 47;
      const count = observedSteamPlayers(signal === 0 ? undefined : {
        response: { result: 1, player_count: signal === 1 && prior < 1000 ? 0 : prior },
      });
      if (count === null) { result.failedCalls++; continue; }
      if (count === 0) result.zeroObservations++;
      for (const row of group) {
        if (count === row.current_players) result.sameCountObservations++;
        row.current_players = count;
        row.players_updated_at = new Date(now).toISOString();
        result.successfulWrites++;
        updated.add(row.id);
      }
    }
    if (apps.size) result.chunks++;
    if (cycle > 1) {
      for (const row of catalogue) {
        const observed = Date.parse(row.players_updated_at ?? "");
        if (!Number.isFinite(observed) || observed > now) continue;
        const age = (now - observed) / hour;
        if (active.has(row.id)) result.maxActiveAgeHours = Math.max(result.maxActiveAgeHours, age);
        if (cycle === cycles - 1) ages.push(age);
      }
    }
  }
  ages.sort((a, b) => a - b);
  assert.ok(result.cursorWraps > 0);
  assert.equal(new Set([...visited, ...selected]).size, catalogue.length, "Rotation must traverse the wide catalogue");
  return { ...result, rotationVisited: visited.size, uniqueUpdated: updated.size, finalObservedRows: ages.length,
    finalP50Hours: ages[Math.floor(ages.length * 0.5)], finalP95Hours: ages[Math.floor(ages.length * 0.95)] };
}

const baseline = await replay(false);
const adaptive = await replay(true);
assert.ok(adaptive.calls < baseline.calls);
assert.equal(adaptive.uniqueUpdated, rows.length);
console.log(JSON.stringify({ rows: rows.length, cycles, baseline, adaptive }));
assert.ok(adaptive.maxActiveAgeHours <= 3);
