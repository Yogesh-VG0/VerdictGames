import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { currentPublicGameColumns, projectPublicGame } from "../database/public-catalogue-projection.mjs";
import { buildDirtyD1Artifact, materializeD1Catalogue } from "./build-dirty-d1-artifact.mjs";
import { offlineCatalogueSitemap, planOfflineStaging } from "./offline-catalogue-staging.mjs";
import { assertOfflineConnection } from "./read-offline-catalogue.mjs";
import { migrationDigest } from "./reconcile-current-data.mjs";

const id = number => "00000000-0000-4000-8000-" + String(number).padStart(12, "0");
const game = (number, slug, is_adult = false) => ({
  ...Object.fromEntries(currentPublicGameColumns.map(column => [column, null])),
  id: id(number), slug, title: slug, developer: "Studio", publisher: "Publisher",
  cover_image: "/game.jpg", genres: ["Action"], platforms: ["PC"], tags: [], score: 80, is_adult,
});
const player = (number, gameNumber, recorded_at, player_count) => ({ id: id(number), game_id: id(gameNumber), recorded_at, player_count });
const stamp = "2026-11-19 00:00:00.123456+00";
const archivedObservation = player(20, 1, stamp, 123);
const archivePlayer = ({ game_id, recorded_at, player_count }) => ({ game_id, recorded_at, player_count });
const archive = {
  schemaVersion: 1,
  games: [game(1, "old-slug"), game(2, "hidden"), game(3, "removed")].map(projectPublicGame),
  players: [archivedObservation, player(21, 3, stamp, 10)].map(archivePlayer),
};

function fixture() {
  const first = {
    schemaVersion: 1, kind: "frozen-public-catalogue",
    source: { commit: "a".repeat(40), freezeReceiptSha256: "b".repeat(64), readId: id(31),
      readStartedAt: "2026-12-01T00:00:00Z", readCompletedAt: "2026-12-01T00:01:00Z" },
    games: [game(2, "hidden", true), game(1, "new-slug"), game(4, "new-game")],
    players: [
      player(22, 1, "2026-11-19T05:30:00.123456+05:30", 123),
      player(23, 1, "2026-11-19T00:00:00.123457Z", 124),
      player(24, 2, stamp, 101),
    ],
    aliases: [{ id: id(1), slug: "old-slug" }, { id: id(2), slug: "hidden-alias" }],
    mobile: [{ game_id: id(1), store: "google_play", is_verified: true }],
  };
  const second = structuredClone(first);
  second.source = { ...second.source, readId: id(32),
    readStartedAt: "2026-12-01T00:02:00Z", readCompletedAt: "2026-12-01T00:03:00Z" };
  second.games.reverse();
  second.players.reverse();
  return { first, second };
}

test("offline comparison preserves identity, finds real deltas and excludes withdrawn public data", () => {
  const { first, second } = fixture();
  const staged = planOfflineStaging(archive, first, second);
  assert.deepEqual(staged.manifest.delta, {
    addedGames: 1, archivedGamesMissingFromSource: 1, archivedGamesNowHidden: 1,
    renamedGames: 1, gamesChangedOnSharedArchiveFields: 1, observations: { currentOnly: 1, archiveOnly: 1 },
  });
  assert.deepEqual(staged.projection.games.map(row => row.id), [id(1), id(4)]);
  assert.deepEqual(staged.aliases, [{ id: id(1), slug: "old-slug" }]);
  assert.deepEqual(staged.observationIdentities.map(row => row.id), [id(22), id(23)]);
  assert.deepEqual(staged.projection.players.map(row => row.recorded_at),
    ["2026-11-19T00:00:00.123456Z", "2026-11-19T00:00:00.123457Z"]);
  assert.deepEqual(staged.withdrawalCandidates, { removed: [id(3)], hidden: [id(2)], denied: [id(2)],
    retiredArchivedSlugs: ["hidden", "removed"] });
});

