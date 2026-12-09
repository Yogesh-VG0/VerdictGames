import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { currentPublicGameColumns, projectCurrentPublicGame, projectPublicGame } from "../database/public-catalogue-projection.mjs";
import { serializeSitemap } from "../../../src/lib/seo/sitemap.ts";
import { materializeD1Catalogue } from "./build-dirty-d1-artifact.mjs";
import { migrationDigest } from "./reconcile-current-data.mjs";
import { createIdentityInventory, expectedCatalogue } from "./visibility-export.mjs";

const archiveSha256 = "8986bf82e07710fca8dbe759689f6f502d73303c7f8722fb2db6dd5754e37e59";
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const slug = /^[a-z0-9-]{1,100}$/;
const sha = /^[a-f0-9]{64}$/;
const explicitTimestamp = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?(Z|[+-]\d{2}(?::?\d{2})?)$/;
const gameTimestampFields = new Set(["created_at", "updated_at", "players_updated_at"]);
const maxInputBytes = 128 * 1024 ** 2;
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const lex = (a, b) => a < b ? -1 : a > b ? 1 : 0;

function record(row, fields) {
  assert.ok(row && typeof row === "object" && !Array.isArray(row), "Expected an object");
  assert.deepEqual(Object.keys(row).sort(), [...fields].sort(), "Unexpected or missing fields");
}

function uniqueBy(rows, key, label) {
  assert.ok(Array.isArray(rows), "Expected " + label);
  const index = new Map(rows.map(row => [key(row), row]));
  assert.equal(index.size, rows.length, "Duplicate " + label);
  return index;
}

// Use a UTC join key while retaining all six PostgreSQL fractional digits.
function observationTime(value) {
  const parts = explicitTimestamp.exec(value);
  assert.ok(parts, "Expected an explicit timezone on a player observation");
  const [, date, time, fraction, zone] = parts;
  const utc = new Date(date + "T" + time + (zone.length === 3 ? zone + ":00" : zone));
  assert.ok(Number.isFinite(utc.getTime()), "Invalid player observation time");
  return utc.toISOString().slice(0, -5) + "." + (fraction ?? "").padEnd(6, "0") + "Z";
}

function observation(row, fields) {
  record(row, fields);
  assert.ok(uuid.test(row.game_id) && Number.isSafeInteger(row.player_count) && row.player_count >= 0,
    "Invalid player observation");
  return { game_id: row.game_id, recorded_at: observationTime(row.recorded_at), player_count: row.player_count };
}

function observationKey(row) {
  return JSON.stringify([row.game_id, row.recorded_at, row.player_count]);
}

function comparableGame(row, fields) {
  return Object.fromEntries(fields.map(key =>
    [key, gameTimestampFields.has(key) && explicitTimestamp.test(row[key]) ? observationTime(row[key]) : row[key]]));
}

function inventoryArchive(input) {
  record(input, ["schemaVersion", "games", "players"]);
  assert.equal(input.schemaVersion, 1);
  const games = uniqueBy(input.games, row => {
    assert.ok(uuid.test(row.id) && slug.test(row.slug), "Invalid archived game identity");
    const projected = projectPublicGame(row);
    assert.ok(projected && migrationDigest(projected) === migrationDigest(row), "Archive row exceeds the public projection");
    return row.id;
  }, "archived game UUID");
  uniqueBy(input.games, row => row.slug, "archived canonical slug");
  const players = input.players.map(row => observation(row, ["game_id", "recorded_at", "player_count"]));
  assert.ok(players.every(row => games.has(row.game_id)), "Archive observation has no game");
  return { games, players };
}

