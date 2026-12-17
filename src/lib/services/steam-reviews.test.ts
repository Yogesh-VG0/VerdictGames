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
  readExcerpts.mockResolvedValue({ data: [{ id: 'first', steam_app_id: 12345 }, { id: 'second', steam_app_id: 12345 }], error: null });

  const result = await loadSteamReviews('test-game', 1);

  expect(result.reviews.map(review => review.id)).toEqual(['first']);
  expect(result.total).toBe(expected);
});

it('suppresses cached base-game reviews for the Shadowkeep expansion only', async () => {
  loadGame.mockResolvedValue({ id: 'game-id', steam_app_id: 1085660, steam_total_count: 100 });
  readExcerpts.mockResolvedValue({ data: [{ id: 'base-excerpt', steam_app_id: 1085660 }], error: null });
  expect(await loadSteamReviews('destiny-2-shadowkeep')).toMatchObject({
    reviews: [], total: null, steamAppId: null, source: 'empty',
  });
  expect(await loadSteamReviews('destiny-2')).toMatchObject({
    steamAppId: 1085660, total: 100, reviews: [{ id: 'base-excerpt' }],
  });
});

it('rejects prior mappings and cannot promote a partial or future observation to fresh',async()=>{
  loadGame.mockResolvedValue({id:'new-game',steam_app_id:9012,steam_total_count:8});
  for(const fetched_at of [null,'bad',new Date(Date.now()+60000).toISOString(),new Date(Date.now()-80*3600000).toISOString()]){
    readExcerpts.mockResolvedValue({data:[
      {id:'wrong',steam_app_id:1234},
      {id:'recent',steam_app_id:9012,fetched_at:new Date().toISOString()},
      {id:'older',steam_app_id:9012,fetched_at}
    ]});
    const result=await loadSteamReviews('new-title');
    expect(result.reviews.map(r=>r.id)).toEqual(['recent','older']);
    expect(result.cache?.isStale).toBe(true);
  }
});
