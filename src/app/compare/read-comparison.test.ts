import { beforeEach, expect, it, vi } from 'vitest';
import { readComparisonPoster } from './read-comparison';

const { query, prepared } = vi.hoisted(() => ({ query: vi.fn(), prepared: vi.fn() }));
vi.mock('@/lib/supabase/public', () => ({
  hasPublicSupabaseEnv: () => true,
  getPublicSupabase: () => ({ from: () => ({
    select: (fields: string) => ({ in: (key: string, values: string[]) => query(fields, key, values) }),
  }) }),
}));
vi.mock('@/lib/services/edge-prepared-browse', () => ({ readPreparedComparison: prepared }));

const game = {
  id: '655d25a2-fcb9-4c1d-bbef-52eed279f41f', slug: 'mixtape-2025',
  title: 'Mixtape (2025)', steam_app_id: 2582320, cover_image: 'cover',
};

beforeEach(() => {
  prepared.mockReset().mockResolvedValue(null);
  query.mockReset().mockResolvedValue({ data: [game] });
});

it('reads one bounded poster and preserves reviewed title and safety inputs', async () => {
  expect(await readComparisonPoster(game.slug)).toEqual({ title: 'Mixtape', slug: game.slug, coverImage: 'cover' });
  expect(query).toHaveBeenCalledExactlyOnceWith(expect.any(String), 'slug', [game.slug]);
  const fields = query.mock.calls[0][0].split(',');
  expect(fields).toEqual(expect.arrayContaining(['is_adult','release_status','description','genres','tags',
    'rawg_id','steam_app_id','igdb_id','is_featured_manual']));
  expect(fields).not.toContain('*');
});

it('respects the edition correction and manual artwork override', async () => {
  const row = { id: 'cc5b9d9a-ff11-463c-ae1b-91ec62df3b60', slug: 'mount-and-blade-ii-bannerlord',
    title: 'Bannerlord', steam_app_id: 261550,
    cover_image: 'https://images.igdb.com/igdb/image/upload/t_cover_big_2x/co5yqz.jpg' };
  query.mockResolvedValueOnce({ data: [row] }).mockResolvedValueOnce({ data: [{ ...row, is_featured_manual: true }] });
  expect((await readComparisonPoster(row.slug))?.coverImage).toContain('/261550/library_600x900');
  expect((await readComparisonPoster(row.slug))?.coverImage).toBe(row.cover_image);
});

it.each([{ is_adult: true }, { release_status: 'withdrawn' }, { slug: 'unrelated' }])(
  'rejects hidden or mismatched rows %o', async patch => {
    query.mockResolvedValueOnce({ data: [{ ...game, ...patch }] });
    expect(await readComparisonPoster(game.slug)).toBeNull();
  });

it('rechecks the slug after expired or mismatched prepared identities', async () => {
  for (const [id, expiresAt] of [[game.id, 1], ['other', Date.now() + 60000]]) {
    prepared.mockResolvedValueOnce({ ids: [id, id], expiresAt });
    query.mockResolvedValueOnce({ data: [{ ...game, title: 'Stale' }] });
    expect((await readComparisonPoster(game.slug))?.title).toBe('Mixtape');
    expect(query.mock.calls.slice(-2).map(call => call[1])).toEqual(['id', 'slug']);
  }
});

it('propagates read failures instead of rendering an unavailable game', async () => {
  query.mockResolvedValueOnce({ error: new Error('Timed out') });
  await expect(readComparisonPoster(game.slug)).rejects.toThrow('Timed out');
});