test("offline staging rejects replay drift and re-use of the same read identity", () => {
  const { first, second } = fixture();
  second.players[1].player_count++;
  assert.throws(() => planOfflineStaging(archive, first, second), /readback differs/);
  second.source.readId = first.source.readId;
  assert.throws(() => planOfflineStaging(archive, first, second), /Independent snapshot read required/);
});

test("unexpected private columns, orphan observations and occupied aliases fail closed", () => {
  const { first, second } = fixture();
  first.games[0].owner_id = id(90);
  assert.throws(() => planOfflineStaging(archive, first, second), /Unexpected or missing fields/);
  delete first.games[0].owner_id;
  first.players[0].game_id = id(90);
  assert.throws(() => planOfflineStaging(archive, first, second), /Orphaned source observation/);
  first.players[0].game_id = id(1);
  first.aliases[0].slug = "new-game";
  assert.throws(() => planOfflineStaging(archive, first, second), /occupied alias/);
});

test("timestamp formatting does not inflate metadata differences and historical slug ownership is stable", () => {
  const { first, second } = fixture();
  first.games.find(row => row.id === id(1)).created_at = "2026-11-19T00:00:00.123456+00:00";
  second.games.find(row => row.id === id(1)).created_at = "2026-11-19T00:00:00.123456+00:00";
  const old = structuredClone(archive);
  old.games[0].created_at = "2026-11-19 00:00:00.123456+00";
  old.games[0].slug = "new-slug";
  old.games[0].title = "new-slug";
  assert.equal(planOfflineStaging(old, first, second).manifest.delta.gamesChangedOnSharedArchiveFields, 0);
  for (const input of [first, second]) {
    input.games.find(row => row.id === id(4)).slug = "removed";
  }
  assert.throws(() => planOfflineStaging(archive, first, second), /historical slug changed UUID ownership/);
});

test("local D1 artifact shares serving schema without issuing a dirty publication receipt", () => {
  const { first, second } = fixture();
  const staged = planOfflineStaging(archive, first, second);
  const db = new DatabaseSync(":memory:");
  const dirty = new DatabaseSync(":memory:");
  try {
    const receipt = materializeD1Catalogue(db, staged.projection);
    assert.match(receipt.visibleIdentitySha256, /^[0-9a-f]{64}$/);
    assert.equal(db.prepare("SELECT count(*) AS count FROM search_source").get().count, 2);
    assert.equal(db.prepare("SELECT count(*) AS count FROM sqlite_master WHERE name = 'dirty_publication_receipt'").get().count, 0);
    const dirtyProjection = { ...staged.projection, before: "100" };
    const live = buildDirtyD1Artifact(dirty, dirtyProjection, migrationDigest(dirtyProjection));
    assert.equal(live.before, "100");
    assert.equal(live.visibleIdentitySha256, receipt.visibleIdentitySha256);
    assert.deepEqual(JSON.parse(dirty.prepare("SELECT receipt FROM dirty_publication_receipt").get().receipt), live);
  } finally {
    db.close();
    dirty.close();
  }
});

test("catalogue sitemap has canonical game and developer URLs and excludes aliases and withdrawals", () => {
  const { first, second } = fixture();
  const staged = planOfflineStaging(archive, first, second);
  const xml = offlineCatalogueSitemap(staged.projection.games, "https://www.verdict.games");
  assert.match(xml, /<loc>https:\/\/www.verdict\.games\/game\/new-slug<\/loc>/);
  assert.match(xml, /<loc>https:\/\/www.verdict\.games\/developers\/studio<\/loc>/);
  assert.doesNotMatch(xml, /old-slug|hidden|removed/);
});

test("restore adapter accepts only an explicit loopback PostgreSQL address", () => {
  assert.equal(assertOfflineConnection("postgres://localhost@[::1]:5444/postgres").hostname, "[::1]");
  assert.throws(() => assertOfflineConnection("postgres://host.example/postgres"), /loopback PostgreSQL/);
  assert.throws(() => assertOfflineConnection("postgres://127.0.0.1/db?host=host.example"), /loopback PostgreSQL/);
});
