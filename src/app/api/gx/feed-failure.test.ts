import { describe, expect, it, vi } from 'vitest';

const feeds = vi.hoisted(() => ({ deals: vi.fn(), free: vi.fn(), top: vi.fn() }));
vi.mock('@/lib/services/gx-feeds', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/services/gx-feeds')>(),
  GX_FEEDS_REVALIDATE_SECONDS: 300,
  GX_FEEDS_API_CACHE_CONTROL: 's-maxage=300',
  loadGXDeals: feeds.deals,
  loadGXFreeToPlay: feeds.free,
  loadGXTopGames: feeds.top,
}));

import { GET as deals } from './deals/route';
import { GET as free } from './free-to-play/route';
import { GET as top } from './top-games/route';

describe('public feed outcomes', () => {
  it.each([[free, feeds.free], [top, feeds.top]])(
    'serves provider data and keeps a temporary failure out of shared caches', async (route, load) => {
      load.mockResolvedValueOnce([{ id: 'saved-listing' }]).mockRejectedValueOnce(new Error('upstream unavailable'));
      const healthy = await route();
      expect(healthy.status).toBe(200);
      expect((await healthy.json()).data).toEqual([{ id: 'saved-listing' }]);
      const unavailable = await route();
      expect(unavailable.status).toBe(503);
      expect(unavailable.headers.get('cache-control')).toContain('no-store');
      expect(await unavailable.json()).toMatchObject({ success: false });
    }
  );

  it('keeps the Deals payload stable and reports its provider observation time', async () => {
    const data = [{ id: 'saved-listing' }];
    const fetchedAt = new Date(Date.now() - 60_000).toISOString();
    feeds.deals.mockResolvedValueOnce({ data, source: 'cache', fetchedAt })
      .mockRejectedValueOnce(new Error('upstream unavailable'));
    const healthy = await deals();
    expect(healthy.status).toBe(200);
    expect((await healthy.json()).data).toEqual(data);
    expect(healthy.headers.get('x-verdict-deals-source')).toBe('durable-cache');
    expect(healthy.headers.get('x-verdict-deals-fetched-at')).toBe(fetchedAt);
    expect(healthy.headers.get('cache-control')).toContain('s-maxage=300');
    const unavailable = await deals();
    expect(unavailable.status).toBe(503);
    expect(unavailable.headers.get('cache-control')).toContain('no-store');
    expect(unavailable.headers.get('x-verdict-deals-fetched-at')).toBeNull();
  });
});
