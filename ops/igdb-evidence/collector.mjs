import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const inventoryUrl = "https://www.verdict.games/catalogue-igdb.json";
const maxEvidenceBytes = 16 * 1024 * 1024;
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const trustedSeeds = new Set([
  "0c8e876e767c194add1f7800ed62542b673423ecb91daee364592ba7c498d85f",
  "8f1f9708b10064824e72f052aa726553510848f7f716941188a0723530514904",
]);

export async function readCurrentIgdbInventory(request = fetch) {
  const response = await request(inventoryUrl, { redirect: "error", cache: "no-store", signal: AbortSignal.timeout(8000) });
  const digest = response.headers.get("X-Verdict-Artifact-Sha256");
  const generation = response.headers.get("X-Verdict-Generation");
  if (!response.ok || !/^[a-f0-9]{64}$/.test(digest ?? "") || !/^[a-f0-9]{64}$/.test(generation ?? "") ||
      !/^application\/json(?:;|$)/i.test(response.headers.get("Content-Type") ?? "") || !response.body) {
    await response.body?.cancel();
    throw Error("Certified IGDB inventory unavailable");
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    assert.ok(size <= 2 * 1024 * 1024, "Certified IGDB inventory is too large");
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks);
  assert.equal(sha256(bytes), digest, "Certified IGDB inventory bytes changed");
  const data = JSON.parse(bytes);
  const ids = new Set(), slugs = new Set(), providerIds = new Set();
  assert.ok(Array.isArray(data.games) && data.games.length <= 20_000);
  for (const row of data.games) {
    assert.ok(Object.keys(row).length === 3 && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(row.id) &&
      /^[a-z0-9-]{1,100}$/.test(row.slug) && Number.isSafeInteger(row.igdb_id) && row.igdb_id > 0 &&
      !ids.has(row.id) && !slugs.has(row.slug) && !providerIds.has(row.igdb_id), "Unverified IGDB inventory identity");
    ids.add(row.id);
    slugs.add(row.slug);
    providerIds.add(row.igdb_id);
  }
  return { data, digest, generation };
}

function verifiedTargets(games, slugs, limit = 40) {
  const requested = new Set(slugs);
  assert.ok(requested.size === slugs.length && slugs.length >= 1 && slugs.length <= limit, "Invalid IGDB batch size");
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

export async function prepareIgdbRatings({ games, slugs, ...credentials }) {
  const targets = verifiedTargets(games, slugs, 160);
  const ids = targets.map(row => row.igdbId);
  const query = await igdbQuery(credentials);
  const rows = await query('games', `fields id,aggregated_rating,aggregated_rating_count,game_modes.name;
    where id = (${ids.join(',')}); limit ${ids.length + 1};`);
  assert.ok(Array.isArray(rows) && rows.length <= ids.length, 'Unexpected IGDB rating cohort');
  const exact = new Map();
  for (const row of rows) {
    assert.ok(ids.includes(row.id) && !exact.has(row.id), 'Unexpected or duplicate IGDB rating identity');
    const names = Array.isArray(row.game_modes) && row.game_modes.length > 0 && row.game_modes.length <= 12 &&
      row.game_modes.every(mode => typeof mode?.name === 'string' && mode.name.length <= 48)
      ? row.game_modes.map(mode => mode.name.toLowerCase()) : null;
    const modes = [
      ...(names?.includes('co-operative') ? ['co-op'] : []),
      ...(names?.includes('multiplayer') || names?.includes('massively multiplayer online (mmo)') ? ['multiplayer'] : []),
      ...(names?.includes('single player') ? ['single-player'] : []),
      ...(names?.includes('split screen') ? ['split-screen'] : []),
      ...(names?.includes('massively multiplayer online (mmo)') ? ['mmo'] : []),
    ];
    exact.set(row.id, { aggregatedRating: row.aggregated_rating, aggregatedRatingCount: row.aggregated_rating_count,
      ...(names?.some(name => ['co-operative', 'multiplayer', 'massively multiplayer online (mmo)', 'single player', 'split screen'].includes(name))
        && { modes }) });
  }
  return targets.filter(target => exact.has(target.igdbId)).map(target => ({ ...target, igdb: exact.get(target.igdbId) }));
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

async function igdbQuery({ clientId, clientSecret, request = fetch }) {
  assert.ok(clientId && clientSecret, "Use the existing authorized Twitch credentials in the execution environment");
  const token = await providerJson("https://id.twitch.tv/oauth2/token", {
    body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, grant_type: "client_credentials" }),
  }, request);
  assert.ok(typeof token.access_token === "string" && token.access_token.length > 0, "IGDB authentication response is incomplete");
  return (endpoint, body) => providerJson("https://api.igdb.com/v4/" + endpoint, {
    headers: { "Client-ID": clientId, Authorization: "Bearer " + token.access_token, Accept: "application/json",
      "Content-Type": "text/plain" },
    body,
  }, request);
}

