import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import postgres from 'postgres';
import { collectSteamScoreCorrections, readSteamCorrectionSource, readSteamScoreCorrectionProgress, seedSteamScoreCorrections } from './steam-score-correction-queue.mjs';
import { prepareSteamScoreCorrections, verifyPreparedSteamCorrection } from './prepare-steam-score-corrections.mjs';

const url = new URL(process.env.VERDICT_STEAM_QUEUE_TEST_URL ?? '');
assert.ok(url.hostname === '127.0.0.1' && url.pathname === '/verdict_score_queue_fixture',
  'Use a disposable loopback database named verdict_score_queue_fixture');
const sql = postgres(url.toString(), { max: 3, prepare: false });
try {
  await sql.unsafe(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE TABLE public.games (
      id uuid PRIMARY KEY, slug text, title text, developer text, steam_app_id integer,
      release_date date, release_status text, is_adult boolean, is_provisional boolean, manual_score real,
      steam_positive_count integer, steam_total_count integer, review_count integer,
      igdb_rating real, rawg_metacritic real, score integer, verdict_score integer, user_score integer,
      community_score integer, critic_score integer, confidence real, score_source text, updated_at timestamptz
    );
    INSERT INTO public.games
    SELECT (lpad(to_hex(n),8,'0')||'-0000-4000-8000-000000000001')::uuid,
      'fixture-'||n, 'Fixture '||n, 'Example Studio', n, '2025-01-01', 'released', false, false, NULL,
      75, CASE WHEN n IN (1,2,3,4,130) THEN 120 ELSE 100 END, 100,
      80, NULL, 72, 72, 75, 70, 80, 0.5, 'steam', now()
    FROM generate_series(1,131) n;
    CREATE INDEX games_steam_id ON public.games(steam_app_id);
  `).simple();
  await sql.unsafe(readFileSync(new URL('../../supabase/migrations/20261207161000_steam_score_correction_queue.sql', import.meta.url), 'utf8')).simple();
  assert.deepEqual(await seedSteamScoreCorrections(sql), { scanned: 128, queued: 4 });
  assert.deepEqual(await seedSteamScoreCorrections(sql), { scanned: 3, queued: 1 });
  assert.deepEqual(await seedSteamScoreCorrections(sql), { scanned: 0, queued: 0 });
  const [{ exposed }] = await sql`SELECT has_schema_privilege('anon','catalogue_score_maintenance','USAGE') AS exposed`;
  assert.equal(exposed, false);

  const fetched = [];
  const allowed = async ([row]) => {
    fetched.push(row.steam_app_id);
    if (row.steam_app_id === 2) return [{ status: 'identity-conflicted' }];
    if (row.steam_app_id === 1) return [{ status: 'unavailable' }];
    return prepareSteamScoreCorrections([row], {
      readIdentity: async app => {
        if (app === 3) await sql`UPDATE games SET steam_app_id=333, updated_at=now() WHERE id=${row.id}`;
        return { steam_appid: app, name: row.title, developers: [row.developer], type: 'game', release_date: { coming_soon: false } };
      },
      readReviews: async () => ({ query_summary: { total_positive: 85, total_negative: 15, total_reviews: 100 } }),
    });
  };
  assert.equal((await collectSteamScoreCorrections(sql, { hasCapacity: () => false })).scanned, 0);
  assert.equal((await collectSteamScoreCorrections(sql, { hasCapacity: () => true, prepare: allowed })).unavailable, 1);
  await Promise.all([1, 2].map(() => collectSteamScoreCorrections(sql, { hasCapacity: () => true, prepare: allowed })));
  assert.deepEqual(fetched.slice().sort((a, b) => a - b), [1, 2, 3, 4, 130]);
  assert.deepEqual(Array.from(await readSteamScoreCorrectionProgress(sql)), [
    { status: 'identity-conflicted', count: 1 }, { status: 'prepared', count: 2 },
    { status: 'source-changed', count: 1 }, { status: 'unavailable', count: 1 },
  ]);
  const [held] = await sql`SELECT next_attempt_at>now() AS backed_off FROM catalogue_score_maintenance.queue WHERE status='unavailable'`;
  assert.equal(held.backed_off, true);
  await sql`UPDATE catalogue_score_maintenance.queue SET expires_at=now()-interval '1 minute' WHERE status='prepared'`;
  assert.equal((await readSteamScoreCorrectionProgress(sql))[0].status, 'expired');
  const [sample] = await sql`SELECT game_id,observation FROM catalogue_score_maintenance.queue WHERE status='prepared' LIMIT 1`;
  const row = await readSteamCorrectionSource(sql, sample.game_id);
  const proposed = verifyPreparedSteamCorrection(row, sample.observation);
  assert.equal(proposed.steam_total_count, proposed.review_count);
  assert.throws(() => verifyPreparedSteamCorrection({ ...row, score: -1 }, sample.observation), /stale/);
  assert.throws(() => verifyPreparedSteamCorrection(row, { ...sample.observation, proposed: { score: 0 } }), /differ/);
  assert.throws(() => verifyPreparedSteamCorrection(row, sample.observation, Date.now() + 172_800_000), /stale/);
  const [{ unchanged }] = await sql`SELECT count(*)::int AS unchanged FROM games WHERE review_count=100 AND steam_total_count=120`;
  assert.equal(unchanged, 5);
  console.log('Steam correction queue passed bounded seeding, durable leases, source drift, backoff, expiry and evidence validation.');
} finally {
  await sql.end();
}
