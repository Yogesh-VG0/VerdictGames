import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import postgres from 'postgres';
import { applySteamScoreCorrectionBatch, collectSteamScoreCorrections, readSteamCorrectionSource,
  readSteamScoreCorrectionProgress, readSteamScoreWritePlan, seedSteamScoreCorrections } from './steam-score-correction-queue.mjs';
import { prepareSteamScoreCorrections, verifyPreparedSteamCorrection } from './prepare-steam-score-corrections.mjs';

const url = new URL(process.env.VERDICT_STEAM_QUEUE_TEST_URL ?? '');
assert.ok(url.hostname === '127.0.0.1' && url.pathname === '/verdict_score_queue_fixture',
  'Use a disposable loopback database named verdict_score_queue_fixture');
const sql = postgres(url.toString(), { max: 3, prepare: false });
let reader;
let operator;
try {
  await sql.unsafe(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE TABLE public.game_sources (game_id uuid,source_name text,source_game_id text);
    CREATE SCHEMA catalogue_mutation;
    CREATE TABLE catalogue_mutation.scoped_withdrawal(game_id uuid PRIMARY KEY);
    CREATE TABLE public.games (
      id uuid PRIMARY KEY, slug text, title text, developer text, steam_app_id integer,
      release_date date, release_status text, is_adult boolean, is_provisional boolean, manual_score real,
      steam_positive_count integer, steam_total_count integer, review_count integer,
      igdb_rating real, rawg_metacritic real, score integer, verdict_score integer, user_score integer,
      community_score real, critic_score real, confidence real, score_source text, updated_at timestamptz,
      critic_source_count integer, verdict_label text
    );
    INSERT INTO public.games
    SELECT (lpad(to_hex(n),8,'0')||'-0000-4000-8000-000000000001')::uuid,
      'fixture-'||n, 'Fixture '||n, 'Example Studio', n, '2025-01-01', 'released', false, false, NULL,
      75, CASE WHEN n IN (1,2,3,4,130) THEN 120 ELSE 100 END, 100,
      80, NULL, 72, 72, 75, 70, 80, 0.5, 'steam', now(), 1, 'WORTH IT'
    FROM generate_series(1,131) n;
    CREATE INDEX games_steam_id ON public.games(steam_app_id);
  `).simple();
  await sql.unsafe(readFileSync(new URL('../../supabase/migrations/20261207161000_steam_score_correction_queue.sql', import.meta.url), 'utf8')).simple();
  assert.deepEqual(await seedSteamScoreCorrections(sql), { scanned: 128, queued: 4 });
  assert.deepEqual(await seedSteamScoreCorrections(sql), { scanned: 3, queued: 1 });
  assert.deepEqual(await seedSteamScoreCorrections(sql), { scanned: 0, queued: 0 });
  const [{ exposed }] = await sql`SELECT has_schema_privilege('anon','catalogue_score_maintenance','USAGE') AS exposed`;
  assert.equal(exposed, false);

  // Re-enrichment can repair a seeded row while the queue is idle.
  await sql`UPDATE public.games SET review_count=steam_total_count`;
  const skipped = await collectSteamScoreCorrections(sql, {
    hasCapacity:()=>true, prepare:async()=>assert.fail('Already aligned'),
  });
  assert.equal(skipped.scanned,0);
  const [untouched] = await sql`SELECT count(*)::int n FROM catalogue_score_maintenance.queue
    WHERE status='queued' AND attempts=0 AND lease_id IS NULL`;
  assert.equal(untouched.n,5);
  await sql`UPDATE public.games SET review_count=100`;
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

  const canary = '00275937-b1da-4905-8c03-7546b289f68e';
  await sql`INSERT INTO public.games
    SELECT ${canary}::uuid, 'fixture-canary', 'Fixture Canary', developer, 999999, release_date, release_status,
      is_adult, is_provisional, manual_score, steam_positive_count, steam_total_count, review_count, igdb_rating,
      rawg_metacritic, score, verdict_score, user_score, community_score, critic_score, confidence, score_source, now(),
      critic_source_count, verdict_label FROM public.games WHERE slug='fixture-4'`;
  assert.deepEqual(await seedSteamScoreCorrections(sql, { canariesOnly: true }), { scanned: 5, queued: 1 });
  const collectCanaries = () => collectSteamScoreCorrections(sql, { canariesOnly: true, hasCapacity: () => true, prepare: allowed });
  assert.equal((await collectCanaries()).prepared, 1);
  assert.equal((await collectCanaries()).scanned, 0);
  const beforeCanary = await readSteamScoreWritePlan(sql, [canary]);
  await sql`UPDATE public.games SET updated_at=updated_at+interval '1 second' WHERE id=${canary}::uuid`;
  await assert.rejects(readSteamScoreWritePlan(sql, [canary]), /stale/);
  assert.equal((await collectCanaries()).prepared, 1);
  assert.notEqual((await readSteamScoreWritePlan(sql, [canary])).planSha256, beforeCanary.planSha256);
  assert.deepEqual(fetched.slice(-2), [999999, 999999]);
  await sql`DELETE FROM catalogue_score_maintenance.queue WHERE game_id=${canary}::uuid`;
  await sql`DELETE FROM public.games WHERE id=${canary}::uuid`;
  const withdrawalInstall = process.env.VERDICT_WITHDRAWAL_INSTALL_SQL;
  if (withdrawalInstall) {
    await sql.unsafe('DROP TABLE catalogue_mutation.scoped_withdrawal; DROP SCHEMA catalogue_mutation').simple();
    const ledger = readFileSync(new URL('../../ops/catalogue/transactions/guarded-source-mutations.sql', import.meta.url), 'utf8');
    await sql.begin(tx => tx.unsafe(ledger.slice(ledger.indexOf('CREATE ROLE'), ledger.indexOf('-- Keep names reserved'))).simple());
    await sql.unsafe(`
      CREATE ROLE catalogue_mutation_worker NOLOGIN;
      CREATE TABLE public.profiles (id uuid PRIMARY KEY, role text);

      CREATE TABLE public.explore_inputs (id uuid);
      CREATE TABLE public.player_snapshots (game_id uuid);
      CREATE TABLE public.mobile_store_listings (game_id uuid);
      CREATE TABLE catalogue_mutation.slug_owner (slug text);
      DO $$ DECLARE t text; ident text; BEGIN
        FOREACH t IN ARRAY ARRAY['games','game_sources','explore_inputs','player_snapshots','mobile_store_listings'] LOOP
          ident := CASE WHEN t IN ('games','explore_inputs') THEN 'id' ELSE 'game_id' END;
          EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
          EXECUTE format('CREATE POLICY scoped_public_catalogue_read ON public.%I AS RESTRICTIVE
            FOR SELECT TO anon, authenticated USING (%I IS NOT NULL)',t,ident);
        END LOOP;
      END $$;
      CREATE FUNCTION catalogue_mutation.reject_scoped_publication_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'frozen' USING ERRCODE='55000'; END $$;
      CREATE TRIGGER scoped_publication_games_update AFTER UPDATE ON public.games FOR EACH ROW
        EXECUTE FUNCTION catalogue_mutation.reject_scoped_publication_mutation();
      ALTER TABLE public.games ENABLE ALWAYS TRIGGER scoped_publication_games_update;
      CREATE TRIGGER scoped_publication_games_membership BEFORE INSERT OR DELETE OR TRUNCATE ON public.games
        FOR EACH STATEMENT EXECUTE FUNCTION catalogue_mutation.reject_scoped_publication_mutation();
      ALTER TABLE public.games ENABLE ALWAYS TRIGGER scoped_publication_games_membership;
      CREATE TRIGGER scoped_publication_alias BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON catalogue_mutation.slug_owner
        FOR EACH STATEMENT EXECUTE FUNCTION catalogue_mutation.reject_scoped_publication_mutation();
      ALTER TABLE catalogue_mutation.slug_owner ENABLE ALWAYS TRIGGER scoped_publication_alias;
      CREATE TRIGGER scoped_publication_provider BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON public.game_sources
        FOR EACH STATEMENT EXECUTE FUNCTION catalogue_mutation.reject_scoped_publication_mutation();
      ALTER TABLE public.game_sources ENABLE ALWAYS TRIGGER scoped_publication_provider;
      CREATE TRIGGER scoped_publication_store BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON public.mobile_store_listings
        FOR EACH STATEMENT EXECUTE FUNCTION catalogue_mutation.reject_scoped_publication_mutation();
      ALTER TABLE public.mobile_store_listings ENABLE ALWAYS TRIGGER scoped_publication_store;
    `).simple();
    await sql.unsafe(ledger.slice(ledger.indexOf('CREATE FUNCTION catalogue_mutation.claim_source('),
      ledger.indexOf('-- The incumbent\'s authenticated server'))).simple();
    const installer = postgres(url.toString(), { max: 1, prepare: false });
    try {
      await installer.unsafe(readFileSync(withdrawalInstall, 'utf8')).simple();
      await installer.unsafe(readFileSync(new URL('../../ops/catalogue/publication/install-scoped-steam-score-correction.sql', import.meta.url), 'utf8')).simple();
    } finally { await installer.end(); }
    const actor = 'bbbbbbbb-0000-4000-8000-000000000001';
    const command = 'aaaaaaaa-0000-4000-8000-000000000001';
    await sql`INSERT INTO catalogue_mutation.automation_actor (id) VALUES (${actor})`;
    await sql`UPDATE catalogue_score_maintenance.queue SET expires_at=now()+interval '1 hour' WHERE status='prepared'`;
    const ready = await sql`SELECT game_id FROM catalogue_score_maintenance.queue WHERE status='prepared' ORDER BY game_id`;
    const ids = ready.map(row => row.game_id);
    const [{ reader_closed, operator_closed }] = await sql`SELECT
      NOT (SELECT rolcanlogin FROM pg_roles WHERE rolname='catalogue_steam_score_reader') AS reader_closed,
      NOT (SELECT rolcanlogin FROM pg_roles WHERE rolname='catalogue_steam_score_operator') AS operator_closed`;
    assert.ok(reader_closed && operator_closed);
    await sql.unsafe(`ALTER ROLE catalogue_steam_score_reader LOGIN;
      ALTER ROLE catalogue_steam_score_operator LOGIN`).simple();
    const connectAs = username => {
      const restricted = new URL(url);
      restricted.username = username;
      return postgres(restricted.toString(), { max: 1, prepare: false });
    };
    reader = connectAs('catalogue_steam_score_reader');
    operator = connectAs('catalogue_steam_score_operator');
    const [{ blocked, broad }] = await sql`SELECT
      NOT has_function_privilege('anon','catalogue_mutation.apply_scoped_steam_score(uuid,uuid,text,timestamptz,jsonb)','EXECUTE') AS blocked,
      has_column_privilege('catalogue_steam_score_executor','public.games','steam_app_id','UPDATE') AS broad`;
    assert.equal(blocked, true);
    assert.equal(broad, false);
    await assert.rejects(sql`UPDATE public.games SET score=20 WHERE id=${ids[0]}`, { code: '55000' });
    await assert.rejects(reader`SELECT catalogue_mutation.apply_scoped_steam_score(${command},${sample.game_id},
      ${row.slug},${row.source_revision},${reader.json(sample.observation)})`, { code: '42501' });
    await assert.rejects(operator`UPDATE public.games SET score=20 WHERE id=${ids[0]}`, { code: '42501' });
    await assert.rejects(operator`UPDATE catalogue_score_maintenance.queue SET status='applied' WHERE game_id=${ids[0]}`, { code: '42501' });
    await assert.rejects(operator`SELECT id FROM public.profiles`, { code: '42501' });
    await assert.rejects(operator`SELECT catalogue_mutation.apply_scoped_steam_score(${command},${sample.game_id},
      ${row.slug},${row.source_revision},${sql.json(sample.observation)})`, { code: '55000' });

    process.env.CATALOGUE_SOURCE_MUTATION_GUARD = '1';
    const { planSha256 } = await readSteamScoreWritePlan(reader, ids);
    assert.deepEqual(await readSteamScoreWritePlan(operator, ids), { ids, planSha256 });
    const reserve = async (operation, requested, bound, work) => {
      assert.equal(operation, 'steam-score-correction');
      assert.equal(bound.planSha256, planSha256);
      assert.deepEqual(requested, ids);
      const intent = { id: command, actor, digest: 'a'.repeat(64), targets: { games: ids } };
      await work(intent, 'committed');
      await work(intent, 'committed');
      const [receipt] = await sql`SELECT result FROM catalogue_mutation.receipts WHERE command_id=${command}`;
      return receipt.result;
    };
    await assert.rejects(applySteamScoreCorrectionBatch(operator, ids, '0'.repeat(64), reserve), /plan changed/);
    await sql.unsafe(`
      CREATE FUNCTION public.fail_second_score_fixture() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.steam_app_id=130 THEN RAISE EXCEPTION 'fixture second score write failed'; END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER fail_second_score_fixture AFTER UPDATE ON public.games FOR EACH ROW
        EXECUTE FUNCTION public.fail_second_score_fixture();
    `).simple();
    await assert.rejects(applySteamScoreCorrectionBatch(operator, ids, planSha256, reserve), /fixture second score write failed/);
    assert.equal((await sql`SELECT count(*)::int AS count FROM public.games
      WHERE id=ANY(${ids}::uuid[]) AND steam_total_count<>review_count`)[0].count, 2);
    assert.equal((await sql`SELECT count(*)::int AS count FROM catalogue_mutation.receipts WHERE command_id=${command}`)[0].count, 0);
    assert.deepEqual(await readSteamScoreWritePlan(reader, ids), { ids, planSha256 });
    await sql`DROP TRIGGER fail_second_score_fixture ON public.games`;
    const result = await applySteamScoreCorrectionBatch(operator, ids, planSha256, reserve);
    assert.equal(result.games.length, 2);
    const repaired = await sql`SELECT steam_positive_count,steam_total_count,review_count,igdb_rating
      FROM public.games WHERE id=ANY(${ids}::uuid[])`;
    assert.ok(repaired.every(game => game.steam_positive_count === 85 && game.steam_total_count === 100 &&
      game.review_count === 100 && game.igdb_rating === 80));
    const [{ applied }] = await sql`SELECT count(*)::int AS applied FROM catalogue_score_maintenance.queue WHERE status='applied'`;
    assert.equal(applied, 2);
    console.log('Scoped score transaction repaired two fixture rows under the withdrawal freeze and retained a durable batch receipt.');
  }
  console.log('Steam correction queue passed bounded seeding, durable leases, source drift, backoff, expiry and evidence validation.');
} finally {
  await Promise.all([reader?.end(), operator?.end(), sql.end()]);
}
