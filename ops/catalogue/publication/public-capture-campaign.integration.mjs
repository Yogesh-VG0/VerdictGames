import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import postgres from 'postgres';
import { currentPublicGameColumns } from '../database/public-catalogue-projection.mjs';
import { buildCampaignInstall, buildCaptureOnlyActivation, buildDormantCampaignInstall,
  campaignInstallPaths } from './prepare-catalogue-campaign-install.mjs';
import { readAuthoritativePlacementBatch } from './prepare-editorial-placement-validation.mjs';
import { readCampaignProjectionPage } from './read-dirty-public-projection.mjs';

const url = new URL(process.env.DATABASE_URL);
assert.equal(url.hostname, '127.0.0.1');
assert.match(url.pathname, /^\/verdict_campaign_native(?:_[a-f0-9]{1,8})?$/);
const sql = postgres(url.href, { max: 1, fetch_types: false });
const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const a = '01000000-0000-4000-8000-000000000001';
const b = '02000000-0000-4000-8000-000000000001';
const sourceBinding = { projectRef: 'a'.repeat(20), authority: '03000000-0000-4000-8000-000000000001' };

async function checkDormant(inputs) {
  await sql`CREATE FUNCTION public.incumbent_fixture_trigger() RETURNS trigger LANGUAGE plpgsql AS
    'BEGIN RETURN NEW; END';`;
  await sql`CREATE TRIGGER incumbent_fixture BEFORE UPDATE ON public.games
    FOR EACH ROW EXECUTE FUNCTION public.incumbent_fixture_trigger()`;
  const triggerRows = () => sql`SELECT tgname,tgenabled FROM pg_trigger WHERE NOT tgisinternal
    AND tgrelid='public.games'::regclass ORDER BY tgname`;
  const incumbent = await triggerRows();
  const measure = async command => {
    const [{ start }] = await sql`SELECT pg_current_wal_insert_lsn() AS start`;
    const began = performance.now();
    const lockQuery = `SELECT c.relname, l.mode FROM pg_catalog.pg_locks l
      JOIN pg_catalog.pg_class c ON c.oid=l.relation
      JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
      WHERE l.pid=pg_backend_pid() AND l.granted AND n.nspname='public' AND c.relkind='r'
      ORDER BY c.relname,l.mode`;
    const result = await sql.unsafe(command.replace(/COMMIT;\s*$/, `${lockQuery};\nCOMMIT;\n`));
    const elapsedMs = performance.now() - began;
    const [{ wal }] = await sql`SELECT pg_wal_lsn_diff(pg_current_wal_insert_lsn(),${start}::pg_lsn)::bigint AS wal`;
    return { elapsedMs, walBytes: Number(wal), locks: result.find(rows => rows[0]?.mode) ?? [] };
  };
  const dormant = await measure(buildDormantCampaignInstall(inputs, sourceBinding));
  assert.deepEqual(await triggerRows(), incumbent);
  const [{ reg }] = await sql`SELECT count(*)::int AS reg FROM catalogue_mutation.dormant_triggers`;
  assert.ok(reg >= 20);
  assert.equal((await sql`SELECT count(*)::int AS n FROM catalogue_dirty.source_authority`)[0].n, 0);
  assert.equal((await sql`SELECT count(*)::int AS n FROM catalogue_dirty.publisher_checkpoint`)[0].n, 0);
  const [roles] = await sql`SELECT rolcanlogin, rolinherit, rolbypassrls,
    pg_has_role('catalogue_projection_capture','catalogue_projection_reader','SET') AS can_set,
    pg_has_role('catalogue_projection_capture','catalogue_projection_reader','USAGE') AS inherited,
    has_table_privilege('catalogue_projection_reader','public.admin_audit_log','SELECT') AS private_read,
    has_function_privilege('service_role','public.read_certified_sitemap()','EXECUTE') AS can_publish
    FROM pg_roles WHERE rolname='catalogue_projection_capture'`;
  assert.deepEqual({ ...roles }, { rolcanlogin: false, rolinherit: false, rolbypassrls: false,
    can_set: true, inherited: false, private_read: false, can_publish: false });
  const [bridge] = await sql`SELECT rolcanlogin, rolbypassrls,
    pg_has_role('catalogue_mutation_worker','catalogue_mutation_bridge','SET') AS can_set,
    pg_has_role('catalogue_mutation_worker','catalogue_mutation_bridge','USAGE') AS inherited,
    has_table_privilege('catalogue_mutation_worker','public.user_games','SELECT') AS private_read
    FROM pg_roles WHERE rolname='catalogue_mutation_worker'`;
  assert.deepEqual({ ...bridge }, { rolcanlogin: false, rolbypassrls: false, can_set: false,
    inherited: true, private_read: false });

  await sql`INSERT INTO public.games(id,slug,title,is_adult,updated_at) VALUES
    (${a},'old-dormant','Old',false,'first'), (${b},'keep-dormant','Keep',false,'first')`;
  await sql`UPDATE public.games SET slug='renamed-dormant',title='Incumbent edit' WHERE id=${a}`;
  await sql`INSERT INTO public.mobile_store_listings(id,game_id,store,external_id,is_verified)
    VALUES (${b},${b},'google_play','test.store',true)`;
  await sql`UPDATE public.mobile_store_listings SET is_verified=false WHERE id=${b}`;
  await sql`DELETE FROM public.games WHERE id=${a}`;
  assert.equal((await sql`SELECT catalogue_source.read_publication_head()::text AS head`)[0].head, '0');
  const activity = `BEGIN; UPDATE public.games SET current_players=coalesce(current_players,0)+1 WHERE id='${b}'; COMMIT;`;
  const baselineActivity = await measure(activity);

  const activation = buildCaptureOnlyActivation(sourceBinding);
  const blocker = postgres(url.href, { max: 1, fetch_types: false });
  try {
    await blocker.begin(async tx => {
      await tx`LOCK TABLE public.games IN ROW EXCLUSIVE MODE`;
      await assert.rejects(sql.unsafe(activation), { code: '55P03' });
      await sql.unsafe('ROLLBACK');
    });
  } finally { await blocker.end({ timeout: 0 }); }
  assert.deepEqual(await triggerRows(), incumbent);
  assert.equal((await sql`SELECT count(*)::int AS n FROM catalogue_dirty.source_authority`)[0].n, 0);
  const capture = await measure(activation);
  assert.equal((await sql`SELECT count(*)::int AS n FROM catalogue_dirty.source_authority`)[0].n, 1);
  const activated = (await triggerRows()).map(row => row.tgname);
  assert.ok(activated.includes('catalogue_capture_game_update') && activated.includes('incumbent_fixture'));
  assert.ok(!activated.includes('guarded_game_update') && !activated.includes('preserve_game_slug_ownership'));
  const captureActivity = await measure(activity);

  await sql`INSERT INTO public.games(id,slug,title,is_adult,updated_at) VALUES
    (${a},'new-capture','New',false,'first')`;
  await sql`UPDATE public.games SET title='Capture edit',slug='renamed-capture' WHERE id=${a}`;
  await sql`UPDATE public.mobile_store_listings SET is_verified=true WHERE id=${b}`;
  await sql`UPDATE public.mobile_store_listings SET is_verified=false WHERE id=${b}`;
  await sql`INSERT INTO public.profiles(id,username,role) VALUES (${b},'fixture-member','user')`;
  await sql`UPDATE public.profiles SET username='member-edited' WHERE id=${b}`;
  await sql`INSERT INTO public.player_snapshots(id,game_id,recorded_at,player_count) VALUES (${b},${b},now(),42)`;
  await sql`DELETE FROM public.games WHERE id=${a}`;
  assert.ok(BigInt((await sql`SELECT catalogue_source.read_publication_head()::text AS head`)[0].head) >= 4n);
  const [{ start }] = await sql`SELECT catalogue_dirty.settled_before()::text AS start`;
  await sql`ALTER ROLE catalogue_projection_capture LOGIN`;
  const readerUrl = new URL(url);
  readerUrl.username = 'catalogue_projection_capture';
  const reader = postgres(readerUrl.href, { max: 1, fetch_types: false });
  try {
    const page = await readCampaignProjectionPage(reader, { phase: 'scan', start, cursor: null, sourceBinding });
    assert.deepEqual(page.games.map(game => game.id), [b]);
    await assert.rejects(reader.begin(async tx => {
      await tx`SET LOCAL ROLE catalogue_projection_reader`;
      await tx`SELECT * FROM public.user_games`;
    }), { code: '42501' });
  } finally { await reader.end({ timeout: 0 }); }
  const [{ cursor }] = await sql`SELECT acknowledged_before::text AS cursor FROM catalogue_dirty.publisher_checkpoint`;
  assert.ok(BigInt(cursor) <= BigInt(start));
  await sql`SELECT set_config('verdict.capture_rollback', 'edge-disabled-and-receipts-drained', false)`;
  const rollback = await measure(read('./catalogue-campaign-rollback.sql'));
  assert.equal((await sql`SELECT catalogue_dirty.matches_source_authority(${sourceBinding.projectRef},${sourceBinding.authority}) AS matched`)[0].matched, false);
  assert.equal((await sql`SELECT count(*)::int AS total FROM public.player_snapshots`)[0].total, 1);
  assert.ok((await sql`SELECT NOT rolcanlogin AS closed FROM pg_roles WHERE rolname='catalogue_projection_capture'`)[0].closed);
  await sql`UPDATE public.games SET title='Restored incumbent write' WHERE id=${b}`;
  console.log(JSON.stringify({ dormant, capture, rollback, baselineActivity, captureActivity, managedTriggers: reg }));
}

