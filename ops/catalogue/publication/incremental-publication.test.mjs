import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { catalogueRows } from "../database/catalogue-d1.mjs";
import { compileSourceSearch, createSearchSource, searchSourceInsert, searchSourceSchema } from "../database/search-source-index.mjs";
import { planCatalogueIndexDelta } from "./plan-index-delta.mjs";
import { migrationDigest } from "./reconcile-current-data.mjs";
import { reconcilePlayerHistory, verifyPlayerHistoryHandoff } from "./reconcile-player-history.mjs";

const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const game = (n, score) => ({ id: uuid(n), slug: `arcade-${n}`, title: `Arcade ${n}`, developer: "Arcade studio",
  publisher: "Publisher", cover_image: "yes", platforms: ["PC"], genres: ["Action"], tags: [], release_date: "2026-01-01",
  monetization: "Paid", verdict_score: score, score, confidence: 1, current_players: 0 });

test("sparse Search and Browse preserve exact ordering and avoid unchanged token and facet writes", t => {
  const original = [game(1, 100), game(2, 70), game(3, 50)];
  const previousRanks = original.map(({ id }, i) => [id, (i + 1) * 10]);
  const mobile = [];
  const order = (games, search) => search.source.map(([rank, json]) => {
    const game = games.find(row => row.id === JSON.parse(json).id);
    return [rank, game.id, game.current_players];
  });
  const previous = { catalogue: [...catalogueRows(original, previousRanks)], search: createSearchSource(original, mobile, previousRanks) };
  previous.browseOrder = order(original, previous.search);
  const games = [original[0], { ...original[1], current_players: 12 }, original[2], game(4, 90)];
  const { search, catalogue, changes } = planCatalogueIndexDelta({ previous, games, mobile,
    expectedPriorIndexSha256: migrationDigest(previous), expectedProjectionSha256: migrationDigest({ games, mobile }), buildBrowseOrder: order });
  assert.deepEqual(catalogue.map(row => [row.game[0], row.game[6]]), [[uuid(1), 10], [uuid(4), 11], [uuid(2), 20], [uuid(3), 30]]);
  assert.equal(changes.evidence.update.length, 1);
  assert.equal(changes.fts.remove.length, 0);
  assert.equal(changes.fts.put.length, 1);
  assert.equal(changes.browseFacets.remove.length, 0);
  assert.equal(changes.browseFacets.put.length, catalogue[1].facets.length);
  assert.equal(changes.browseOrder.update.length, 1);
  assert.throws(() => planCatalogueIndexDelta({ previous, games, mobile, expectedPriorIndexSha256: migrationDigest(previous),
    expectedProjectionSha256: migrationDigest({ games, mobile }), buildBrowseOrder: () => [] }), /same catalogue generation/);
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  for (const statement of searchSourceSchema) db.exec(statement);
  for (const [key, statement] of Object.entries(searchSourceInsert)) {
    const insert = db.prepare(statement);
    for (const row of search[key]) insert.run(...row);
  }
  const compiled = compileSourceSearch({ query: "arcade", platform: "All", monetization: "All" });
  const ids = JSON.parse(db.prepare(compiled.sql).get(...compiled.params).evidence).map(row => row.id);
  assert.deepEqual(ids, createSearchSource(games, mobile).source.map(([,row]) => JSON.parse(row).id));
});

test("history reconciliation retains archive representation, exact microseconds and measured zeros", () => {
  const first = { id: uuid(2), game_id: uuid(21), recorded_at: "2026-11-18 10:11:12.123456+00", player_count: 0 };
  const denied = { id: uuid(3), game_id: uuid(22), recorded_at: "2026-11-18T10:11:12Z", player_count: 1 };
  const extra = { id: uuid(4), game_id: first.game_id, recorded_at: "2026-11-19T10:11:12.123457Z", player_count: 3 };
  const archive = { rows: [first, denied] };
  const newer = { authoritySha256: "a".repeat(64), revalidation: "current-source", cutoff: "2026-11-19T12:00:00Z", complete: true,
    rows: [{ ...first, recorded_at: "2026-11-18T10:11:12.123456Z" }, extra] };
  const visibility = { ids: [first.game_id] };
  const expected = { archiveSha256: migrationDigest(archive), newerSha256: migrationDigest(newer), visibilitySha256: migrationDigest(visibility),
    authoritySha256: newer.authoritySha256, cutoff: newer.cutoff, eligibleCount: 2 };
  const plan = reconcilePlayerHistory({ archive, newer, visibility, expected });
  assert.equal(plan.overlap, 1);
  assert.equal(plan.verifiedZeros, 1);
  assert.deepEqual(plan.visible, [first, extra]);
  assert.deepEqual(plan.missing, [extra]);
  assert.equal(plan.protectedNonpublic, 1);
  const receipt = { historySha256: plan.historySha256, eligibleCount: 2, cutoff: plan.newestCutoff };
  assert.throws(() => verifyPlayerHistoryHandoff(plan, receipt, { incumbentPaused: false }), /exclusive writer/);
  assert.ok(verifyPlayerHistoryHandoff(plan, receipt, { incumbentPaused: true, replacementDisabled: true,
    lastIncumbentObservationAt: plan.lastObservationAt, rollbackPreservesRows: true }));
  const conflicting = { ...newer, rows: [{ ...newer.rows[0], recorded_at: "2026-11-18T10:11:12.123455Z" }] };
  assert.throws(() => reconcilePlayerHistory({ archive, newer: conflicting, visibility,
    expected: { ...expected, newerSha256: migrationDigest(conflicting) } }), /Conflicting authoritative observation UUID/);
});
