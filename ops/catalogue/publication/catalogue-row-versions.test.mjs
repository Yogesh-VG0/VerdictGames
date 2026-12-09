import assert from "node:assert/strict";
import test from "node:test";
import { currentPublicGameColumns } from "../database/public-catalogue-projection.mjs";
import { buildDirtyD1Artifact } from "./build-dirty-d1-artifact.mjs";
import { stageVersionedCatalogue } from "./capture-versioned-catalogue.mjs";
import { indexCatalogueBaseline, mayReuseCatalogueVersion, reconstructCataloguePage } from "./catalogue-row-versions.mjs";
import { migrationDigest } from "./reconcile-current-data.mjs";
import { DatabaseSync } from "node:sqlite";

const gameId = number => "00000000-0000-4000-8000-" + String(number).padStart(12, "0");
const bind = (xmin, xmax, identity = "a") => ({ xmin: String(xmin), xmax: String(xmax), identitySha256: identity.repeat(64) });
const tok = (id, version, tuple = 1) => ({ id: gameId(id), relation: "51", tuple: "(0," + tuple + ")", version: String(version) });
const row = (id, version, title) => ({ ...tok(id, version), payload: { id: gameId(id), title } });

test("rejects low-XID collisions and stale or reversed transaction horizons", () => {
  const x = 2 ** 32;
  const version = tok(1, 6);
  assert.equal(mayReuseCatalogueVersion(version, version, bind(x + 4, x + 5), bind(x + 7, x + 10)), false);
  assert.equal(mayReuseCatalogueVersion(version, version, bind(x - 4, x - 2), bind(x + 7, x + 10)), false);
  assert.equal(mayReuseCatalogueVersion(version, version, bind(x + 7, x + 8), bind(x + 9, x + 10)), true);
  assert.throws(() => mayReuseCatalogueVersion(version, version, bind(5, 10), bind(20, x + 10)), /horizon/);
  assert.throws(() => mayReuseCatalogueVersion(version, version, bind(100, 105), bind(80, 99)), /horizon/);
});

test("reconstructs a closing census with inserts, deletes and updates", async () => {
  const binding = bind(20, 30);
  const closing = bind(32, 36);
  const baseline = indexCatalogueBaseline("games", [
    { dataset: "games", cursor: null, binding, rows: [row(1, 9, "stable"), row(2, 9, "deleted"), row(3, 15, "old")] },
  ], closing);
  const tokens = [tok(1, 9), tok(3, 31), tok(4, 32)];
  const observed = await reconstructCataloguePage("games", baseline, closing, tokens, async ids => {
    assert.deepEqual(ids, [gameId(3), gameId(4)]);
    return [row(3, 31, "updated"), row(4, 32, "inserted")];
  });
  assert.deepEqual(observed.map(item => item.title), ["stable", "updated", "inserted"]);
  await assert.rejects(reconstructCataloguePage("games", baseline, closing, tokens, async () => [
    row(3, 31, "updated"), row(4, 33, "future"),
  ]), /outside the closing snapshot/);
});

test("rejects a source rewrite or incomplete baseline instead of treating unexplored rows as absent", () => {
  const binding = bind(20, 30);
  const pages = [{ dataset: "games", cursor: null, binding, rows: [row(1, 9, "stable")] }];
  assert.throws(() => indexCatalogueBaseline("games", pages, bind(32, 36, "b")), /binding/);
  assert.throws(() => indexCatalogueBaseline("games", [], bind(32, 36)), /incomplete/);
  assert.throws(() => indexCatalogueBaseline("games", [...pages, ...pages], bind(32, 36)), /sequence/);
});

test("binds the protected D1 receipt to closing visibility, zero observations and exact source evidence", () => {
  const game = (n, is_adult) => ({ ...Object.fromEntries(currentPublicGameColumns.map(column => [column, null])),
    id: gameId(n), slug: "game-" + n, title: "Game " + n, developer: "", publisher: "",
    score: 0, tags: [], genres: [], platforms: [], is_adult });
  const projectRef = "vjzsvnaswronkctazarn";
  const commit = "1".repeat(40);
  const seal = Date.parse("2026-12-09T15:00:00Z");
  const freeze = { kind: "offline-public-writer-freeze-v1", projectRef, commit,
    verifiedAt: new Date(seal - 30_000).toISOString(), expiresAt: new Date(seal + 30_000).toISOString(),
    controlsReceiptSha256: "4".repeat(64), ingressClosed: true, directApiWritesDenied: true,
    scheduledWritersStopped: true, restorePathVerified: true,
    diskIo: { observedAt: new Date(seal - 30_000).toISOString(), balance: 50 } };
  const lease = { kind: "offline-frozen-snapshot-v1", projectRef, commit, freezeReceiptSha256: "5".repeat(64),
    holderPid: 123, holderId: gameId(25), snapshot: "aaaaaaaa-00000000-1", expiresAt: freeze.expiresAt };
  const read = (n, startedAt, endedAt) => ({ readId: gameId(n), commit,
    freezeReceiptSha256: lease.freezeReceiptSha256, readStartedAt: new Date(seal - startedAt).toISOString(),
    readCompletedAt: new Date(seal - endedAt).toISOString() });
  const receipt = { sealedAt: seal, closing: bind(100, 101), first: read(81, 28_000, 20_000),
    second: read(82, 15_000, 8_000), data: { games: [game(1, false), game(2, true)],
      players: [
        { id: gameId(31), game_id: gameId(1), recorded_at: "2026-12-08T14:01:00Z", player_count: 0 },
        { id: gameId(32), game_id: gameId(2), recorded_at: "2026-12-08T14:01:00Z", player_count: 10 },
      ], mobile: [], aliases: [{ id: gameId(2), slug: "hidden-alias" }] } };
  const staged = stageVersionedCatalogue(receipt, { commit }, lease, freeze);
  assert.equal(staged.source.projectionSha256, migrationDigest(staged.projection));
  assert.deepEqual(staged.projection.games.map(game => game.id), [gameId(1)]);
  assert.deepEqual(staged.projection.players.map(row => row.player_count), [0]);
  assert.deepEqual(staged.verified.payload.aliases, []);
  const d1 = new DatabaseSync(":memory:");
  try {
    const evidence = buildDirtyD1Artifact(d1, staged.projection, staged.source.projectionSha256);
    assert.equal(evidence.before, "101");
    assert.equal(evidence.projectionDigest, staged.source.projectionSha256);
  } finally { d1.close(); }
  assert.throws(() => stageVersionedCatalogue({ ...receipt, second: receipt.first }, { commit }, lease, freeze), /Independent/);
});
