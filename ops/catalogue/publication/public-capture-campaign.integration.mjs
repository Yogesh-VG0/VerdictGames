import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import postgres from 'postgres';
import { currentPublicGameColumns } from '../database/public-catalogue-projection.mjs';
import { buildCampaignInstall, campaignInstallPaths } from './prepare-catalogue-campaign-install.mjs';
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

try {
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
  await sql.unsafe(buildCampaignInstall(campaignInstallPaths.map(path => read(`../../../${path}`)), sourceBinding));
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
} finally {
  await sql.end({ timeout: 0 });
}
