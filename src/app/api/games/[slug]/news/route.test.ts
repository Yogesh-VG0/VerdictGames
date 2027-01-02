import { afterEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { getSteamNews } from '@/lib/external/steam';
import { GET } from './route';

const read=vi.hoisted(()=>vi.fn());
vi.mock('@/lib/supabase/server',()=>({getServerSupabase:()=>({from:()=>({select:()=>({eq:()=>({abortSignal:()=>({maybeSingle:read})})})})})}));
let generation=0;
const lookup = vi.hoisted(() => vi.fn());
vi.mock('@/lib/services/public-steam-game', () => ({ loadPublicSteamGame: lookup }));
const request = (count = 5) => GET(new NextRequest('https://example.invalid/api/games/portal-2/news?count=' + count),
  { params: Promise.resolve({ slug: 'portal-2' }) });
const item = { gid: '123', appid: 620, title: 'Fixture', contents: 'Update',
  url: 'https://example.invalid/news', feedname: 'steam_community_announcements', date: 1700000000 };
async function fixture(newsitems: unknown[], appid = 620) {
  vi.stubEnv('VERDICT_SAVED_STEAM_PANELS','1');
  const id='portal-'+(++generation);
  lookup.mockResolvedValue({ id,title: 'Portal 2', steam_app_id: 620 });
  const fetch = vi.fn(async () => Response.json({ appnews: { appid, newsitems } }));
  vi.stubGlobal('fetch', fetch);
  const news=await getSteamNews(620,20,600).catch(()=>null);
  expect(fetch).toHaveBeenCalledTimes(1);
  const offline=vi.fn(()=>{throw Error('visitor made an outbound request');});
  vi.stubGlobal('fetch',offline);
  read.mockResolvedValue({data:news?{payload:{version:1,source:'steam',id,app:620,slug:'portal-2',at:Date.now(),
    fields:{news,requirements:null,achievements:{total:0,achievements:[]}}}}:null});
  return offline;
}
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  lookup.mockReset();
  read.mockReset();
});

it('shares the saved provider page across simultaneous panel sizes without retaining failed work', async () => {
  const fetch = await fixture([{ ...item, appid: 730 }, { ...item, url: 'data:,bad' },
    { ...item, url: 'https://name@example.invalid/' }, { ...item, date: -1 },
    item, item, { ...item, gid: '124' }]);
  const [one, two] = await Promise.all([request(1), request(2)]);
  expect(fetch).not.toHaveBeenCalled();
  expect(read).toHaveBeenCalledTimes(1);
  expect((await one.json()).data.news).toHaveLength(1);
  expect((await two.json()).data.news.map((n: { id: string }) => n.id)).toEqual(['123', '124']);
});

it('reports wrong identities and unusable responses without treating failures as an empty feed', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  await fixture([item], 730);
  expect((await request()).status).toBe(503);
  await fixture([{ ...item, appid: 730 }]);
  expect((await request()).status).toBe(503);
  await fixture([]);
  expect((await (await request()).json()).data.news).toEqual([]);
});

it('never contacts Steam for hidden or unmapped games', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch',fetch);
  lookup.mockResolvedValueOnce(null).mockResolvedValueOnce({ title: 'Fixture', steam_app_id: null });
  expect((await request()).status).toBe(404);
  expect((await request()).status).toBe(200);
  expect(fetch).not.toHaveBeenCalled();
});

it('preserves the coalesced news read until saved panels have coverage',async()=>{
  vi.stubEnv('VERDICT_SAVED_STEAM_PANELS','0');
  lookup.mockResolvedValue({id:'legacy',title:'Portal 2',steam_app_id:620});
  const provider=vi.fn(async()=>Response.json({appnews:{appid:620,newsitems:[item]}}));
  vi.stubGlobal('fetch',provider);
  const responses=await Promise.all([request(1),request(2)]);
  expect(provider).toHaveBeenCalledTimes(1);
  expect(read).not.toHaveBeenCalled();
  for(const response of responses)expect((await response.json()).data.news).toHaveLength(1);
});

it('prefers verified saved news and preserves source time during gradual coverage',async()=>{
  const provider=await fixture([item]);
  vi.stubEnv('VERDICT_SAVED_STEAM_PANELS','prefer');
  const response=await request();
  expect(response.status).toBe(200);
  const data=(await response.json()).data;
  expect(data).toMatchObject({source:'steam',steamAppId:620});
  expect(data.observedAt).toBeTruthy();
  expect(provider).not.toHaveBeenCalled();
});

it('retains verified live news for a game whose scheduled panel does not exist',async()=>{
  vi.stubEnv('VERDICT_SAVED_STEAM_PANELS','prefer');
  lookup.mockResolvedValue({id:'not-yet-collected',title:'Portal 2',steam_app_id:620});
  read.mockResolvedValue({data:null});
  const provider=vi.fn(async()=>Response.json({appnews:{appid:620,newsitems:[item]}}));
  vi.stubGlobal('fetch',provider);
  const [one,two]=await Promise.all([request(1),request(2)]);
  expect(read).toHaveBeenCalledTimes(1);
  expect(provider).toHaveBeenCalledTimes(1);
  expect(one.status).toBe(200);
  expect(two.status).toBe(200);
  expect((await one.json()).data).not.toHaveProperty('observedAt');
});