async function prepareFixture() {
  await sql.unsafe(read('../../../scripts/fixtures/catalogue-publication-schema.sql'));
  const existing = await sql`SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='games'`;
  const booleans = new Set(['is_adult', 'explore_primary_safe', 'is_provisional']);
  for (const field of currentPublicGameColumns.filter(name => !existing.some(row => row.column_name === name))) {
    await sql`ALTER TABLE public.games ADD COLUMN ${sql(field)} ${sql.unsafe(booleans.has(field) ? 'boolean' : 'text')}`;
  }
  await sql`ALTER TABLE public.player_snapshots ADD COLUMN player_count integer, ADD COLUMN recorded_at timestamptz`;
  await sql`ALTER TABLE public.mobile_store_listings ADD COLUMN store text, ADD COLUMN is_verified boolean, ADD COLUMN external_id text`;
  await sql`ALTER TABLE public.profiles ADD COLUMN role text`;
  await sql`CREATE TABLE public.admin_audit_log(entity_type text,entity_id text,action text,field_changes jsonb,edited_by text,reason text)`;
  await sql`ALTER TABLE public.player_snapshots ENABLE ROW LEVEL SECURITY`;
  await sql`ALTER TABLE public.mobile_store_listings ENABLE ROW LEVEL SECURITY`;
  const evidence = await sql.unsafe(read('./catalogue-campaign-schema-evidence.sql'));
  assert.ok(evidence.some(result => result[0]?.jsonb_build_object?.tables?.length === 15));
}