function inventoryFrozen(input) {
  record(input, ["schemaVersion", "kind", "source", "games", "players", "aliases", "mobile"]);
  assert.equal(input.schemaVersion, 1);
  assert.equal(input.kind, "frozen-public-catalogue");
  const sourceFields = ["commit", "freezeReceiptSha256", "readId", "readStartedAt", "readCompletedAt"];
  record(input.source, sourceFields);
  const source = input.source;
  const started = Date.parse(source.readStartedAt);
  const completed = Date.parse(source.readCompletedAt);
  assert.ok(/^[a-f0-9]{40}$/.test(source.commit) && sha.test(source.freezeReceiptSha256) &&
    uuid.test(source.readId) && Number.isFinite(started) && Number.isFinite(completed) && completed >= started,
  "Invalid source provenance");

  const all = uniqueBy(input.games, row => {
    record(row, currentPublicGameColumns);
    assert.ok(uuid.test(row.id) && slug.test(row.slug) && [true, false, null].includes(row.is_adult),
      "Invalid current game identity or visibility field");
    return row.id;
  }, "current game UUID");
  const slugs = uniqueBy(input.games, row => row.slug, "current canonical slug");
  const games = new Map([...all].flatMap(([id, row]) => {
    const projected = projectCurrentPublicGame(row);
    return projected ? [[id, projected]] : [];
  }).sort(([left], [right]) => lex(left, right)));
  assert.ok(games.size > 0, "Refuse an empty visible catalogue");

  const rawPlayers = uniqueBy(input.players, row => {
    assert.ok(uuid.test(row.id), "Missing source observation UUID");
    return row.id;
  }, "source observation UUID");
  const players = [];
  const observationIdentities = [];
  for (const [id, raw] of rawPlayers) {
    const row = observation(raw, ["id", "game_id", "recorded_at", "player_count"]);
    assert.ok(all.has(row.game_id), "Orphaned source observation");
    if (!games.has(row.game_id)) continue;
    players.push(row);
    observationIdentities.push({ id, ...row });
  }
  players.sort((left, right) => lex(observationKey(left), observationKey(right)));
  observationIdentities.sort((left, right) => lex(left.id, right.id));

  const aliases = [...uniqueBy(input.aliases, row => {
    record(row, ["slug", "id"]);
    assert.ok(slug.test(row.slug) && all.has(row.id) && !slugs.has(row.slug), "Invalid or occupied alias");
    return row.slug;
  }, "alias slug")].sort(([left], [right]) => lex(left, right));
  const mobile = [...uniqueBy(input.mobile, row => {
    record(row, ["game_id", "store", "is_verified"]);
    assert.ok(all.has(row.game_id) && ["google_play", "app_store"].includes(row.store) && row.is_verified === true,
      "Invalid verified store listing");
    return row.game_id + "/" + row.store;
  }, "verified store listing")].sort(([left], [right]) => lex(left, right));

  const payload = {
    seen: [...all.keys()].sort(),
    denied: [...all.keys()].filter(id => !games.has(id)).sort(),
    games: [...games.values()],
    players,
    observationIdentities,
    aliases: aliases.map(([, row]) => row).filter(row => games.has(row.id)),
    mobile: mobile.map(([, row]) => row).filter(row => games.has(row.game_id)),
  };
  return { source, payload };
}

function observationDifference(archived, current) {
  const remaining = new Map();
  for (const row of archived) {
    const key = observationKey(row);
    remaining.set(key, (remaining.get(key) ?? 0) + 1);
  }
  let currentOnly = 0;
  for (const row of current) {
    const key = observationKey(row);
    const count = remaining.get(key) ?? 0;
    if (count > 0) remaining.set(key, count - 1);
    else currentOnly++;
  }
  return { currentOnly, archiveOnly: [...remaining.values()].reduce((sum, count) => sum + count, 0) };
}

export function verifyFrozenReadbacks(firstInput, secondInput) {
  const first = inventoryFrozen(firstInput);
  const second = inventoryFrozen(secondInput);
  assert.equal(first.source.commit, second.source.commit, "Source commit changed");
  assert.equal(first.source.freezeReceiptSha256, second.source.freezeReceiptSha256, "Source freeze evidence changed");
  assert.notEqual(first.source.readId, second.source.readId, "Independent snapshot read required");
  assert.ok(Date.parse(second.source.readStartedAt) >= Date.parse(first.source.readCompletedAt),
    "The two reads must be separate and sequential");
  const sourceDigest = migrationDigest(first.payload);
  assert.equal(migrationDigest(second.payload), sourceDigest, "Frozen-source readback differs");
  return { sourceProof: [first.source, second.source], sourceDigest, payload: first.payload };
}

