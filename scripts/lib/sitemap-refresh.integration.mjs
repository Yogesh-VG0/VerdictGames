import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import postgres from 'postgres';
import { refreshSitemapSnapshot } from './sitemap-refresh.mjs';

const url = new URL(process.env.DATABASE_URL);
assert.equal(url.hostname, '127.0.0.1');
assert.equal(url.pathname, '/verdict_catalogue_rehearsal');
const sql = postgres(url.href, { max: 1, fetch_types: false, prepare: false });
const id = '01000000-0000-4000-8000-000000000001';
const listId = '02000000-0000-4000-8000-000000000001';
const profileId = '03000000-0000-4000-8000-000000000001';
const second = '04000000-0000-4000-8000-000000000001';

function readCertifiedSitemap() {
  return sql.begin('read only', async tx => {
    await tx`SET LOCAL ROLE service_role`;
    const [{ payload }] = await tx`SELECT public.read_certified_sitemap() AS payload`;
    return payload;
  });
}

try {
  await sql`INSERT INTO public.games(id,slug,title,developer,cover_image,description)
    SELECT md5(n::text)::uuid, 'fixture-' || n, 'Fixture ' || n, 'Shared Studio', 'fixture.png', 'Safe game'
    FROM generate_series(1, 1200) n`;
  await sql`INSERT INTO public.games (id,slug,title,developer,cover_image,description) VALUES
    (${id}, 'old-game', 'Old Game', 'Shared Studio', 'fixture.png', 'Safe game')`;
  await sql`INSERT INTO public.lists VALUES (${listId}, 'public-list', true)`;
  await sql`INSERT INTO public.profiles VALUES (${profileId}, 'PublicPlayer', 'private-fixture@invalid.test')`;
  const [start] = await sql`SELECT revision FROM catalogue_source.checkpoint`;
  await assert.rejects(sql.begin(async tx => {
    await tx`UPDATE public.games SET current_players = 5 WHERE id = ${id}`;
    throw Error('fixture rollback');
  }), /fixture rollback/);
  const [untouched] = await sql`SELECT revision FROM catalogue_source.checkpoint`;
  assert.equal(untouched.revision, start.revision);
  await assert.rejects(sql.begin(async tx => {
    await tx`SET LOCAL ROLE anon`;
    await tx`SELECT public.read_certified_sitemap()`;
  }), /permission denied/);

  assert.equal((await refreshSitemapSnapshot(sql, '')).outcome, 'checkpointed');
  assert.equal(await readCertifiedSitemap(), null);
  // A rename and privacy change behind the scan cursor must be replayed.
  await sql`UPDATE public.games SET slug = 'renamed-game' WHERE id = ${id}`;
  const [other] = await sql`UPDATE public.games SET slug = 'renamed-fixture' WHERE slug = 'fixture-1' RETURNING id`;
  assert.ok(other.id);
  await sql`UPDATE public.lists SET is_public = false WHERE id = ${listId}`;
  assert.equal((await refreshSitemapSnapshot(sql, '')).outcome, 'checkpointed');
  const changes = await sql.begin('read only', async tx => {
    await tx`SET LOCAL ROLE catalogue_projection_reader`;
    const [{ head }] = await tx`SELECT catalogue_source.read_publication_head() AS head`;
    return tx`SELECT * FROM catalogue_source.read_changes(${start.revision}, ${head}, 100)`;
  });
  const rename = changes.find(change => change.dataset === 'games');
  assert.equal(rename.previous_slug, 'old-game');
  assert.equal(rename.canonical_slug, 'renamed-game');
  assert.equal(rename.requires_withdrawal_check, true);
  await assert.rejects(sql.begin(async tx => {
    await tx`SET LOCAL ROLE catalogue_projection_reader`;
    await tx`SELECT * FROM catalogue_source.read_changes(0, 1, 101)`;
  }), /Invalid bounded/);
  await assert.rejects(sql.begin(async tx => {
    await tx`SET LOCAL ROLE catalogue_projection_reader`;
    await tx`SELECT * FROM catalogue_source.outbox`;
  }), /permission denied/);

  const candidate = await refreshSitemapSnapshot(sql, '');
  assert.equal(candidate.outcome, 'bootstrap-awaiting-inventory-parity');
  assert.equal(await readCertifiedSitemap(), null);
  const expected = [
    ...Array.from({ length: 1199 }, (_, n) => '/game/fixture-' + (n + 2)),
    '/game/renamed-game', '/game/renamed-fixture', '/developers/shared-studio', '/profile/PublicPlayer',
  ].sort();
  const digest = createHash('sha256').update(expected.join('\n')).digest('hex');
  assert.equal(candidate.digest, digest);
  assert.equal((await refreshSitemapSnapshot(sql, digest)).outcome, 'published');
  assert.deepEqual((await readCertifiedSitemap()).paths, expected);

  // A clean addition can keep the old complete sitemap until the next slot.
  await sql`INSERT INTO public.games (id,slug,title,developer,cover_image,description) VALUES
    (${second}, 'new-game', 'New Game', 'Shared Studio', 'fixture.png', 'Safe game')`;
  assert.deepEqual((await readCertifiedSitemap()).paths, expected);
  assert.equal((await refreshSitemapSnapshot(sql, '')).outcome, 'published');
  assert.ok((await readCertifiedSitemap()).paths.includes('/game/new-game'));

  await sql`INSERT INTO public.reviews VALUES (gen_random_uuid(), ${id}, 'private review fixture')`;
  const [notice] = await sql`SELECT to_jsonb(o) AS notice FROM catalogue_source.outbox o WHERE dataset='reviews' ORDER BY revision DESC LIMIT 1`;
  assert.equal(notice.notice.entity_id, id);
  assert.ok(!JSON.stringify(notice).includes('private review fixture'));
  await sql`DELETE FROM public.games WHERE id = ${id}`;
  assert.equal(await readCertifiedSitemap(), null, 'a withdrawal invalidates the existing response');
  assert.equal((await refreshSitemapSnapshot(sql, '')).outcome, 'published');
  const repaired = await readCertifiedSitemap();
  assert.ok(!repaired.paths.includes('/game/renamed-game'));
  assert.ok(repaired.paths.includes('/developers/shared-studio'), 'another game still uses the same developer');
  await sql`UPDATE public.gx_cache SET fetched_at=now()-interval '8 days' WHERE feed_key='seo:sitemap:published:v2'`;
  assert.equal(await readCertifiedSitemap(), null);
  assert.equal((await refreshSitemapSnapshot(sql, '')).outcome, 'published');
  assert.ok(await readCertifiedSitemap());
  console.log(JSON.stringify({ scope: 'isolated PostgreSQL', inventory: repaired.count,
    transactionalRollback: true, cursorReplay: true, withdrawalFence: true, expiry: true, privatePayloadExcluded: true }));
} finally {
  await sql.end({ timeout: 3 });
}
