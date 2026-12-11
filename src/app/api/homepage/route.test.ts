import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const load = vi.hoisted(() => vi.fn());
vi.mock('@/lib/services/homepage', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/services/homepage')>(),
  loadHomepageDataWithStatus: load,
}));
import { GET } from './route';

describe('homepage failure cache boundary', () => {
  beforeEach(() => load.mockReset());
  afterEach(() => vi.restoreAllMocks());
  it('prevents successful hero responses from outliving the source visibility check', async () => {
    load.mockResolvedValue({ data: { hero: ['game'], trending: [] }, degraded: false });
    const response = await GET();
    expect(response.status).toBe(200);
    for (const name of ['Cache-Control', 'CDN-Cache-Control', 'Vercel-CDN-Cache-Control']) {
      expect(response.headers.get(name)).toContain('no-store');
    }
    const body = await response.text();
    expect(response.headers.get('Server-Timing')).toContain('serialization;dur=');
    expect(response.headers.get('Server-Timing')).toContain(`response_bytes;desc="${Buffer.byteLength(body)}"`);
  });
  it('caps both freshness and stale serving at the activity evidence deadline', async () => {
    const now = Date.parse('2026-12-08T00:00:00Z');
    vi.spyOn(Date, 'now').mockReturnValue(now);
    const popular = {
      slug: 'example', steamAppId: 10, coverImage: '/cover.jpg', trendingReason: 'Popular Now',
      currentPlayers: 5_000, playersUpdatedAt: new Date(now - 86_400_000 + 420_000).toISOString(),
    };
    load.mockResolvedValue({ data: { hero: [], trending: [popular, { ...popular, slug: 'expired',
      playersUpdatedAt: new Date(now - 86_400_001).toISOString() }] }, degraded: false });
    const response = await GET();
    expect(response.headers.get('Cache-Control')).toBe('s-maxage=300, stale-while-revalidate=120');
    expect((await response.json()).data.trending).toEqual([popular]);
  });
  it('serves available cold-cache sections without caching failed sections', async () => {
    load.mockResolvedValue({ data: { hero: ['game'], trending: [], topRated: [] }, degraded: true });
    const response = await GET();
    expect(response.status).toBe(200);
    expect((await response.json()).data.hero).toEqual(['game']);
    for (const name of ['Cache-Control', 'CDN-Cache-Control', 'Vercel-CDN-Cache-Control']) {
      expect(response.headers.get(name)).toContain('no-store');
    }
  });
  it('returns an uncached recoverable service error for a complete cold outage', async () => {
    load.mockResolvedValue({ data: { hero: [], trending: [], topRated: [] }, degraded: true });
    const response = await GET();
    expect(response.status).toBe(503);
    expect(response.headers.get('Vercel-CDN-Cache-Control')).toContain('no-store');
    expect((await response.json()).success).toBe(false);
  });
});
