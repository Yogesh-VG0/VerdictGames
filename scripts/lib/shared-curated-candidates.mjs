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
  const rows = await read(tx => tx`SELECT ${tx(EDITORIAL_GAME_COLUMNS.split(','))}, current_players, is_adult
    FROM public.games WHERE id > ${checkpoint?.cursor ?? firstCursor}::uuid ORDER BY id LIMIT ${pageSize}`, true);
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

export function chooseRegularCuratedPlacements(retained, ranked, automatic, appearances) {
  const limit = Math.max(12, retained.length);
  const positions = new Map(ranked.map((id, index) => [id, index]));
  const weakest = retained.filter(id => automatic.has(id)).reduce((worst, id) =>
    worst === null || positions.get(id) > positions.get(worst) ? id : worst, null);
  const challenger = ranked.find(id => !retained.includes(id));
  const replace = retained.length >= limit && weakest && challenger &&
    positions.get(challenger) < positions.get(weakest) && (appearances.get(challenger) ?? 0) < 3;
  const candidates = replace ? retained.map(id => id === weakest ? challenger : id) : retained;
  const ids = [...candidates, ...selectEditorialIds(ranked.filter(id => !candidates.includes(id)), appearances, limit - candidates.length)];
  return { ids, automaticPlacementIds: ids.filter(id => automatic.has(id) || !retained.includes(id)) };
}
