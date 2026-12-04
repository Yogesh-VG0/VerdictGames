import assert from "node:assert/strict";
import { test } from "node:test";
import { collectRegenerationEvidence } from "./regenerate-provider-evidence.mjs";
import { prepareIgdbRatings } from '../../igdb-evidence/collector.mjs';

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

test('uses one bounded IGDB games request for a rating shard and leaves RAWG idle between its slots', async () => {
  const games = Array.from({ length: 135 }, (_, index) => ({ id: `identity-${index}`, slug: `game-${index}`, igdb_id: index + 1 }));
  const requested = [];
  const result = await collectRegenerationEvidence(games, {
    env: { RAWG_API_KEY: 'fixture', TWITCH_CLIENT_ID: 'fixture', TWITCH_CLIENT_SECRET: 'fixture' },
    includeRawg: false, ratingCoverage: true,
    rawg: async () => assert.fail('The slot has no RAWG request provision'),
    igdb: async () => assert.fail('The hourly shard should only use the ratings projection'),
    igdbRatings: args => prepareIgdbRatings({ ...args, request: async (url, request) => {
      requested.push(url);
      if (url === 'https://id.twitch.tv/oauth2/token') return Response.json({ access_token: 'fixture' });
      assert.match(request.body, /limit 136;/);
      return Response.json([{ id: 101, aggregated_rating: 88.5, aggregated_rating_count: 13 }]);
    } }),
  });
  assert.deepEqual(requested, ['https://id.twitch.tv/oauth2/token', 'https://api.igdb.com/v4/games']);
  assert.equal(result.rawgCandidates, 0);
  assert.equal(result.igdbCandidates, 135);
  assert.deepEqual(result.igdb, [{ id: 'identity-100', slug: 'game-100', igdbId: 101,
    igdb: { aggregatedRating: 88.5, aggregatedRatingCount: 13 } }]);
});

test('collects artwork evidence without an extra request only for the exact allowed RAWG edition', async () => {
  const artwork = 'https://media.rawg.io/media/games/123/valid.webp';
  const match = { id: 1, slug: 'exact-edition', background_image: artwork, released: '2026-12-03', tba: false };
  const differentEdition = { ...match, id: 2, slug: 'different-edition' };
  const rows = [{ id: 'a', slug: 'exact-edition', rawg_id: 1 }, { id: 'b', slug: 'original-edition', rawg_id: 2 }];
  const calls = [];
  const evidence = await collectRegenerationEvidence(rows, { env: { RAWG_API_KEY: 'fixture' }, rawg: async path => {
    calls.push(path);
    return path === '/games/1' ? match : differentEdition;
  } });
  assert.deepEqual(calls, ['/games/1', '/games/2']);
  assert.equal(evidence.rawg[0].headerImage, artwork);
  assert.equal(evidence.rawg[0].slug, rows[0].slug);
  assert.equal(evidence.rawg[1].headerImage, undefined);
  assert.equal(evidence.rawg[1].slug, undefined);
});