export function planOfflineStaging(archiveInput, firstInput, secondInput) {
  const archive = inventoryArchive(archiveInput);
  const { sourceProof, sourceDigest, payload } = verifyFrozenReadbacks(firstInput, secondInput);
  const { games, players, aliases, mobile, seen, denied, observationIdentities } = payload;
  const current = new Map(games.map(row => [row.id, row]));
  const currentSlugOwners = new Map([...games, ...aliases].map(row => [row.slug, row.id]));
  for (const old of archive.games.values()) {
    const owner = currentSlugOwners.get(old.slug);
    assert.ok(owner === undefined || owner === old.id, "A historical slug changed UUID ownership");
  }
  const missing = new Set([...archive.games.keys()].filter(id => !current.has(id)));
  const sourceIds = new Set(seen);
  const removed = [...missing].filter(id => !sourceIds.has(id)).sort();
  const hidden = [...missing].filter(id => sourceIds.has(id)).sort();
  const renamed = games.filter(row => archive.games.has(row.id) && archive.games.get(row.id).slug !== row.slug);
  const metadataChanged = games.filter(row => {
    const old = archive.games.get(row.id);
    if (!old) return false;
    const shared = Object.keys(old);
    return migrationDigest(comparableGame(row, shared)) !== migrationDigest(comparableGame(old, shared));
  });
  const observations = observationDifference(archive.players, players);
  const projection = { games, players, mobile };
  return {
    manifest: {
      kind: "offline-catalogue-staging-v1",
      sourceProof,
      sourceDigest,
      projectionSha256: migrationDigest(projection),
      aliasesSha256: migrationDigest(aliases),
      observationIdentitySha256: migrationDigest(observationIdentities),
      visibleGames: games.length,
      visibleObservations: players.length,
      verifiedStoreListings: mobile.length,
      aliasCount: aliases.length,
      delta: {
        addedGames: games.filter(row => !archive.games.has(row.id)).length,
        archivedGamesMissingFromSource: removed.length,
        archivedGamesNowHidden: hidden.length,
        renamedGames: renamed.length,
        gamesChangedOnSharedArchiveFields: metadataChanged.length,
        observations,
      },
    },
    projection,
    aliases,
    observationIdentities,
    withdrawalCandidates: { removed, hidden, denied,
      retiredArchivedSlugs: [...archive.games.values()].filter(row => !currentSlugOwners.has(row.slug)).map(row => row.slug).sort() },
  };
}

function readBounded(path) {
  const info = statSync(path);
  assert.ok(info.isFile() && info.size <= maxInputBytes, "Input exceeds the offline file budget");
  return readFileSync(path);
}

export function offlineCatalogueSitemap(games, origin) {
  const url = new URL(origin);
  assert.ok(url.protocol === "https:" && url.origin === origin, "Expected a canonical HTTPS origin");
  const paths = expectedCatalogue(createIdentityInventory(games), []);
  return serializeSitemap(paths.map(path => ({ url: origin + path })));
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [archivePath, firstPath, secondPath, origin, destination] = process.argv.slice(2);
  assert.ok(destination, "Supply the historical projection, two frozen reads, HTTPS origin and a new local output directory");
  const archiveBytes = readBounded(archivePath);
  assert.equal(sha256(archiveBytes), archiveSha256, "Historical R4 projection differs from the verified archive");
  const stage = planOfflineStaging(JSON.parse(archiveBytes), JSON.parse(readBounded(firstPath)), JSON.parse(readBounded(secondPath)));
  const sitemap = offlineCatalogueSitemap(stage.projection.games, origin);
  const catalogueSitemapSha256 = sha256(sitemap);
  mkdirSync(destination);
  const db = new DatabaseSync(join(destination, "catalogue.sqlite"));
  let local;
  try { local = materializeD1Catalogue(db, stage.projection); }
  finally { db.close(); }
  for (const [name, data] of Object.entries({
    "public-projection": stage.projection,
    aliases: stage.aliases,
    "observation-identities": stage.observationIdentities,
    "withdrawal-review": stage.withdrawalCandidates,
    "staging-manifest": { ...stage.manifest, archiveSha256, catalogueSitemapSha256, ...local },
  })) {
    writeFileSync(join(destination, name + ".json"), JSON.stringify(data), { flag: "wx", mode: 0o600 });
  }
  writeFileSync(join(destination, "sitemap-catalogue.xml"), sitemap, { flag: "wx", mode: 0o600 });
  console.log(JSON.stringify({ ...stage.manifest, archiveSha256, catalogueSitemapSha256, ...local }));
}
