import { afterEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { GET } from './route';

const lookup = vi.hoisted(() => vi.fn());
vi.mock('@/lib/services/public-steam-game', () => ({ loadPublicSteamGame: lookup }));
const request = (count = 5) => GET(new NextRequest('https://example.invalid/api/games/portal-2/news?count=' + count),
  { params: Promise.resolve({ slug: 'portal-2' }) });
const item = { gid: '123', appid: 620, title: 'Fixture', contents: 'Update',
  url: 'https://example.invalid/news', feedname: 'steam_community_announcements', date: 1700000000 };
function fixture(newsitems: unknown[], appid = 620) {
  lookup.mockResolvedValue({ title: 'Portal 2', steam_app_id: 620 });
  const fetch = vi.fn(async () => Response.json({ appnews: { appid, newsitems } }));
  vi.stubGlobal('fetch', fetch);
  return fetch;
}
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  lookup.mockReset();
});

it('shares the provider page across simultaneous panel sizes without retaining failed work', async () => {
  const fetch = fixture([{ ...item, appid: 730 }, { ...item, url: 'data:,bad' },
    { ...item, url: 'https://name@example.invalid/' }, { ...item, date: -1 },
    item, item, { ...item, gid: '124' }]);
  const [one, two] = await Promise.all([request(1), request(2)]);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect((await one.json()).data.news).toHaveLength(1);
  expect((await two.json()).data.news.map((n: { id: string }) => n.id)).toEqual(['123', '124']);
});

it('reports wrong identities and unusable responses without treating failures as an empty feed', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  fixture([item], 730);
  expect((await request()).status).toBe(503);
  fixture([{ ...item, appid: 730 }]);
  expect((await request()).status).toBe(503);
  fixture([]);
  expect((await (await request()).json()).data.news).toEqual([]);
});

it('never contacts Steam for hidden or unmapped games', async () => {
  const fetch = fixture([]);
  lookup.mockResolvedValueOnce(null).mockResolvedValueOnce({ title: 'Fixture', steam_app_id: null });
  expect((await request()).status).toBe(404);
  expect((await request()).status).toBe(200);
  expect(fetch).not.toHaveBeenCalled();
});
