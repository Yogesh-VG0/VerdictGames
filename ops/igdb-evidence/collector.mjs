import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

function verifiedTargets(games, slugs) {
  const requested = new Set(slugs);
  assert.ok(requested.size === slugs.length && slugs.length >= 1 && slugs.length <= 40, "Invalid playtime batch size");
  const candidates = games.filter(row => requested.has(row.slug));
  assert.equal(candidates.length, requested.size, "Missing or ambiguous catalogue slug");
  const identities = new Map();
  for (const row of games) {
    if (Number.isSafeInteger(row.igdb_id)) identities.set(row.igdb_id, (identities.get(row.igdb_id) ?? 0) + 1);
  }
  return candidates.map(row => {
    assert.ok(Number.isSafeInteger(row.igdb_id) && row.igdb_id > 0 && identities.get(row.igdb_id) === 1,
      "Missing or ambiguous IGDB identity");
    return { id: row.id, slug: row.slug, igdbId: row.igdb_id };
  });
}

async function providerJson(url, options, request) {
  const response = await request(url, { ...options, method: "POST", redirect: "error", signal: AbortSignal.timeout(6000) });
  if (!response.ok) {
    await response.body?.cancel();
    throw Error(`Playtime provider HTTP ${response.status}`);
  }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.byteLength;
    assert.ok(bytes <= 64_000, "Playtime provider response exceeds the byte budget");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks));
}

export async function prepareIgdbPlaytime({ games, slugs, clientId, clientSecret, request = fetch, withMetadata = false }) {
  const targets = verifiedTargets(games, slugs);
  assert.ok(clientId && clientSecret, "Use the existing authorized Twitch credentials in the execution environment");
  const token = await providerJson("https://id.twitch.tv/oauth2/token", {
    body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, grant_type: "client_credentials" }),
  }, request);
  assert.ok(typeof token.access_token === "string" && token.access_token.length > 0, "IGDB authentication response is incomplete");
  const ids = targets.map(row => row.igdbId);
  const query = (endpoint, body) => providerJson("https://api.igdb.com/v4/" + endpoint, {
    headers: { "Client-ID": clientId, Authorization: "Bearer " + token.access_token, Accept: "application/json",
      "Content-Type": "text/plain" },
    body,
  }, request);
  const reply = await query("game_time_to_beats",
    `fields game_id,hastily,count,updated_at; where game_id = (${ids.join(",")}); limit ${ids.length + 1};`);
  assert.ok(Array.isArray(reply) && reply.length <= ids.length);
  const byId = new Map();
  for (const row of reply) {
    assert.ok(ids.includes(row.game_id) && !byId.has(row.game_id), "Unexpected or duplicate IGDB evidence");
    byId.set(row.game_id, row);
  }
  const metadataById = new Map();
  if (withMetadata) {
    const metadata = await query("games", `fields id,name,slug,first_release_date,updated_at,game_type,platforms;
      where id = (${ids.join(",")}); limit ${ids.length + 1};`);
    assert.ok(Array.isArray(metadata) && metadata.length <= ids.length, "Unexpected IGDB games result");
    for (const row of metadata) {
      assert.ok(ids.includes(row.id) && !metadataById.has(row.id) &&
        typeof row.name === "string" && typeof row.slug === "string", "Unexpected IGDB game identity");
      metadataById.set(row.id, { name: row.name, slug: row.slug, gameType: row.game_type,
        firstReleaseEpochSeconds: row.first_release_date, providerUpdatedAtEpochSeconds: row.updated_at,
        platformIds: row.platforms, releases: [] });
    }
    const dates = await query("release_dates", `fields id,game,date,date_format,platform,release_region,status,y,m,d,human;
      where game = (${ids.join(",")}); sort id asc; limit 201;`);
    assert.ok(Array.isArray(dates) && dates.length <= 200, "Release evidence exceeds one complete IGDB batch");
    const seen = new Set();
    for (const row of dates) {
      const metadata = metadataById.get(row.game);
      assert.ok(metadata && Number.isSafeInteger(row.id) && !seen.has(row.id), "Unexpected IGDB release identity");
      seen.add(row.id);
      metadata.releases.push({ id: row.id, epochSeconds: row.date, formatId: row.date_format, platformId: row.platform,
        regionId: row.release_region, statusId: row.status, year: row.y, month: row.m, day: row.d, label: row.human });
    }
  }
  return targets.map(target => {
    const row = byId.get(target.igdbId);
    const base = { ...target, ...(withMetadata && { igdb: metadataById.get(target.igdbId) ?? null }) };
    // IGDB hastily is time to credits without notable side content.
    // Count is total game submissions, with no per-method sample count.
    if (!Number.isSafeInteger(row?.hastily) || row.hastily <= 0 ||
        !Number.isSafeInteger(row.count) || row.count < 1 ||
        !Number.isSafeInteger(row.updated_at) || row.updated_at <= 0) {
      return { ...base, state: "unavailable" };
    }
    return { ...base, state: "compare-current", provider: "igdb", metric: "hastily", creditsSeconds: row.hastily,
      totalSubmissions: row.count, providerUpdatedAtEpochSeconds: row.updated_at, withinTwentyHours: row.hastily <= 72_000 };
  });
}