export async function resolveIgdbSteamTargets({ targets, ...credentials }) {
  assert.ok(Array.isArray(targets) && targets.length >= 1 && targets.length <= 8);
  const ids = targets.map(row => String(row.steamAppId));
  assert.ok(ids.every(id => /^[1-9][0-9]{0,11}$/.test(id)) && new Set(ids).size === ids.length);
  const query = await igdbQuery(credentials);
  const sources = await query("external_game_sources", 'fields id,name; where name = "Steam"; limit 2;');
  assert.ok(Array.isArray(sources) && sources.length === 1 && sources[0].name === "Steam" &&
    Number.isSafeInteger(sources[0].id), "Cannot establish the official Steam mapping source");
  const source = sources[0].id;
  const linked = await query("external_games", `fields id,game,uid,external_game_source,url;
    where external_game_source = ${source} & uid = (${ids.map(id => JSON.stringify(id)).join(",")}); limit 25;`);
  assert.ok(Array.isArray(linked) && linked.length < 25, "Incomplete Steam mapping lookup");
  for (const row of linked) assert.ok(ids.includes(row.uid) && row.external_game_source === source &&
    Number.isSafeInteger(row.game) && Number.isSafeInteger(row.id), "Unverified returned Steam mapping");
  const games = [...new Set(linked.map(row => row.game))];
  const details = games.length ? await query("games", `fields id,name,slug,first_release_date,game_type;
    where id = (${games.join(",")}); limit ${games.length + 1};`) : [];
  assert.ok(Array.isArray(details) && details.length === games.length &&
    new Set(details.map(row => row.id)).size === details.length &&
    details.every(row => games.includes(row.id) && typeof row.name === "string" && typeof row.slug === "string"),
  "Incomplete Steam-linked IGDB game details");
  const byId = new Map(details.map(row => [row.id, row]));
  return targets.map(target => {
    const matches = linked.filter(row => row.uid === String(target.steamAppId));
    const candidates = [...new Set(matches.map(row => row.game))].map(id => ({
      ...byId.get(id), steamMappings: matches.filter(row => row.game === id).map(row => ({ id: row.id, url: row.url })),
    }));
    return { ...target, provider: "igdb", steamSourceId: source,
      state: candidates.length === 1 ? "exact-steam-link" : candidates.length ? "ambiguous" : "unavailable", candidates };
  });
}

