import assert from 'node:assert/strict';
import { test } from 'node:test';
import { migrationDigest } from '../../ops/catalogue/publication/reconcile-current-data.mjs';
import { prepareSteamScoreCorrections } from './prepare-steam-score-corrections.mjs';
import { readVercelSteamPreflight } from './vercel-steam-preflight.mjs';

const id = '10000000-0000-4000-8000-000000000001';
const excluded = Array.from({length: 7}, (_, i) => id.slice(0, -1) + (i + 2));
const env = { VERDICT_DISCOVERY_EXCLUSIONS: excluded.join(',') };
const source = { id, slug: 'example-game', title: 'Example Game', developer: 'Studio',
  steam_app_id: 1234, app_owner_count: 1, is_adult: false, is_provisional: false,
  release_date: '2024-01-01', steam_positive_count: 100, review_count: 120, steam_total_count: 130,
  igdb_rating: 80, rawg_metacritic: null, source_revision: '2026-01-02 00:00:00+00' };
const [prepared] = await prepareSteamScoreCorrections([source], {
  readIdentity: async () => ({steam_appid: 1234, name: source.title, developers: ['Studio'],
    type: 'game', release_date: { coming_soon: false }}),
  readReviews: async () => ({query_summary: {total_positive: 160, total_negative: 40, total_reviews: 200}}),
});
const observation = {...prepared, sourceRevision: source.source_revision};
const owner = {id, steam_owner: id, live_exclusions: excluded, withdrawn: false, is_refreshing: false, is_adult: false};

function fixture({claims = [owner], queue = [{game_id: id, observation}], row = source} = {}) {
  return { async begin(mode, callback) {
    assert.equal(mode, 'isolation level repeatable read read only');
    return callback((parts, ...args) => {
      const query = parts.join('?').trim();
      if (!query || query.startsWith('SET LOCAL')) return [];
      assert.match(query, /^SELECT/);
      if (query.includes('catalogue_score_maintenance.queue')) {
        assert.match(query, /status='prepared' AND lease_id IS NULL AND expires_at>statement_timestamp/);
        return queue;
      }
      if (query.includes('public.game_sources')) {
        assert.match(query, /s.source_name='steam' AND s.source_game_id=g.steam_app_id::text/);
        assert.match(query, /scoped_withdrawal w WHERE w.game_id=g.id/);
        assert.match(query, /jsonb_agg\(w.game_id ORDER BY w.game_id\)/);
        assert.deepEqual(args, [[id], JSON.stringify(excluded)]);
        return claims;
      }
      assert.match(query, /AS source_revision/);
      return [row];
    });
  }};
}

test('returns only the canonical queue digest and exact IDs from one read-only snapshot', async () => {
  assert.deepEqual(await readVercelSteamPreflight(fixture(), [id], env), {
    ids: [id], planSha256: migrationDigest([{game_id: id, observation, source}]),
  });
});

test('rejects withdrawn, refreshing, absent, mismatched and ambiguous owners', async () => {
  for (const claims of [[], [owner, owner], ...[{steam_owner: excluded[0]}, {withdrawn: true},
    {is_refreshing: true}, {is_adult: null}].map(change => [{...owner, ...change}])]) {
    await assert.rejects(readVercelSteamPreflight(fixture({claims}), [id], env), /claims|unowned/);
  }
});

test('refuses missing, additional or substituted live withdrawals even for an unrelated game', async () => {
  for (const live_exclusions of [null, excluded.slice(1), [...excluded, id], [...excluded.slice(1), id.slice(0,-1)+'9']]) {
    await assert.rejects(readVercelSteamPreflight(fixture({claims:[{...owner, live_exclusions}]}), [id], env),
      /Live Steam exclusion scope changed/);
  }
});

test('never substitutes a partial batch or accepts stale or already aligned rows', async () => {
  await assert.rejects(readVercelSteamPreflight(fixture({queue: []}), [id], env), /unavailable/);
  await assert.rejects(readVercelSteamPreflight(fixture(), [id, id], env), /exact reviewed/);
  await assert.rejects(readVercelSteamPreflight(fixture(), [excluded[0]], env), /exclusion/);
  await assert.rejects(readVercelSteamPreflight(fixture({row: {...source, app_owner_count: 2}}), [id], env), /conflicted/);
  const changed = {...observation, sourceRevision: 'older'};
  await assert.rejects(readVercelSteamPreflight(fixture({queue: [{game_id:id, observation: changed}]}), [id], env), /stale/);
  const row = {...source, review_count: source.steam_total_count};
  const aligned = {...observation, sourceRowSha256: migrationDigest(row)};
  await assert.rejects(readVercelSteamPreflight(fixture({row, queue: [{game_id:id, observation: aligned}]}), [id], env), /discrepancy/);
});
