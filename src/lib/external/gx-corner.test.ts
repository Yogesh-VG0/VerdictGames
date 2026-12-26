import { afterEach, expect, it, vi } from 'vitest';
import { getGXNewsFeed, getGXPopularNews, getGXTopLiked, isGXTopLikedGame } from './gxcorner';

const story = { article_id: 1, publisher_name: 'IGN', real_url: 'https://www.ign.com/latest/',
  title: 'A new game launches on Steam' };

afterEach(() => vi.unstubAllGlobals());

it('caps feed rows and prevents an invalid replacement from renewing the outage copy', async () => {
  const rows = Array.from({ length: 120 }, (_, i) => ({ ...story,
    real_url: story.real_url + i, article_id: i, title: story.title + i }));
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ news: rows }))
    .mockResolvedValueOnce(Response.json([{ ...story, real_url: 'invalid' }]));
  vi.stubGlobal('fetch', fetch);
  expect(await getGXNewsFeed()).toHaveLength(100);
  expect(await getGXPopularNews()).toEqual([]);
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('never substitutes ratings for GX likes on a failed request or a legacy durable read', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(new Response(null, { status: 503 }));
  vi.stubGlobal('fetch', fetch);
  await expect(getGXTopLiked()).rejects.toThrow('503');
  expect(fetch).toHaveBeenCalledTimes(1);
  const game = { id: '1', title: 'Game', slug: 'game', genres: [], likesCount: 10, imageSrc: '',
    releaseDate: null, url: 'https://gxcorner.games/game' };
  expect(isGXTopLikedGame(game)).toBe(true);
  expect(isGXTopLikedGame({ ...game, url: 'https://rawg.io/games/game' })).toBe(false);
  expect(isGXTopLikedGame({ ...game, likesCount: -1 })).toBe(false);
});
