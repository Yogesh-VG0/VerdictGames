import { afterEach, describe, expect, it, vi } from 'vitest';

const { from } = vi.hoisted(() => ({ from: vi.fn() }));
vi.mock('next/cache', () => ({ unstable_cache: (read: unknown) => read }));
vi.mock('@/lib/supabase/public', () => ({ getPublicSupabase: () => ({ from }) }));
vi.mock('@/lib/services/game-detail', () => ({ GAME_DETAIL_SLUG_REDIRECTS: {} }));
import { loadSitemap } from './sitemap';

describe('cold sitemap reads', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    from.mockReset();
  });

  it('coalesces concurrent catalogue scans and retries after a failed scan', async () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://fixture.invalid');
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'fixture');
    vi.stubEnv('SITEMAP_SNAPSHOT_ENABLED', 'false');
    let rejectGames = true;
    from.mockImplementation((table: string) => {
      const query = {
        select: () => query, order: () => query, eq: () => query, limit: () => query,
        abortSignal: async () => table === 'games' && rejectGames
          ? { data: null, error: new Error('Timed out') }
          : { data: [], error: null },
      };
      return query;
    });
    const failed = await Promise.allSettled([loadSitemap(), loadSitemap(), loadSitemap()]);
    expect(failed.every(result => result.status === 'rejected')).toBe(true);
    expect(from.mock.calls.map(([table]) => table)).toEqual(['games', 'lists', 'profiles']);
    rejectGames = false;
    const a = await Promise.all([loadSitemap(), loadSitemap(), loadSitemap()]);
    expect(a[0].length).toBeGreaterThan(0);
    expect(a).toEqual([a[0], a[0], a[0]]);
    expect(from).toHaveBeenCalledTimes(6);
  });
});
