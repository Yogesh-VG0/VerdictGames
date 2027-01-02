import { beforeEach, expect, it, vi } from 'vitest';
import { GET as feed } from './feed/route';
import { GET as popular } from './popular/route';

const snapshot = vi.hoisted(() => vi.fn());
vi.mock('@/lib/external/gx-news-cache', () => ({ loadPublicGXNews: snapshot }));
beforeEach(() => snapshot.mockReset());

it('keeps the original observation, deduplicates the outlet and strips foreign fields', async () => {
  const fetchedAt = new Date(Date.now() - 4_500_000).toISOString();
  const item = { article_id: 12, publisher_name: 'PC Gamer: News', real_url: 'https://www.pcgamer.com/controller/',
    title: 'PC Gamer Hardware Awards: The best controller of 2026', contents: 'not for distribution',
    related: [{ name: 'DualShockers', url: 'https://www.dualshockers.com/goty-best-shooter-games/' }] };
  snapshot.mockResolvedValue({ data: [null, item, item], source: 'cache', fetchedAt });
  const response = await feed();
  expect(snapshot).toHaveBeenCalledWith('news_feed');
  expect(response.headers.get('x-verdict-news-source')).toBe('durable-fallback');
  expect(response.headers.get('x-verdict-news-fetched-at')).toBe(fetchedAt);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect((await response.json()).data).toEqual([{ id: 12, title: item.title, url: item.real_url,
    publisherName: 'PC Gamer', publisherFavicon: '', image: '', related: [] }]);
});

it('rejects malformed stored rows without promoting them to a successful feed', async () => {
  for (const data of [null, {}, [], [null], [{ title: 'No source' }]]) {
    snapshot.mockResolvedValue({ data, source: 'cache' });
    expect((await popular()).status).toBe(503);
    expect(snapshot).toHaveBeenCalledWith('news_popular');
  }
});

it('labels verified latest headlines when no popular stories qualify', async () => {
  const fetchedAt = new Date(Date.now() - 70 * 60_000).toISOString();
  snapshot.mockResolvedValueOnce({ data: [], source: 'empty' }).mockResolvedValueOnce({
    data: [{ article_id: 61, publisher_name: 'PC Gamer',
      real_url: 'https://www.pcgamer.com/games/hades-2-update/',
      title: 'Hades II gets a major new update' }],
    source: 'cache', fetchedAt,
  });
  const response = await popular();
  expect(snapshot.mock.calls).toEqual([['news_popular'], ['news_feed']]);
  expect(response.status).toBe(200);
  expect(response.headers.get('x-verdict-news-feed')).toBe('latest-fallback');
  expect(response.headers.get('x-verdict-news-fetched-at')).toBe(fetchedAt);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect((await response.json()).data.map((item: { id: number }) => item.id)).toEqual([61]);
});
