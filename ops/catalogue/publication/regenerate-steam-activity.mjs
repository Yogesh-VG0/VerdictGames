import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { observedSteamPlayers } from "../../../scripts/lib/steam-player-batch.mjs";
import { groupSteamPlayerRows } from "../../../scripts/lib/steam-player-groups.mjs";
import { stagePlayerObservations } from "./stage-player-observations.mjs";
import { isLegacySharedSteamListing } from "../../../src/lib/utils/steam-identity.mjs";

const hourMs = 3_600_000;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const steam = "https://api.steampowered.com/ISteamUserStats/GetNumberOfCurrentPlayers/v1/";
const fields = `id, slug, detail->>'steam_app_id' AS steam_app_id,
  detail->>'rawg_id' AS rawg_id, detail->>'igdb_id' AS igdb_id`;

export async function readSteamActivityCohort(db, denied, now) {
  const hour = Math.floor(now / hourMs);
  // Existing game IDs are uniformly distributed. Advance the starting prefix
  // each hour and wrap around the same indexed key space without replaying slots.
  const prefix = ((hour * 0x09e3779b) >>> 0).toString(16).padStart(8, "0");
  const pivot = `${prefix}-0000-0000-0000-000000000000`;
  const [priority, rotation, wrap] = await db.batch([
    db.prepare(`SELECT ${fields} FROM game ORDER BY rank LIMIT 64`).bind(),
    db.prepare(`SELECT ${fields} FROM game WHERE id >= ? ORDER BY id LIMIT 128`).bind(pivot),
    db.prepare(`SELECT ${fields} FROM game WHERE id < ? ORDER BY id LIMIT 128`).bind(pivot),
  ]);
  const excluded = new Set(denied);
  const selected = new Map();
  function append(cohort, appCount) {
    const groups = new Set();
    for (const row of cohort) {
      const appId = Number(row.steam_app_id);
      if (excluded.has(row.id) || selected.has(row.id) || !Number.isSafeInteger(appId) || appId <= 0 ||
          isLegacySharedSteamListing(row.slug, appId)) continue;
      assert.ok(uuid.test(row.id) && /^[a-z0-9-]{1,100}$/i.test(row.slug), "Invalid catalogue identity");
      if (groups.size === appCount && !groups.has(appId)) continue;
      groups.add(appId);
      selected.set(row.id, { ...row, steam_app_id: appId });
      if (selected.size === 64) break;
    }
  }
  append(priority.results, 8);
  if (selected.size < 64) append([...rotation.results, ...wrap.results], 16);
  return [...selected.values()];
}

function observationId(gameId, instant) {
  // UUIDv8 application namespace leaves source UUIDs and original times intact.
  const hex = createHash("sha256").update(`verdictgames/steam-player/v1/${gameId}/${instant}`).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export async function collectSteamActivity(cohort, { send = fetch, clock = Date.now, pause = wait } = {}) {
  assert.ok(cohort.length <= 64 && new Set(cohort.map(row => row.id)).size === cohort.length && cohort.every(row => uuid.test(row.id)),
    "Invalid Steam player cohort");
  const groups = groupSteamPlayerRows(cohort);
  assert.ok(groups.length > 0 && groups.length <= 24, "Expected a bounded mapped Steam cohort");
  const observations = [];
  let requests = 0;
  let successfulApps = 0;
  let throttled = false;
  for (let offset = 0; offset < groups.length && !throttled; offset += 4) {
    if (offset) await pause(500);
    const batch = groups.slice(offset, offset + 4);
    requests += batch.length;
    await Promise.all(batch.map(async ({ appId, rows }) => {
      try {
        const res = await send(`${steam}?appid=${appId}`, { redirect: "manual", signal: AbortSignal.timeout(5_000) });
        if (!res.ok) {
          throttled ||= res.status === 429 || res.status === 403;
          await res.body?.cancel();
          return;
        }
        const count = observedSteamPlayers(await res.json());
        if (count === null) return;
        const recorded_at = new Date(clock()).toISOString();
        successfulApps++;
        observations.push(...rows.map(({ id }) => ({ id: observationId(id, recorded_at), game_id: id,
          recorded_at, player_count: count })));
      } catch {
        // A failed provider response is missing evidence. A confirmed zero is retained.
      }
    }));
  }
  observations.sort((a, b) => a.game_id.localeCompare(b.game_id));
  if (observations.length) stagePlayerObservations(observations);
  return { requests, successfulApps, throttled, observations };
}