export async function prepareIgdbPlaytime({ games, slugs, withMetadata = false, ...credentials }) {
  const targets = verifiedTargets(games, slugs);
  const ids = targets.map(row => row.igdbId);
  const query = await igdbQuery(credentials);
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
    const metadata = await query("games", `fields id,name,slug,first_release_date,updated_at,game_type,platforms,aggregated_rating,aggregated_rating_count;
      where id = (${ids.join(",")}); limit ${ids.length + 1};`);
    assert.ok(Array.isArray(metadata) && metadata.length <= ids.length, "Unexpected IGDB games result");
    for (const row of metadata) {
      assert.ok(ids.includes(row.id) && !metadataById.has(row.id) &&
        typeof row.name === "string" && typeof row.slug === "string", "Unexpected IGDB game identity");
      metadataById.set(row.id, { name: row.name, slug: row.slug, gameType: row.game_type,
        firstReleaseEpochSeconds: row.first_release_date, providerUpdatedAtEpochSeconds: row.updated_at,
        platformIds: row.platforms, releases: [],
        ...(Number.isFinite(row.aggregated_rating) && Number.isSafeInteger(row.aggregated_rating_count) && row.aggregated_rating_count > 0 &&
          { aggregatedRating: row.aggregated_rating, aggregatedRatingCount: row.aggregated_rating_count }) });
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
  const current = source === "--current";
  assert.ok(source && (current ? expected === "verify-served-generation" : /^[a-f0-9]{64}$/.test(expected ?? "")) &&
    output && slugs.length, "Supply a verified projection, its SHA-256, a new private output path and exact slugs");
  let manifest, digest = expected, generation;
  if (current) {
    assert.equal(slugs[0], "--metadata-next", "Current inventory is only available to the bounded rotating selector");
    ({ data: manifest, digest, generation } = await readCurrentIgdbInventory());
  } else {
    const bytes = readFileSync(source);
    assert.equal(sha256(bytes), expected, "Unverified source projection");
    manifest = JSON.parse(bytes);
  }
  if (slugs[0] === "--resolve-steam") {
    assert.equal(slugs.length, 1);
    const evidence = await resolveIgdbSteamTargets({ targets: manifest.targets, clientId: process.env.TWITCH_CLIENT_ID,
      clientSecret: process.env.TWITCH_CLIENT_SECRET });
    writeFileSync(output, JSON.stringify({ sourceSha256: expected, checkedAt: new Date().toISOString(), evidence,
      published: false }, null, 2), { flag: "wx", mode: 0o600 });
    console.log(JSON.stringify({ checked: evidence.length, exact: evidence.filter(row => row.state === "exact-steam-link").length }));
    process.exit(0);
  }
  const { games } = manifest;
  assert.ok(Array.isArray(games) && games.length <= 20_000);
  const now = Date.now();
  const checkedAt = new Date(now).toISOString();
  let targets = slugs;
  let retained = [];
  let prior;
  const withMetadata = slugs[0] === "--metadata" || slugs[0] === "--metadata-next";
  if (slugs[0] === "--metadata") {
    assert.equal(slugs.length, 1);
    ({ slugs: targets } = nextIgdbPlaytimeBatch(games, null, now));
    assert.equal(targets.length, games.length, "Every reference in the bounded Actions manifest must resolve exactly");
  } else if (slugs[0] === "--next" || slugs[0] === "--metadata-next") {
    assert.ok(slugs.length <= 2, "Supply at most one private prior receipt");
    if (slugs[1]) {
      const bytes = readFileSync(slugs[1]);
      assert.ok(bytes.length <= maxEvidenceBytes, "Prior IGDB history exceeds the evidence budget");
      prior = JSON.parse(bytes);
      if (current) assert.ok(trustedSeeds.has(prior.sourceSha256) ||
        (/^[a-f0-9]{64}$/.test(prior.sourceSha256 ?? "") && /^[a-f0-9]{64}$/.test(prior.generation ?? "")),
      "Prior evidence has no reviewed seed or certified generation");
    }
    assert.ok(!prior || prior.published === false && Array.isArray(prior.evidence) &&
      prior.evidence.length <= 20_000 && (!withMetadata || prior.evidence.every(row => Object.hasOwn(row, "igdb"))),
      "Invalid IGDB receipt");
    ({ slugs: targets, retained } = nextIgdbPlaytimeBatch(games, prior, now));
  }
  const checked = targets.length ? await prepareIgdbPlaytime({ games, slugs: targets, clientId: process.env.TWITCH_CLIENT_ID,
    clientSecret: process.env.TWITCH_CLIENT_SECRET, withMetadata }) : [];
  const byIdentity = new Map([...(current ? prior?.evidence ?? [] : []), ...retained]
    .map(row => [row.id + ":" + row.igdbId, row]));
  for (const row of checked) byIdentity.set(row.id + ":" + row.igdbId, { ...row, checkedAt });
  const evidence = [...byIdentity.values()];
  const result = JSON.stringify({ sourceSha256: digest, ...(generation && { generation }), checkedAt, evidence, published: false });
  assert.ok(evidence.length <= 20_000 && Buffer.byteLength(result) <= maxEvidenceBytes, "IGDB evidence history exceeded its budget");
  writeFileSync(output, result, { flag: "wx", mode: 0o600 });
  console.log(JSON.stringify({ checked: checked.length, retained: evidence.length,
    withEvidence: checked.filter(row => row.state === "compare-current").length }));
}
