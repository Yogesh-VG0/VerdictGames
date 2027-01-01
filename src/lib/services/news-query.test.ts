import { afterEach, expect, it, vi } from 'vitest';
import { getGXNewsSnapshot } from '@/lib/api';
import { combineNews } from './news-query';
import { publicFeedCacheControl } from './gx-feed-freshness';

afterEach(() => vi.unstubAllGlobals());

it.each([
  ['https://verdict-games-test-verdict-games-team.vercel.app', 'same-origin'],
  ['https://www.verdict.games', 'omit'],
  ['https://verdict-games-test-verdict-games-team.vercel.app.invalid', 'omit'],
])('requests public news safely from %s', async (origin, credentials) => {
  vi.stubGlobal('window', {});
  vi.stubGlobal('location', { origin });
  const send = vi.fn(async () => Response.json({ success: true, data: [] }));
  vi.stubGlobal('fetch', send);
  await getGXNewsSnapshot('feed');
  expect(send).toHaveBeenCalledWith('/api/gx/news/feed', expect.objectContaining({ credentials, redirect: 'error' }));
});

it('shows the first feed while waiting and tracks failure separately from loading', () => {
  const articles = [{ id: 1, title: 'New Steam release revealed', url: 'https://www.pcgamer.com/release/',
    publisherName: 'PC Gamer', image: '', publisherFavicon: '', related: [] }];
  const first = { articles, fetchedAt: Date.now(), saved: false };
  expect(combineNews(undefined, first, false)).toMatchObject({ articles: [{ id: 1 }], partial: false });
  expect(combineNews(first, undefined, true)).toMatchObject({ articles: [{ id: 1 }], partial: true });
  const older = { ...first, fetchedAt: first.fetchedAt - 3600001 };
  expect(combineNews(first, older, false)).toMatchObject({
    articles: [{ id: 1 }], partial: false, checkedAt: older.fetchedAt, saved: true,
  });
  expect(combineNews(undefined, undefined, true)).toBeUndefined();
});

it('only increases shared news freshness within the original hour', () => {
  const now = Date.now();
  const observed = new Date(now).toISOString();
  expect(publicFeedCacheControl(observed, now)).toContain('s-maxage=300,');
  expect(publicFeedCacheControl(observed, now, 'news')).toBe('public, s-maxage=900, stale-while-revalidate=60');
  expect(publicFeedCacheControl(observed, now + 3595000, 'news')).toBe('public, s-maxage=5');
  expect(publicFeedCacheControl(observed, now + 3600000, 'news')).toBe('no-store');
});

it.each([403,404,429,503])('does not retry denied, missing or throttled feeds (%i)', async status => {
  const send=vi.fn(async()=>new Response(null,{status,headers:{'retry-after':'90'}}));
  vi.stubGlobal('fetch',send);
  await expect(getGXNewsSnapshot('feed')).rejects.toThrow();
  expect(send).toHaveBeenCalledTimes(1);
});
it('recovers one transient gateway fault inside the same read', async()=>{
  const send=vi.fn().mockResolvedValueOnce(new Response(null,{status:502}))
    .mockResolvedValueOnce(Response.json({success:true,data:[]}));
  vi.stubGlobal('fetch',send);
  await getGXNewsSnapshot('popular');
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[1][1].signal).toBe(send.mock.calls[0][1].signal);
});
