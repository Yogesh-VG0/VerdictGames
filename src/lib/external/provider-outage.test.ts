import {NextRequest} from 'next/server';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {GET as achievements} from '@/app/api/games/[slug]/achievements/route';
import {GET as requirements} from '@/app/api/games/[slug]/system-requirements/route';
import {cardPortraits,cardBackdrop} from '@/lib/utils/artwork';
import {gxFetchWithCache,gxFetchCalendarMonthSnapshot} from './gx-cache';
import {collectGXSnapshot} from './gx-publisher';
import {loadPublicGXNews} from './gx-news-cache';

const state=vi.hoisted(()=>({read:vi.fn(),write:vi.fn(),game:vi.fn(),gx:vi.fn(),remote:vi.fn()}));
vi.mock('@/lib/supabase/server',()=>({getServerSupabase:()=>({from:(table:string)=>{
  let id:string;
  const query={select:()=>query,eq:(_:string,value:string)=>{id=value;return query;},abortSignal:()=>query,
    maybeSingle:()=>state.read(table,id),upsert:(data:unknown)=>({abortSignal:()=>state.write(data)})};
  return query;
}})}));
vi.mock('@/lib/supabase/public',()=>({hasPublicSupabaseEnv:()=>true}));
vi.mock('@/lib/services/public-steam-game',()=>({loadPublicSteamGame:state.game}));
vi.mock('next/cache',()=>({unstable_cache:(read:unknown)=>read}));
vi.mock('./gxcorner',()=>({
  getGXCalendar:state.gx,getGXNewsFeed:state.gx,getGXPopularNews:state.gx,
  getGXHighlights:state.gx,getGXDeals:state.gx,getGXTopGames:state.gx,getGXTopLiked:state.gx,
  isGXTopLikedGame:()=>true,
}));

beforeEach(()=>{
  vi.useFakeTimers({toFake:['Date']});
  vi.setSystemTime(Date.UTC(2027,0,4));
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL','http://localhost');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY','fixture');
  vi.stubEnv('VERDICT_SAVED_GX_FEEDS','1');
  vi.stubEnv('VERDICT_SAVED_STEAM_PANELS','1');
  vi.stubGlobal('fetch',state.remote.mockRejectedValue(new Error('providers offline')));
  state.gx.mockRejectedValue(new Error('GX offline'));
});
afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();vi.unstubAllEnvs();vi.resetAllMocks();});

it('preserves saved records during simultaneous provider outage, distinguishes absent panels and recovers',async()=>{
  const slug='offline-game';
  const req=new NextRequest('https://example.test/api/games/'+slug+'/achievements');
  const ctx={params:Promise.resolve({slug})};
  state.game.mockResolvedValue({slug,id:'saved',steam_app_id:12,title:'Offline Game'});
  const before=Date.now();
  const fetchedAt=new Date(before-90*60000).toISOString();
  let recovered=false;
  state.read.mockImplementation((table,key)=>{
    if(table==='discovery_groups')return {data:{payload:{id:'saved',slug,app:12,version:1,
      source:'steam',at:Date.now(),...(recovered?{}:{achievementStatus:'unavailable'}),
      fields:{news:[],requirements:{pc:{minimum:'saved'}},achievements:recovered?{total:0,achievements:[]}:null}}}};
    if(table==='gx_calendar_month_snapshots')return {data:{payload:[{title:'Release',releaseDate:'2027-01-14'}],snapshot_version:2,fetched_at:fetchedAt}};
    return {data:{payload:[{article_id:'1',title:recovered?'Updated':'Saved'}],fetched_at:recovered?new Date().toISOString():fetchedAt,feed_key:key}};
  });
  const [a,b,news,month,deals]=await Promise.all([achievements(req,ctx),requirements(req,ctx),
    loadPublicGXNews('news_feed'),gxFetchCalendarMonthSnapshot('2027-01',state.gx),
    gxFetchWithCache('deals',state.gx,3600000)]);
  expect(a.status).toBe(503);
  expect((await b.json()).data.requirements.pc.minimum).toBe('saved');
  expect(news).toMatchObject({source:'cache',fetchedAt});
  expect(month).toMatchObject({source:'snapshot',fetchedAt,items:[{title:'Release'}]});
  expect(deals.source).toBe('cache');
  expect(state.read.mock.calls.filter(([table])=>table==='discovery_groups')).toHaveLength(1);
  state.game.mockResolvedValueOnce(null);
  expect((await achievements(req,ctx)).status).toBe(404);
  vi.setSystemTime(before+31*60000);
  expect((await loadPublicGXNews('news_feed')).source).toBe('empty');
  recovered=true;
  expect((await loadPublicGXNews('news_feed')).data[0].title).toBe('Updated');
  expect((await achievements(req,ctx)).status).toBe(200);
  expect(state.gx).not.toHaveBeenCalled();
  expect(state.remote).not.toHaveBeenCalled();
  expect(state.write).not.toHaveBeenCalled();
});