export function nextIgdbPlaytimeBatch(games, checkpoint, now) {
  const previous = new Map((checkpoint?.evidence ?? []).map(row =>
    [row.id + ":" + row.igdbId, { ...row, checkedAt: row.checkedAt ?? checkpoint.checkedAt }]));
  const providerCounts = new Map();
  for (const game of games) providerCounts.set(game.igdb_id, (providerCounts.get(game.igdb_id) ?? 0) + 1);
  const pending = [];
  const current = [];
  for (const game of games) {
    if (!Number.isSafeInteger(game.igdb_id) || game.igdb_id < 1 || providerCounts.get(game.igdb_id) !== 1) continue;
    const saved = previous.get(game.id + ":" + game.igdb_id);
    if (saved) current.push({ ...saved, slug: game.slug });
    const last = Date.parse(saved?.checkedAt ?? "");
    const retryAfter = (saved?.state === "compare-current" ? 180 : 30) * 86_400_000;
    if (!Number.isFinite(last) || last > now || now - last >= retryAfter) {
      pending.push({ slug: game.slug, id: game.id, last: Number.isFinite(last) && last <= now ? last : 0 });
    }
  }
  pending.sort((left, right) => left.last - right.last || left.id.localeCompare(right.id));
  return { slugs: pending.slice(0, 40).map(row => row.slug), retained: current, pending: pending.length };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [source, expected, output, ...slugs] = process.argv.slice(2);
  assert.ok(source && /^[a-f0-9]{64}$/.test(expected ?? "") && output && slugs.length,
    "Supply a verified projection, its SHA-256, a new private output path and exact slugs");
  const bytes = readFileSync(source);
  assert.equal(createHash("sha256").update(bytes).digest("hex"), expected, "Unverified source projection");
  const { games } = JSON.parse(bytes);
  assert.ok(Array.isArray(games) && games.length <= 20_000);
  const now = Date.now();
  const checkedAt = new Date(now).toISOString();
  let targets = slugs;
  let retained = [];
  const withMetadata = slugs[0] === "--metadata";
  if (withMetadata) {
    assert.equal(slugs.length, 1);
    ({ slugs: targets } = nextIgdbPlaytimeBatch(games, null, now));
    assert.equal(targets.length, games.length, "Every reference in the bounded Actions manifest must resolve exactly");
  } else if (slugs[0] === "--next") {
    assert.ok(slugs.length <= 2, "Supply at most one private prior receipt");
    const prior = slugs[1] ? JSON.parse(readFileSync(slugs[1], "utf8")) : null;
    assert.ok(!prior || prior.published === false && Array.isArray(prior.evidence) && prior.evidence.length <= 20_000,
      "Invalid IGDB receipt");
    ({ slugs: targets, retained } = nextIgdbPlaytimeBatch(games, prior, now));
  }
  const checked = targets.length ? await prepareIgdbPlaytime({ games, slugs: targets, clientId: process.env.TWITCH_CLIENT_ID,
    clientSecret: process.env.TWITCH_CLIENT_SECRET, withMetadata }) : [];
  const byIdentity = new Map(retained.map(row => [row.id + ":" + row.igdbId, row]));
  for (const row of checked) byIdentity.set(row.id + ":" + row.igdbId, { ...row, checkedAt });
  const evidence = [...byIdentity.values()];
  writeFileSync(output, JSON.stringify({ sourceSha256: expected, checkedAt, evidence,
    published: false }, null, 2), { flag: "wx", mode: 0o600 });
  console.log(JSON.stringify({ checked: checked.length, retained: evidence.length,
    withEvidence: checked.filter(row => row.state === "compare-current").length }));
}
