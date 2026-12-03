import assert from "node:assert/strict";
import { collectSteamActivity, readSteamActivityCohort } from "./regenerate-steam-activity.mjs";
import { stagePlayerObservations } from "./stage-player-observations.mjs";
import { migrationDigest } from "./reconcile-current-data.mjs";
import { hourlyPlayersCron, isFreshSlot, matchesSlot, parseUtcMinute } from "../../maintenance-cron/slots.mjs";

export const hostedPlayerObservationSchema = [
  `CREATE TABLE IF NOT EXISTS hosted_player_slot (
    slot TEXT PRIMARY KEY, cutoff_ms INTEGER NOT NULL, generation TEXT NOT NULL,
    observation_sha256 TEXT NOT NULL, observations INTEGER NOT NULL CHECK(observations > 0)
  ) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS hosted_player_latest (
    game_id TEXT PRIMARY KEY, provider_app_id INTEGER NOT NULL, observation_id TEXT NOT NULL,
    recorded_at TEXT NOT NULL, player_count INTEGER NOT NULL CHECK(player_count >= 0)
  ) WITHOUT ROWID`,
];

export async function readPlayerWriterFence(sql) {
  return sql.begin("read only", async tx => {
    await tx.unsafe("SET LOCAL lock_timeout='250ms'; SET LOCAL statement_timeout='1500ms'; SET LOCAL transaction_timeout='4500ms'").simple();
    const rows = await tx`SELECT c.relname,t.tgname,t.tgenabled,t.tgtype::int AS type,t.tgnargs::int AS argc,
      encode(t.tgargs,'escape') AS arguments,
      t.xmin::text AS trigger_xid,p.xmin::text AS function_xid,pg_get_triggerdef(t.oid) AS definition,
      pg_get_functiondef(p.oid) AS implementation
      FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_proc p ON p.oid=t.tgfoid
      WHERE c.relnamespace='public'::regnamespace AND p.pronamespace='catalogue_mutation'::regnamespace
      AND p.proname='reject_incumbent_player_write' AND NOT t.tgisinternal
      AND t.tgname IN ('hosted_player_writer_activity','hosted_player_writer_history') ORDER BY t.tgname`;
    const [activity, history] = rows;
    const [cutoffText, expiresText] = activity?.arguments?.split("\\000") ?? [];
    const cutoff = Number(cutoffText);
    const expiresAt = Number(expiresText);
    assert.ok(rows.length === 2 && activity.tgname === "hosted_player_writer_activity" && history.tgname === "hosted_player_writer_history" &&
      activity.relname === "games" && activity.type === 17 && history.relname === "player_snapshots" && history.type === 62 &&
      rows.every(row => row.tgenabled === "A" && row.argc === 2 && row.arguments === activity.arguments) &&
      /^\d{13}$/.test(cutoffText ?? "") && (expiresText === "0" || /^\d{13}$/.test(expiresText ?? "") &&
        expiresAt === cutoff + 45 * 60_000), "The source player writer fence is incomplete");
    return { cutoff, expiresAt, sha256: migrationDigest(rows) };
  });
}

export function playerOwner(fence, now = Date.now()) {
  return fence.expiresAt === 0 || now < fence.expiresAt ? "d1" : "supabase";
}

