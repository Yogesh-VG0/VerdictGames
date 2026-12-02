import { beforeEach, expect, it, vi } from 'vitest';
import { GET } from './route';

const { connection, loadCommunitySitemap } = vi.hoisted(() => ({
  connection: vi.fn(), loadCommunitySitemap: vi.fn(),
}));
vi.mock('next/server', () => ({ connection }));
vi.mock('@/lib/services/sitemap', () => ({ loadCommunitySitemap }));

beforeEach(() => vi.resetAllMocks());

it('serves the current public list and profile URLs without caching them', async () => {
  loadCommunitySitemap.mockResolvedValue({
    listPages: [{ url: 'https://www.verdict.games/lists/public-list' }],
    profilePages: [{ url: 'https://www.verdict.games/profile/public-user' }],
  });
  const response = await GET();
  expect(connection).toHaveBeenCalledOnce();
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('no-store');
  const xml = await response.text();
  expect(xml).toContain('/lists/public-list');
  expect(xml).toContain('/profile/public-user');
  expect(xml).not.toContain('/game/');
});

it('propagates a retryable failure without publishing a partial inventory', async () => {
  loadCommunitySitemap.mockRejectedValue(new Error('source lookup failed'));
  const response = await GET();
  expect(response.status).toBe(503);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(response.headers.get('retry-after')).toBe('60');
  expect(await response.text()).not.toContain('<urlset');
});