async function checkActive(inputs) {
  await sql.unsafe(buildCampaignInstall(inputs, sourceBinding));
  await sql`GRANT catalogue_projection_reader TO postgres`;
  await sql`INSERT INTO public.games(id,slug,title,is_adult,updated_at) VALUES
    (${a},'old','Old',false,'first'), (${b},'keep','Keep',false,'first')`;
  const [{ start }] = await sql`SELECT catalogue_dirty.settled_before()::text AS start`;
  const scan = await readCampaignProjectionPage(sql, { phase: 'scan', start, cursor: null, sourceBinding });
  assert.equal(scan.games.length, 2);
  const reviewedPlacement = await readAuthoritativePlacementBatch(sql, [
    { list: 'best-single-player-rpgs', slug: 'old', igdbId: 10 },
  ], { published: false, evidence: [{ id: a, slug: 'old', igdbId: 10 }] }, start);
  assert.equal(reviewedPlacement.checkedIds, 1);
  assert.equal(reviewedPlacement.returned, 1);
  assert.equal(reviewedPlacement.published, false);
  await assert.rejects(sql`DELETE FROM public.games WHERE id=${a}`, { code: 'VG001' });
  await sql.begin(async tx => {
    await tx`INSERT INTO catalogue_mutation.receipts (command_id,actor_id,intent_sha256,source_xid,targets,outcome)
      VALUES (${a},${b},${'a'.repeat(64)},pg_current_xact_id(),${tx.json({ games: { [a]: true } })},'committed')`;
    await tx`DELETE FROM public.games WHERE id=${a}`;
  });
  await sql`UPDATE public.games SET updated_at='changed-alone' WHERE id=${b}`;
  const repair = await readCampaignProjectionPage(sql, { phase: 'repair', start, cutoff: null, cursor: null, sourceBinding });
  assert.deepEqual(new Set(repair.ids), new Set([a, b]));
  assert.equal(repair.games.length, 1);
  assert.equal(repair.games[0].updated_at, 'changed-alone');
  assert.ok(repair.sourceHead);
  const [{ beforeActivity }] = await sql`SELECT catalogue_source.read_publication_head()::text AS "beforeActivity"`;
  await sql`UPDATE public.games SET current_players=100 WHERE id=${b}`;
  const [{ afterActivity }] = await sql`SELECT catalogue_source.read_publication_head()::text AS "afterActivity"`;
  assert.equal(BigInt(afterActivity), BigInt(beforeActivity) + 1n);
  await sql`UPDATE public.games SET current_players=current_players WHERE id=${b}`;
  assert.equal((await sql`SELECT catalogue_source.read_publication_head()::text AS head`)[0].head, afterActivity);
  await assert.rejects(sql`UPDATE public.games SET id=${a} WHERE id=${b}`, /UUID is immutable/);
  await sql.begin(async tx => {
    await tx`INSERT INTO catalogue_mutation.receipts (command_id,actor_id,intent_sha256,source_xid,targets,outcome)
      VALUES (${b},${b},${'b'.repeat(64)},pg_current_xact_id(),${tx.json({ games: { [b]: true } })},'committed')`;
    await tx`UPDATE public.games SET title='New title', slug='new-title' WHERE id=${b}`;
  });
  const [{ head }] = await sql`SELECT catalogue_source.read_publication_head()::text AS head`;
  const [rename] = await sql`SELECT * FROM catalogue_source.read_changes(${afterActivity}::bigint,${head}::bigint,100)`;
  assert.deepEqual([rename.entity_id, rename.previous_slug, rename.canonical_slug,
    rename.sitemap_changed, rename.requires_withdrawal_check], [b,'keep','new-title',true,true]);

  await sql`INSERT INTO public.player_snapshots(id,game_id,recorded_at,player_count)
    VALUES (${a},${b},now(),12),(${b},${b},now(),20)`;
  const [{ tip }] = await sql`SELECT catalogue_source.read_publication_head()::text AS tip`;
  assert.equal(BigInt(tip) - BigInt(head), 2n);
  const observations = await sql`SELECT revision::text, dataset, entity_id, operation, sitemap_changed, requires_withdrawal_check
    FROM catalogue_source.read_changes(${head}::bigint,${tip}::bigint,100) ORDER BY revision`;
  assert.deepEqual(observations.map(row => [row.revision, row.dataset, row.entity_id, row.operation,
    row.sitemap_changed,row.requires_withdrawal_check]), [
    [(BigInt(head)+1n).toString(), 'player_snapshots', b, 'INSERT', false, false],
    [tip, 'player_snapshots', b, 'INSERT', false, false],
  ]);
  await sql`INSERT INTO public.player_snapshots(id,game_id)
    SELECT id,game_id FROM public.player_snapshots WHERE false`;
  assert.equal((await sql`SELECT catalogue_source.read_publication_head()::text AS head`)[0].head, tip);
  const rollback = read('./catalogue-campaign-rollback.sql');
  await assert.rejects(sql.unsafe(rollback), /Confirm the incumbent/);
  await sql.unsafe('ROLLBACK');
  await sql`SELECT set_config('verdict.capture_rollback', 'edge-disabled-and-receipts-drained', false)`;
  await sql.unsafe(rollback);
  const [source] = await sql`SELECT catalogue_dirty.matches_source_authority(${sourceBinding.projectRef}, ${sourceBinding.authority}) AS matched`;
  assert.equal(source.matched, false);
  const [gameCount] = await sql`SELECT count(*)::int AS total FROM public.games`;
  assert.equal(gameCount.total, 1);
  const [trigger] = await sql`SELECT tgenabled FROM pg_trigger WHERE tgname='dirty_projected_games_update'`;
  assert.equal(trigger.tgenabled, 'D');
  const [snapshotTrigger] = await sql`SELECT tgenabled FROM pg_trigger WHERE tgname='catalogue_capture_observation_insert'`;
  assert.equal(snapshotTrigger.tgenabled, 'D');
  assert.equal((await sql`SELECT count(*)::int AS total FROM public.player_snapshots`)[0].total, 2);
  const [outbox] = await sql`SELECT count(*)::int AS total FROM catalogue_dirty.game_keys`;
  assert.ok(outbox.total >= 2);
  assert.equal((await sql`SELECT count(*)::int AS total FROM catalogue_mutation.receipts`)[0].total, 2);
  await sql`UPDATE public.games SET title='restored incumbent write' WHERE id=${b}`;
  console.log('Native PostgreSQL verified atomic install, guarded writes, rolling capture, deletion and timestamp repair, and nondestructive rollback.');
}

try {
  await prepareFixture();
  const inputs = campaignInstallPaths.map(path => read(`../../../${path}`));
  if (process.argv.includes('--dormant')) await checkDormant(inputs);
  else await checkActive(inputs);
} finally {
  await sql.end({ timeout: 0 });
}
