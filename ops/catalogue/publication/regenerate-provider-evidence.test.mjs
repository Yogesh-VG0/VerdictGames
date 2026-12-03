import assert from "node:assert/strict";
import { test } from "node:test";
import { collectRegenerationEvidence } from "./regenerate-provider-evidence.mjs";

test("looks up only exact provider IDs and preserves failure and provisional release evidence", async () => {
  const rows = [
    { id: "a", slug: "a", rawg_id: 1, igdb_id: 1 }, { id: "b", slug: "b", rawg_id: 2, igdb_id: 2 },
    { id: "c", slug: "c", rawg_id: 3, igdb_id: 2 }, { id: "d", slug: "d", rawg_id: 3, igdb_id: 4 },
  ];
  const rawgCalls = [];
  let igdbSlugs;
  const evidence = await collectRegenerationEvidence(rows, {
    env: { RAWG_API_KEY: "fixture", TWITCH_CLIENT_ID: "fixture", TWITCH_CLIENT_SECRET: "fixture" },
    clock: () => 0,
    rawg: async path => {
      rawgCalls.push(path);
      return { id: 1, tba: true, released: null, rating: 0, ratings_count: 0, metacritic: null };
    },
    igdb: async ({ slugs }) => {
      igdbSlugs = slugs;
      throw new Error("Provider unavailable");
    },
  });
  assert.deepEqual(rawgCalls, ["/games/1", "/games/2"]);
  assert.deepEqual(igdbSlugs, ["a", "d"]);
  assert.equal(evidence.rawgCandidates, 2);
  assert.deepEqual(evidence.rawg, [{ id: "a", rawgId: 1, observedAt: "1970-01-01T00:00:00.000Z",
    released: null, tba: true, rating: 0, ratingCount: 0, metacritic: null }]);
  assert.deepEqual(evidence.igdb, []);
});
