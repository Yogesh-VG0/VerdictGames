import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import type {RawgListGameItem} from '@/lib/api';
import type {SearchGamesState} from '@/lib/search';
import {SEARCH_GENRE_OPTIONS} from '@/lib/search';
import {CANONICAL_PLATFORMS} from '@/lib/utils/platform';
const mocks=vi.hoisted(()=>({explore:vi.fn()}));
vi.mock('./explore',()=>({loadExplore:mocks.explore}));
import {loadUpcomingSearch,mergeUpcomingCards,upcomingCard} from './upcoming-search';
const state:SearchGamesState={query:'',platform:'All',genre:'',year:'',monetization:'All',sort:'upcoming',page:1};
function item(id:number,override:Partial<RawgListGameItem>={}):RawgListGameItem{return {rawgId:id,slug:`future-${id}`,name:`Future Game ${id}`,released:'2027-03-20',tba:false,image:'https://images.igdb.com/co123.jpg',rating:4,ratingsCount:500,metacritic:90,added:90000,toplay:5000,playing:200,owned:10000,platforms:['PC'],genres:['Adventure'],screenshots:[],clip:null,...override};}
describe('Upcoming discovery and catalogue union',()=>{
 beforeEach(()=>{mocks.explore.mockReset();vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date('2026-11-19T10:00:00Z'));});
 afterEach(()=>vi.useRealTimers());
 it.each(CANONICAL_PLATFORMS.flatMap(platform=>SEARCH_GENRE_OPTIONS.map(genre=>({platform,genre}))))
 ('applies $platform / $genre with year and price without requiring reviews',({platform,genre})=>{
   const game=upcomingCard(item(10,{platforms:[platform],genres:[genre],monetization:'Free',ratingsCount:0,rating:0}));
   const selected={...state,platform,genre,year:'2027',monetization:'Free' as const};
   expect(mergeUpcomingCards([],[game],selected)).toEqual([game]);
   expect(mergeUpcomingCards([],[game],{...selected,year:'2026'})).toEqual([]);
   expect(mergeUpcomingCards([],[game],{...selected,monetization:'Paid'})).toEqual([]);
 });
 it('includes a signed Switch 2 catalogue game in its exact filter without needing a RAWG identity',()=>{
  const sequel={...upcomingCard(item(0,{catalogueId:'switch-2-id',name:'Console Sequel',platforms:['Nintendo Switch 2'],metricSource:'catalogue'})),rawgId:undefined};
  const original=upcomingCard(item(1,{name:'Console Original',platforms:['Nintendo Switch']}));
  expect(mergeUpcomingCards([sequel],[original],{...state,platform:'Nintendo Switch 2'})).toEqual([sequel]);
  expect(mergeUpcomingCards([sequel],[original],{...state,platform:'Nintendo Switch'})).toHaveLength(2);
 });
 it('keeps the reviewed Nintendo catalogue identity when its exact RAWG preview is also present',()=>{
  const provider=item(1019941,{slug:'metroid-ravenous',name:'Metroid Ravenous',released:'2027-01-28',platforms:['Nintendo Switch 2']});
  const preview=upcomingCard(provider);
  const catalogue={...upcomingCard({...provider,catalogueId:'fs-metroid',metricSource:'catalogue'}),rawgId:undefined};
  const switch2={...state,platform:'Nintendo Switch 2' as const};
  expect(mergeUpcomingCards([],[preview],switch2)).toEqual([preview]);
  expect(mergeUpcomingCards([catalogue],[preview],switch2)).toEqual([catalogue]);
 });
 it('paginates the complete discovery feed rather than limiting Upcoming to local rows',async()=>{
  const records=Array.from({length:55},(_,i)=>item(i));
  mocks.explore.mockImplementation(async(_type:string,page:number,size:number)=>({items:records.slice((page-1)*size,page*size),count:55,source:'rawg',degraded:false}));
  const ids:string[]=[];
  for(let page=1;page<=3;page++){
   const response=await loadUpcomingSearch({...state,page},Promise.resolve({cards:[],totalIsExact:true}));
   expect(response.total).toBe(55);expect(response.totalIsExact).toBe(true);ids.push(...response.items.map(game=>game.id));
  }
  expect(ids).toHaveLength(55);expect(new Set(ids).size).toBe(55);
  expect(mocks.explore.mock.calls.map(([, page, size]) => [page, size])).toEqual([[1, 1000], [1, 1000], [1, 1000]]);
 });
 it('applies title, tag/genre, announced platform, year and known price together',()=>{
  const horror=upcomingCard(item(1,{name:'Moon Mystery',platforms:['PlayStation 5'],tags:['Horror'],monetization:'Paid'}));
  const other=upcomingCard(item(2,{platforms:['PC']}));
  expect(mergeUpcomingCards([],[horror,other],{...state,query:'moon',platform:'PlayStation 5',genre:'Horror',year:'2027',monetization:'Paid'})).toEqual([horror]);
  expect(mergeUpcomingCards([],[horror,other],{...state,year:'2026'})).toEqual([]);
  expect(mergeUpcomingCards([],[other],{...state,monetization:'Paid'})).toEqual([]);
 });
 it('preserves local identity and pricing when enriching the same provider game',()=>{
  const provider=upcomingCard(item(1,{catalogueId:'local-id',platforms:['PlayStation 5']}));
  const local={...provider,platforms:['PC'] as const,monetization:'Paid' as const,developer:'Studio',isPreview:false};
  const result=mergeUpcomingCards([{...local,platforms:[...local.platforms]}],[provider],state);
  expect(result).toHaveLength(1);expect(result[0].id).toBe('local-id');expect(result[0].monetization).toBe('Paid');
  expect(result[0].platforms).toEqual(expect.arrayContaining(['PC','PlayStation 5']));
 });
 it('does not turn interest counts into reviews or display a premature Verdict',()=>{
  const game=upcomingCard(item(1));expect(game.score).toBe(0);expect(game.reviewCount).toBe(0);expect(game.isProvisional).toBe(true);
 });
 it('keeps the reviewed full-release date unknown when the provider offers a day for Early Access',()=>{
  const provider=upcomingCard(item(387312,{catalogueId:'paralives-id',slug:'paralives',name:'Paralives'}));
  const local={...provider,releaseDate:'',releaseDateTba:true,releaseTiming:{precision:'tba'} as const,releaseStatus:'early-access'};
  expect(mergeUpcomingCards([local],[provider],state)).toMatchObject([{
    id:'paralives-id',releaseDate:'',releaseDateTba:true,releaseTiming:{precision:'tba'},releaseStatus:'early-access',
  }]);
 });
 it('reports a bounded cohort separately from an outage',async()=>{
  mocks.explore.mockResolvedValue({items:[],count:0,degraded:false});
  const card=upcomingCard(item(1));
  const result=await loadUpcomingSearch(state,Promise.resolve({cards:[card],totalIsExact:false}));
  expect(result).toMatchObject({items:[card],total:1,totalIsExact:false,notice:expect.stringContaining('bounded selection')});
 });
 it('puts unknown full-release dates after dated games and rejects editions/adult-only content',()=>{
  const tba=upcomingCard(item(1,{name:'Early Access Game',earlyAccess:true,released:'2025-01-01'}));
  const dated=upcomingCard(item(2));
  const edition=upcomingCard(item(3,{name:'Future Game Deluxe Edition'}));
  const adult=upcomingCard(item(4,{name:'Hentai Clicker'}));
  expect(tba.releaseDate).toBe('');expect(tba.releaseDateTba).toBe(true);
  expect(mergeUpcomingCards([],[tba,edition,adult,dated],state).map(game=>game.id)).toEqual([dated.id,tba.id]);
 });
 it('returns an explicitly partial snapshot when the shared catalogue hangs',async()=>{
  const providers=Array.from({length:36},(_,index)=>item(index+1, {name:'Launch '+(index+1),slug:'launch-'+(index+1)}));
  mocks.explore.mockResolvedValue({items:providers,count:providers.length,degraded:false});
  const timeout=AbortSignal.timeout.bind(AbortSignal);
  const timer=vi.spyOn(AbortSignal,'timeout').mockImplementation(ms=>timeout(ms===4500?20:ms));
  const shared=Promise.withResolvers<{cards:ReturnType<typeof upcomingCard>[];totalIsExact:boolean}>();
  try{
   const result=await loadUpcomingSearch(state,shared.promise);
   expect(result.items).toHaveLength(24);
   expect(new Set(result.items.map(game=>game.slug)).size).toBe(24);
   expect(result.hasMore).toBe(true);
   expect(result.totalIsExact).toBe(false);
   expect(result.notice).toContain('unavailable');
   expect(mocks.explore).toHaveBeenCalledTimes(1);
   shared.resolve({cards:[],totalIsExact:true});
   expect((await shared.promise).totalIsExact).toBe(true);
  }finally{timer.mockRestore();}
 });
 it('reports a partial-source outage without pretending the small local subset is complete',async()=>{
  mocks.explore.mockRejectedValue(new Error('provider unavailable'));
  const card=upcomingCard(item(1));const result=await loadUpcomingSearch(state,Promise.resolve({cards:[card],totalIsExact:true}));
  expect(result.items).toEqual([card]);expect(result.totalIsExact).toBe(false);expect(result.notice).toMatch(/temporarily unavailable/);
 });
 it('keeps verified batches during a catalogue outage but never serves an expired feed',async()=>{
   const feed={items:[item(8)],count:1,degraded:true};
   mocks.explore.mockResolvedValueOnce({...feed,verifiedSubset:true}).mockResolvedValueOnce(feed);
   const read=()=>loadUpcomingSearch(state,Promise.reject(new Error('catalogue timed out')));
   expect(await read()).toMatchObject({total:1,totalIsExact:false,items:[{rawgId:8}]});
   await expect(read()).rejects.toThrow('catalogue timed out');
 });
 it('does not report an empty successful catalogue when both sources fail',async()=>{
  mocks.explore.mockRejectedValue(new Error('provider unavailable'));
  await expect(loadUpcomingSearch(state,Promise.reject(new Error('database unavailable')))).rejects.toThrow('database unavailable');
 });
});
