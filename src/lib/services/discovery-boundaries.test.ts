import {beforeEach,describe,expect,it,vi} from 'vitest';
const state=vi.hoisted(()=>({search:vi.fn(),detail:vi.fn(),row:null as unknown}));
vi.mock('next/cache',()=>({unstable_cache:(fn:unknown)=>fn}));
vi.mock('react',()=>({cache:(fn:unknown)=>fn}));
vi.mock('@/lib/external/rawg',()=>({searchRawg:state.search,getRawgGame:state.detail,getRawgScreenshots:async()=>[],getRawgStoreLinks:async()=>[],mapRawgPlatforms:()=>[],extractSteamAppId:()=>null,extractPlayStoreUrl:()=>null}));
vi.mock('@/lib/supabase/public',async importOriginal=>({...await importOriginal<typeof import('@/lib/supabase/public')>(),hasPublicSupabaseEnv:()=>true,getPublicSupabase:()=>({from:()=>{
 const query:Record<string,unknown>={};for(const method of ['select','or','gte','gt','lte','not','neq','order','range','abortSignal','contains','eq'])query[method]=()=>query;
 query.maybeSingle=async()=>({data:state.row,error:null});query.then=(resolve:(value:unknown)=>unknown)=>Promise.resolve({data:[],error:null}).then(resolve);return query;
}})}));
import {loadSearchResults} from './search';
import {loadGameDetail} from './game-detail';
import {isUpcomingCuratedListGame} from '@/lib/utils/curatedLists';
import type {GameRow} from '@/lib/supabase/types';
const provider=(id:number,name:string)=>({id,name,slug:`game-${id}`,released:'2099-01-01',rating:0,ratings_count:0,genres:[],tags:[],platforms:[]});
describe('consistent discovery content and release boundaries',()=>{
 beforeEach(()=>{state.search.mockReset();state.detail.mockReset();state.row=null;});
 it('keeps explicit content and add-ons out of RAWG search fallback and does not invent upcoming scores',async()=>{
  state.search.mockResolvedValue({results:[{...provider(1,'Grand Theft Auto VI'),tags:[{name:'Nudity'}]},provider(2,'Hentai Clicker'),provider(3,'Adventure Soundtrack')]});
  const result=await loadSearchResults({query:'new title',platform:'All',genre:'',year:'',monetization:'All',sort:'relevance',page:1});
  expect(result.items.map(row=>row.title)).toEqual(['Grand Theft Auto VI']);
  expect(result.items[0]).toMatchObject({score:0,isPreview:true,isProvisional:true,verdictLabel:'COMING SOON',scoreSource:'rawg'});
 });
 it('keeps provider previews unscored and separates remakes even with identical titles',async()=>{
  vi.stubEnv('RAWG_API_KEY','fixture');
  try {
   const remake={...provider(1019942,'The Legend of Zelda: Ocarina of Time'),slug:'the-legend-of-zelda-ocarina-of-time-2',
    released:'2026-11-05',rating:4.79,ratings_count:21,metacritic:96,description_raw:'A new adventure.'};
   const original={...remake,id:42,slug:'the-legend-of-zelda-ocarina-of-time',released:'1998-11-21'};
   state.search.mockResolvedValue({results:[original,remake]});
   state.detail.mockResolvedValue(remake);
   vi.useFakeTimers({toFake:['Date']});
   vi.setSystemTime(new Date('2026-12-23T15:00Z'));
   const expected={score:0,verdictLabel:'NOT YET RATED',isPreview:true,isProvisional:false,
     scoreSource:'rawg',rawgRating:4.79,rawgMetacritic:96,reviewCount:21,platforms:['Nintendo Switch 2']};
   const result=await loadSearchResults({query:'ocarina',platform:'All',genre:'',year:'',monetization:'All',sort:'relevance',page:1});
   expect(result.items.map(row=>row.rawgId)).toEqual([42,1019942]);
   expect(result.items[1]).toMatchObject(expected);
   expect(await loadGameDetail({slug:remake.slug})).toMatchObject({status:'ok',game:expected});
   state.detail.mockResolvedValue(original);
   expect((await loadGameDetail({slug:remake.slug,rawgId:remake.id})).status).toBe('not-found');
  } finally {vi.unstubAllEnvs();vi.useRealTimers();}
 });
 it('rejects an explicit provider detail before fetching screenshots and store links',async()=>{
  state.search.mockResolvedValue({results:[provider(2,'Hentai Clicker')]});state.detail.mockResolvedValue({...provider(2,'Hentai Clicker'),description_raw:''});
  expect((await loadGameDetail({slug:'game-2'})).status).toBe('not-found');
 });
 it('does not let a known full release remain in an upcoming collection because of old tags or flags',()=>{
  const row={release_status:'released',release_date:'2020-01-01',tags:['Early Access'],genres:[],is_provisional:true,verdict_label:'COMING SOON'} as unknown as GameRow;
  expect(isUpcomingCuratedListGame(row)).toBe(false);
  expect(isUpcomingCuratedListGame({...row,release_status:'early_access',is_provisional:false,verdict_label:'WORTH IT'})).toBe(true);
 });
 it('renders a matching provider overview from the canonical game record', async () => {
  const description = 'Legacy Adventure follows an expedition across a lost city.';
  state.row = {
   id: 'legacy-1', slug: 'legacy-adventure', title: 'Legacy Adventure', release_status: null,
   release_date: '2024-05-22', is_provisional: false, steam_app_id: 123, steam_total_count: 900,
   platforms: ['PC'], genres: ['Adventure'], tags: [],
   description: 'Legacy Adventure is an upcoming adventure game.', igdb_summary: description,
  };
  const detail = await loadGameDetail({ slug: 'legacy-adventure' });
  expect(detail).toMatchObject({ status: 'ok', game: { description, releaseStatus: undefined } });
 });
});
it('makes no provider search on a production miss even with a key',async()=>{
 vi.stubEnv('NODE_ENV','production');vi.stubEnv('RAWG_API_KEY','fixture');
 try{
  state.search.mockClear();
  const result=await loadSearchResults({query:'no such title',platform:'All',genre:'',year:'',monetization:'All',sort:'relevance',page:1});
  expect(result.items).toEqual([]);
  expect(state.search).not.toHaveBeenCalled();
 }finally{vi.unstubAllEnvs();}
});
