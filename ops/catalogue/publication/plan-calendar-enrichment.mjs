import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const [projectionFile, expectedProjectionSha, firstMonth, output, option, ...steamIds] = process.argv.slice(2);
assert.ok(projectionFile && /^[a-f0-9]{64}$/.test(expectedProjectionSha ?? "") &&
  /^\d{4}-(0[1-9]|1[0-2])$/.test(firstMonth ?? "") && output,
"Supply a verified public projection, its SHA-256, first calendar month and a new private output path");
assert.ok(!option || option === "--verify-steam", "Unknown calendar planning option");
assert.ok(!steamIds.length || option === "--verify-steam" && steamIds.length <= 4 &&
  new Set(steamIds).size === steamIds.length && steamIds.every(id => /^[1-9]\d{0,9}$/.test(id)),
"Supply up to four exact Steam IDs for a storefront pass");
const bytes = readFileSync(projectionFile);
assert.equal(createHash("sha256").update(bytes).digest("hex"), expectedProjectionSha, "Unverified source projection");
const { games } = JSON.parse(bytes);
const evidence = JSON.parse(readFileSync(new URL("./provider-calendar-evidence.json", import.meta.url), "utf8"));
assert.ok(Array.isArray(games) && games.length <= 20_000 && evidence.records.length <= 30, "Catalogue or evidence exceeds batch budget");

const [year, month] = firstMonth.split("-").map(Number);
const months = Object.fromEntries(Array.from({ length: 12 }, (_, offset) =>
  [new Date(Date.UTC(year, month - 1 + offset, 1)).toISOString().slice(0, 7), { exactDates: 0, withCover: 0, providerMilestones: 0 }]));
const bySteamId = new Map();
for (const game of games) {
  if (Number.isSafeInteger(game.steam_app_id)) {
    const id = String(game.steam_app_id);
    if (!bySteamId.has(id)) bySteamId.set(id, []);
    bySteamId.get(id).push(game);
  }
  const bucket = months[game.release_date?.slice(0, 7)];
  if (bucket && /^\d{4}-\d{2}-\d{2}$/.test(game.release_date)) {
    bucket.exactDates++;
    if (game.cover_image) bucket.withCover++;
  }
}

const known = new Set();
const candidates = evidence.records.map(record => {
  const key = record.identity.provider + ":" + record.identity.id;
  assert.ok(!known.has(key), "Duplicate provider identity");
  known.add(key);
  for (const release of record.releases) {
    const date = Date.parse(release.date + "T00:00:00Z");
    assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(release.date) && Number.isFinite(date) &&
      new Date(date).toISOString().slice(0, 10) === release.date && new URL(release.source).protocol === "https:",
    "Invalid reviewed release milestone");
    const bucket = months[release.date.slice(0, 7)];
    if (bucket) bucket.providerMilestones++;
  }
  const ids = record.identity.provider === "steam" ? bySteamId.get(record.identity.id) ?? [] : [];
  if (ids.length !== 1) return { ...record, state: ids.length > 1 ? "ambiguous" : "unmapped" };
  const [game] = ids;
  return { ...record, state: "compare-current", id: game.id, recorded: { date: game.release_date, status: game.release_status } };
});
// Refresh evidence by storefront ID. The raw storefront date may be the
// original Early Access listing, so it never overwrites reviewed milestones.
if (option === "--verify-steam") {
  const available = candidates.filter(record => record.identity.provider === "steam");
  const steam = steamIds.length ? available.filter(record => steamIds.includes(record.identity.id)) : available.slice(0, 4);
  assert.ok(!steamIds.length || steam.length === steamIds.length, "Storefront ID lacks reviewed release evidence");
  for (const record of steam) {
    const { id } = record.identity;
    assert.match(id, /^[1-9]\d{0,9}$/);
    const url = new URL("https://store.steampowered.com/api/appdetails");
    url.search = new URLSearchParams({ appids: id, l: "english", cc: "us" }).toString();
    try {
      const reply = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(6_000) });
      if (!reply.ok) {
        await reply.body?.cancel();
        record.storefront = { state: "unavailable", status: reply.status };
        if (reply.status === 429 || reply.status === 403) break;
        continue;
      }
      const chunks = [];
      let size = 0;
      for await (const chunk of reply.body) {
        size += chunk.byteLength;
        assert.ok(size <= 512_000, "Storefront evidence exceeds the byte budget");
        chunks.push(chunk);
      }
      const item = JSON.parse(Buffer.concat(chunks))[id];
      if (item?.success === true && String(item.data?.steam_appid) === id &&
        item.data.type === "game" && typeof item.data.release_date?.date === "string") {
        record.storefront = { state: "verified", observedAt: new Date().toISOString(),
          listingDate: item.data.release_date.date, comingSoon: item.data.release_date.coming_soon === true,
          ...(typeof item.data.header_image === "string" && new URL(item.data.header_image).protocol === "https:" &&
            { artwork: item.data.header_image }) };
      } else record.storefront = { state: "unverified-identity-or-date" };
    } catch {
      record.storefront = { state: "unavailable" };
    }
  }
}
const report = { sourceSha256: expectedProjectionSha, sourceIsCurrent: false, months, candidates, mutationCount: 0 };
writeFileSync(output, JSON.stringify(report, null, 2), { flag: "wx", mode: 0o600 });
console.log(JSON.stringify({ months, candidates: candidates.length, exactMatches: candidates.filter(row => row.state === "compare-current").length,
  ...(option && { storefront: candidates.filter(row => row.storefront).map(row => ({ title: row.title, ...row.storefront })) }) }));
