import { expect, it, vi } from 'vitest';
import { loadSteamReviews } from './steam-reviews';

const { loadGame, readExcerpts } = vi.hoisted(() => ({ loadGame: vi.fn(), readExcerpts: vi.fn() }));

vi.mock('next/cache', () => ({ unstable_cache: (read: unknown) => read }));
vi.mock('./public-steam-game', () => ({ loadPublicSteamGame: loadGame }));
vi.mock('@/lib/supabase/public', () => ({
  getPublicSupabase() {
    const query = {
      select: () => query, eq: () => query, order: () => query, limit: () => query,
      abortSignal: readExcerpts,
    };
    return { from: () => query };
  },
}));

it.each([[null, null], [1, null], [50, 50]])('maps stored review total %s to %s independently of the excerpt count', async (stored, expected) => {
  loadGame.mockResolvedValue({ id: 'game-id', steam_app_id: 12345, steam_total_count: stored });
  readExcerpts.mockResolvedValue({ data: [{ id: 'first' }, { id: 'second' }], error: null });

  const result = await loadSteamReviews('test-game', 1);

  expect(result.reviews.map(review => review.id)).toEqual(['first']);
  expect(result.total).toBe(expected);
});

it('suppresses cached base-game reviews for the Shadowkeep expansion only', async () => {
  loadGame.mockResolvedValue({ id: 'game-id', steam_app_id: 1085660, steam_total_count: 100 });
  readExcerpts.mockResolvedValue({ data: [{ id: 'base-excerpt' }], error: null });
  expect(await loadSteamReviews('destiny-2-shadowkeep')).toMatchObject({
    reviews: [], total: null, steamAppId: null, source: 'empty',
  });
  expect(await loadSteamReviews('destiny-2')).toMatchObject({
    steamAppId: 1085660, total: 100, reviews: [{ id: 'base-excerpt' }],
  });
});
