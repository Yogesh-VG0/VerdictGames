import assert from 'node:assert/strict';
import { compareEditorialGames, EDITORIAL_GAME_COLUMNS, editorialExclusion, selectEditorialIds } from '../../src/lib/utils/editorial-eligibility.mjs';

const feedKey = 'curation:shared-candidates:v1';
const firstCursor = '00000000-0000-0000-0000-000000000000';
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const pageSize = 384;
const shortlistSize = 24;
const maximumAge = 21 * 86_400_000;

export function updateCuratedShortlists(slugs, checkpoint, rows, now) {
  const { cursor = firstCursor, shortlists = {} } = checkpoint ?? {};
  assert.ok(uuid.test(cursor) && rows.length <= pageSize, 'Invalid shared curation checkpoint or page');
  let after = cursor;
  for (const { id } of rows) {
    assert.ok(uuid.test(id) && id > after, 'Shared curation page is outside its UUID range');
    after = id;
  }
  const revisited = new Set(rows.map(row => row.id));
  const day = new Date(now).toISOString().slice(0, 10);
  const lists = Object.fromEntries(slugs.map(slug => {
    const saved = shortlists[slug] ?? [];
    assert.ok(Array.isArray(saved) && saved.length <= shortlistSize && saved.every(item => uuid.test(item.id) &&
      Number.isFinite(item.observedAt) && Number.isFinite(item.score) && Number.isFinite(item.review_count) &&
      Number.isFinite(item.current_players)), 'Invalid shared curation shortlist');
    const candidates = saved.filter(item => !revisited.has(item.id) && now >= item.observedAt && now - item.observedAt <= maximumAge);
    for (const row of rows) {
      if (!editorialExclusion(slug, row, day)) candidates.push({ id: row.id, score: row.score ?? 0,
        review_count: row.review_count ?? 0, current_players: row.current_players ?? 0, observedAt: now });
    }
    candidates.sort((a, b) => compareEditorialGames(slug, a, b));
    return [slug, candidates.slice(0, shortlistSize)];
  }));
  return { cursor: rows.length === pageSize ? after : firstCursor, shortlists: lists };
}

export async function refreshSharedCuratedCandidates(read, write, slugs) {
  const [stored] = await read(tx => tx`SELECT payload FROM public.gx_cache WHERE feed_key=${feedKey} LIMIT 1`);
  const checkpoint = stored?.payload;
  assert.ok(!checkpoint || uuid.test(checkpoint.cursor), 'Invalid shared curation cursor');
  // Keep the 384-game rotation and existing transaction limit. Bound each
  // statement separately and never persist a partially read page.
  const rows = await read(async tx => {
    const collected = [];
    let cursor = checkpoint?.cursor ?? firstCursor;
    while (collected.length < pageSize) {
      const limit = Math.min(48, pageSize - collected.length);
      const batch = await tx`SELECT ${tx(EDITORIAL_GAME_COLUMNS.split(','))}, current_players, is_adult
        FROM public.games WHERE id > ${cursor}::uuid ORDER BY id LIMIT ${limit}`;
      assert.ok(batch.length <= limit);
      collected.push(...batch);
      if (batch.length < limit) break;
      cursor = batch.at(-1).id;
      assert.ok(uuid.test(cursor));
    }
    return collected;
  }, true);
  const next = updateCuratedShortlists(slugs, checkpoint, rows, Date.now());
  await write(tx => tx`INSERT INTO public.gx_cache(feed_key,payload,fetched_at,updated_at)
    VALUES (${feedKey},${tx.json(next)},now(),now())
    ON CONFLICT (feed_key) DO UPDATE SET payload=excluded.payload,fetched_at=excluded.fetched_at,updated_at=excluded.updated_at`);
  return next;
}

export async function readAutomaticCuratedPlacements(read, slug) {
  const [previous] = await read(tx => tx`SELECT metadata->'automaticPlacementIds' AS ids
    FROM public.scheduler_runs WHERE job_name='seed-curated-lists' AND status='success'
      AND metadata->>'list'=${slug} AND metadata ? 'automaticPlacementIds'
    ORDER BY started_at DESC LIMIT 1`);
  const ids = previous?.ids ?? [];
  assert.ok(Array.isArray(ids) && ids.length <= 16 && ids.every(id => uuid.test(id)), 'Invalid automatic placement evidence');
  return new Set(ids);
}

export async function readCuratedAppearanceCounts(read, ids, slugs, current) {
  if (!ids.length) return new Map();
  assert.ok(ids.length <= 40 && ids.every(id => uuid.test(id)),
    'Invalid shared curation appearance scope');
  const other = slugs.filter(slug => slug !== current);
  const rows = await read(tx => tx`SELECT item.game_id, count(*)::integer AS appearances
    FROM public.lists list JOIN public.list_items item ON item.list_id=list.id
    WHERE list.slug = ANY(${other}::text[]) AND list.owner_id IS NULL AND list.is_public AND list.is_system_managed
      AND item.game_id = ANY(${ids}::uuid[])
    GROUP BY item.game_id`, true);
  return new Map(rows.map(row => [row.game_id, row.appearances]));
}

export function chooseRegularCuratedPlacements(retained, ranked, automatic, appearances) {
  const limit = Math.max(12, retained.length);
  const positions = new Map(ranked.map((id, index) => [id, index]));
  const position = id => positions.get(id) ?? Infinity;
  const otherLists = id => appearances.get(id) ?? 0;
  const challenger = ranked.find(id => !retained.includes(id) && otherLists(id) < 3);
  // Only displace an automatic pick that ranks below the challenger. Prefer
  // retiring a frequent repeat over removing a unique pick from its only list.
  const eligible = retained.filter(id => automatic.has(id) && challenger &&
    position(challenger) < position(id));
  const weakest = eligible.sort((a, b) =>
    Number(otherLists(b) >= 3) - Number(otherLists(a) >= 3) ||
    position(b) - position(a))[0];
  const replace = retained.length >= limit && weakest && challenger;
  const candidates = replace ? retained.map(id => id === weakest ? challenger : id) : retained;
  const ids = [...candidates, ...selectEditorialIds(ranked.filter(id => !candidates.includes(id)), appearances, limit - candidates.length)];
  return { ids, automaticPlacementIds: ids.filter(id => automatic.has(id) || !retained.includes(id)) };
}
