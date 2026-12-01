import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { currentPublicGameColumns } from "../database/public-catalogue-projection.mjs";

const maxPageBytes = 2_000_000;
const maxCaptureBytes = 120 * 1024 ** 2;
export const cataloguePageSizes = { games: 48, players: 400, mobile: 200 };

export function readOfflineCataloguePage(tx, dataset, after) {
  const cursor = after === null ? tx`` : tx`AND id > ${after}::uuid`;
  if (dataset === "games") return tx`SELECT pg_catalog.to_jsonb(public_game) AS game FROM (
    SELECT ${tx(currentPublicGameColumns)} FROM public.games WHERE true ${cursor} ORDER BY id LIMIT 48
  ) AS public_game`;
  if (dataset === "players") return tx`SELECT id, game_id, recorded_at::text, player_count FROM public.player_snapshots
    WHERE true ${cursor} ORDER BY id LIMIT 400`;
  assert.equal(dataset, "mobile", "Unknown offline catalogue dataset");
  return tx`SELECT id, game_id, store, is_verified FROM public.mobile_store_listings
    WHERE is_verified ${cursor} ORDER BY id LIMIT 200`;
}

export function assertOfflineConnection(value) {
  const url = new URL(value);
  assert.ok(["postgres:", "postgresql:"].includes(url.protocol) &&
    ["127.0.0.1", "[::1]"].includes(url.hostname) && !url.search && !url.hash,
  "Use a loopback PostgreSQL restore of the verified frozen recovery copy");
  return url;
}

export async function readOfflineCatalogue(sql, { commit, freezeReceiptSha256, aliases }) {
  assert.match(commit, /^[a-f0-9]{40}$/);
  assert.match(freezeReceiptSha256, /^[a-f0-9]{64}$/);
  assert.ok(Array.isArray(aliases), "Supply the reviewed alias inventory");
  const readStartedAt = new Date().toISOString();
  const readId = randomUUID();
  let bytes = 0;
  async function pages(limit, fetch, cursorOf, select) {
    const rows = [];
    let cursor = null;
    for (;;) {
      const page = await fetch(cursor);
      if (page.length === 0) break;
      const size = Buffer.byteLength(JSON.stringify(page));
      bytes += size;
      assert.ok(page.length <= limit && size <= maxPageBytes && bytes <= maxCaptureBytes,
        "Offline catalogue exceeded the reviewed page or capture budget");
      for (const item of page) {
        const next = cursorOf(item);
        assert.ok(typeof next === "string" && (cursor === null || cursor < next), "Offline read cursor did not advance");
        rows.push(select(item));
        cursor = next;
      }
      if (page.length < limit) break;
    }
    return rows;
  }

  const datasets = await sql.begin("isolation level repeatable read read only", async tx => {
    await tx`SET LOCAL lock_timeout = '250ms'`;
    await tx`SET LOCAL statement_timeout = '1500ms'`;
    await tx`SET LOCAL transaction_timeout = '120s'`;
    await tx`SET LOCAL timezone = 'UTC'`;
    const games = await pages(cataloguePageSizes.games, after => readOfflineCataloguePage(tx, "games", after),
      item => item.game.id, item => item.game);
    const players = await pages(cataloguePageSizes.players, after => readOfflineCataloguePage(tx, "players", after),
      row => row.id, row => row);
    const rawStores = await pages(cataloguePageSizes.mobile, after => readOfflineCataloguePage(tx, "mobile", after),
      row => row.id, ({ game_id, store, is_verified }) => ({ game_id, store, is_verified }));
    const mobile = [...new Map(rawStores.map(row => [row.game_id + "/" + row.store, row])).values()];
    return { games, players, aliases, mobile };
  });
  return {
    schemaVersion: 1, kind: "frozen-public-catalogue", source: {
      commit, freezeReceiptSha256, readId, readStartedAt, readCompletedAt: new Date().toISOString(),
    },
    ...datasets,
  };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [freezeReceipt, approvedCommit, aliasFile, output] = process.argv.slice(2);
  assert.ok(output, "Supply the freeze evidence file, exact source commit, reviewed alias JSON and a new private output file");
  const connection = assertOfflineConnection(process.env.VERDICT_OFFLINE_RESTORE_URL ?? "");
  const receipt = readFileSync(freezeReceipt);
  const { default: postgres } = await import("postgres");
  const sql = postgres(connection.href, { max: 1, connect_timeout: 4, idle_timeout: 2, prepare: false,
    connection: { application_name: "verdict-offline-catalogue-restore" } });
  try {
    const record = await readOfflineCatalogue(sql, {
      commit: approvedCommit, freezeReceiptSha256: createHash("sha256").update(receipt).digest("hex"),
      aliases: JSON.parse(readFileSync(aliasFile, "utf8")),
    });
    writeFileSync(output, JSON.stringify(record), { flag: "wx", mode: 0o600 });
    console.log(JSON.stringify({ readId: record.source.readId, games: record.games.length, observations: record.players.length,
      exportClass: "offline-readback" }));
  } finally { await sql.end({ timeout: 1 }); }
}