export async function runHostedPlayerObservations({ slot, expectedFence, readFence, readVisibility, catalogue, hold,
  clock = Date.now, collect = collectSteamActivity }) {
  const nominal = parseUtcMinute(slot);
  const now = clock();
  assert.ok(isFreshSlot(slot, now) && matchesSlot(hourlyPlayersCron, nominal) && Number.isSafeInteger(expectedFence?.expiresAt) &&
    playerOwner(expectedFence, now + 60_000) === "d1" &&
    Number.isSafeInteger(expectedFence?.cutoff) && expectedFence.cutoff < nominal && /^[0-9a-f]{64}$/.test(expectedFence.sha256 ?? ""),
  "An eligible post-cutoff player slot is required");
  const saved = () => catalogue.prepare("SELECT cutoff_ms,generation,observation_sha256,observations FROM hosted_player_slot WHERE slot=?").bind(slot).first();
  const [before, visibility, stored] = await Promise.all([readFence(), readVisibility(), saved()]);
  assert.deepEqual(before, expectedFence, "The incumbent writer fence changed");
  assert.ok(/^[0-9a-f]{64}$/.test(visibility?.generation ?? "") && visibility.pending === 0, "Catalogue visibility is unavailable");
  if (stored) {
    assert.ok(stored.cutoff_ms === before.cutoff && stored.observations > 0, "Conflicting persisted player slot");
    return { outcome: "player-slot-already-persisted", observations: stored.observations };
  }
  const cohort = await readSteamActivityCohort(catalogue, visibility.denied, now);
  const result = await collect(cohort);
  assert.ok(result.successfulApps > 0 && !result.throttled && isFreshSlot(slot, clock()) &&
    result.observations.every(row => Date.parse(row.recorded_at) >= nominal && Date.parse(row.recorded_at) <= clock()),
  "The provider sample is unavailable, throttled or outside the claimed slot");
  const [history] = stagePlayerObservations(result.observations);
  const mappings = new Map(cohort.map(row => [row.id, row.steam_app_id]));
  const rows = result.observations.map(row => {
    assert.ok(mappings.has(row.game_id), "A fresh observation lacks an exact current Steam mapping");
    return [row.id, row.game_id, row.recorded_at, row.player_count, mappings.get(row.game_id)];
  });
  assert.equal(new Set(rows.map(row => row[1])).size, rows.length, "A game appeared twice in the claimed player slot");
  const payload = JSON.stringify(rows);
  const sha = migrationDigest({ slot, visibility, cutoff: before.cutoff, rows });
  const budget = rows.length * 2 + 1;
  const permit = await hold({ batchSha256: sha, writes: budget });
  assert.ok(permit?.batchSha256 === sha && permit.rows === budget && clock() < permit.deadline && isFreshSlot(slot, clock()),
    "D1 player collection write permit is unavailable");
  const [lastFence, lastVisibility] = await Promise.all([readFence(), readVisibility()]);
  assert.deepEqual(lastFence, before, "The incumbent fence changed before persistence");
  assert.deepEqual(lastVisibility, visibility, "Visibility changed before player persistence");
  assert.ok(clock() < permit.deadline && isFreshSlot(slot, clock()) && playerOwner(lastFence, clock() + 60_000) === "d1",
    "The player slot or source writer lease ended before persistence");
  const matches = `SELECT COUNT(*) FROM json_each(?) AS item JOIN player_observation h ON h.id=item.value->>0
    JOIN game g ON g.id=h.game_id WHERE h.game_id=item.value->>1 AND h.recorded_at=item.value->>2 AND h.player_count=item.value->>3
    AND CAST(g.detail->>'steam_app_id' AS INTEGER)=item.value->>4`;
  let metered = null;
  try {
    const wrote = await catalogue.batch([
      catalogue.prepare(history.sql).bind(...history.params),
      catalogue.prepare(`INSERT INTO hosted_player_latest(game_id,provider_app_id,observation_id,recorded_at,player_count)
        SELECT value->>1,value->>4,value->>0,value->>2,value->>3 FROM json_each(?) WHERE true
        ON CONFLICT(game_id) DO UPDATE SET provider_app_id=excluded.provider_app_id,observation_id=excluded.observation_id,
        recorded_at=excluded.recorded_at,player_count=excluded.player_count
        WHERE excluded.recorded_at>hosted_player_latest.recorded_at`).bind(payload),
      catalogue.prepare(`INSERT INTO hosted_player_slot(slot,cutoff_ms,generation,observation_sha256,observations)
        VALUES (?,?,?,?,CASE WHEN (${matches})=? THEN ? ELSE NULL END)`)
        .bind(slot, before.cutoff, visibility.generation, sha, payload, rows.length, rows.length),
    ]);
    metered = wrote.reduce((n, item) => n + item.meta.rows_written, 0);
  } catch {
    // A lost response can only be accepted by exact durable readback.
  }
  const [receipt, proof] = await Promise.all([
    saved(), catalogue.prepare(`SELECT (${matches}) AS exact`).bind(payload).first(),
  ]);
  assert.ok(receipt?.observation_sha256 === sha && receipt.observations === rows.length && proof?.exact === rows.length &&
    (metered === null || metered <= budget), "The exact player slot did not persist inside its measured write budget");
  return { outcome: "player-slot-persisted", observations: rows.length, rowsWritten: metered };
}