it('never falls back to network on a saved-only miss or invalid snapshot',async()=>{
  state.read.mockResolvedValue({data:null});
  for(const key of ['deals','top_games','top_liked','highlights','news_feed','news_popular'] as const)
    expect((await gxFetchWithCache(key,state.gx)).source).toBe('empty');
  expect((await gxFetchCalendarMonthSnapshot('2027-04',state.gx)).feedAvailable).toBe(false);
  expect(state.gx).not.toHaveBeenCalled();
  expect(state.write).not.toHaveBeenCalled();
});

it('does not credit a failed publication or replace valid data with an empty result',async()=>{
  await expect(collectGXSnapshot('highlights',async()=>false)).rejects.toThrow('slot');
  expect(state.gx).not.toHaveBeenCalled();
  state.gx.mockResolvedValueOnce([]).mockResolvedValue([{id:'1',title:'New'}]);
  await expect(collectGXSnapshot('highlights',async()=>true)).rejects.toThrow('Unusable');
  expect(state.write).not.toHaveBeenCalled();
  state.write.mockResolvedValueOnce({error:new Error('db offline')}).mockResolvedValue({error:null});
  await expect(collectGXSnapshot('highlights',async()=>true)).rejects.toThrow('publication');
  expect(await collectGXSnapshot('highlights',async()=>true)).toMatchObject({count:1});
});

it('uses only saved artwork from the same record when the preferred CDN is unavailable',()=>{
  const igdb='https://images.igdb.com/igdb/image/upload/t_cover_big_2x/co4ha1.jpg';
  const steam='https://cdn.akamai.steamstatic.com/steam/apps/261550/library_600x900_2x.jpg';
  const wide='https://media.rawg.io/media/games/845/84539f8f33fea2c753cca0ce3a6d168f.jpg';
  expect(cardPortraits(steam,igdb,wide)).toEqual({image:igdb,alternate:steam});
  expect(cardBackdrop(igdb,steam,wide)).toBe(wide);
  expect(cardBackdrop('https://images.igdb.com.example.test/image.jpg')).toBeNull();
  expect(state.remote).not.toHaveBeenCalled();
});

it('uses one scheduled provider read for all valid rolling calendar months',async()=>{
  state.read.mockResolvedValue({data:null});
  state.write.mockResolvedValue({error:null});
  state.gx.mockResolvedValue(['2027-01-14','2027-02-03'].map(release=>({
    release,platforms:[],game:{title:'Fixture release',slug:'fixture',genres:[],platforms:[]},
  })));
  const saved=await collectGXSnapshot('calendar',async()=>true);
  expect(saved.stored).toEqual(['2027-01','2027-02']);
  expect(state.gx).toHaveBeenCalledTimes(1);
  expect(state.write).toHaveBeenCalledTimes(2);
});
