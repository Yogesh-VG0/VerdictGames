import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
const state=vi.hoisted(()=>({stored:null as unknown,live:vi.fn(),keys:[] as string[]}));
vi.mock('next/cache',()=>({unstable_cache:(fn:unknown)=>fn}));
vi.mock('@/lib/external/rawg',()=>({getRawgCommunityRanking:state.live}));
vi.mock('@/lib/supabase/server',()=>({getServerSupabase:()=>({from:()=>{
 const query:Record<string,unknown>={};query.select=()=>query;query.abortSignal=()=>query;
 query.eq=(_name:string,key:string)=>{state.keys.push(key);return query;};query.maybeSingle=async()=>({data:state.stored,error:null});return query;
}})}));
import {selectHeroDiscoveryCandidates} from '@/lib/utils/homepageHero';
import {readHomepageReleaseRanking,readCommunityRanking} from './community-ranking';
const results=[{id:1,name:'A game',slug:'a-game',released:'2020-01-01',tba:false,rating:4,ratings_count:500,added:2000,tags:[],genres:[],platforms:[]}];
describe('durable RAWG ranking reads and bounded source cache keys',()=>{
 beforeEach(()=>{state.stored=null;state.live.mockReset();state.keys=[];vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY','synthetic');vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL','http://127.0.0.1');});
 afterEach(()=>vi.unstubAllEnvs());
 it('caches just the UTC hero window without truncating before cross-feed deduplication',async()=>{
  const day='2026-12-30';
  const cohort=Array.from({length:250},(_,i)=>({...results[0],id:i+1,slug:'game-'+i,
   rating_top:5,added_by_status:{},metacritic:null,playtime:0,short_screenshots:null,clip:null,esrb_rating:null,
   background_image:'https://media.rawg.io/game.jpg',added:500-i,
   released:i<4?'2026-12-16':i===4?'2026-12-31':'2026-12-15'}));
  const fetched_at=new Date().toISOString();
  state.stored={payload:{results:cohort,complete:true,count:250},fetched_at};
  const hero=await readHomepageReleaseRanking(day);
  expect(hero).toEqual({fetchedAt:fetched_at,results:cohort.slice(0,4)});
  const other=cohort.slice(0,2).map(item=>({...item,added:101}));
  const picks=selectHeroDiscoveryCandidates([...other,...hero!.results],day);
  expect(picks.map(x=>x.id)).toEqual([3,4]);
  expect((await readHomepageReleaseRanking('2027-01-01'))?.results).toEqual([]);
  expect(state.keys).toEqual(['discovery:rawg:popular-in-year:2026:v1','discovery:rawg:popular-in-year:2027:v1']);
  expect(state.live).not.toHaveBeenCalled();
 });
 it('shares overlapping Home and Explore reads of the same year without sharing their projections',async()=>{
  const day='2026-12-30';
  state.stored={payload:{results,complete:true,count:1},fetched_at:new Date().toISOString()};
  const [hero,...charts]=await Promise.all([
   readHomepageReleaseRanking(day),...Array.from({length:12},()=>readCommunityRanking('popular-in-year',2026)),
  ] as const);
  expect(hero?.results).toEqual([]);
  expect(charts.every(chart=>chart.results.length===1)).toBe(true);
  expect(state.keys).toEqual(['discovery:rawg:popular-in-year:2026:v1']);
  expect(state.live).not.toHaveBeenCalled();
 });
 it('joins concurrent provider misses by cohort and releases failed reads for retry',async()=>{
  state.live.mockRejectedValue(new Error('provider unavailable'));
  const calls=Array.from({length:12},(_,i)=>readCommunityRanking('all-time',2000+i));
  calls.push(readCommunityRanking('popular-in-year',2025),readCommunityRanking('popular-in-year',2026));
  const failed=await Promise.allSettled(calls);
  expect(failed.every(x=>x.status==='rejected')).toBe(true);
  expect(state.live).toHaveBeenCalledTimes(3);
  state.live.mockResolvedValue({complete:true,count:1,results});
  expect((await readCommunityRanking('all-time',0)).results).toEqual(results);
  expect(state.live).toHaveBeenCalledTimes(4);
 });
 it('uses a fresh verified complete snapshot without contacting RAWG',async()=>{
  const fetched_at=new Date().toISOString();state.stored={payload:{results,complete:true,count:1},fetched_at};
  expect(await readCommunityRanking('all-time',2025)).toEqual({results,fetchedAt:fetched_at});expect(state.live).not.toHaveBeenCalled();
  expect(state.keys).toEqual(['discovery:rawg:all-time:0:v1']);
 });
 it('preserves actual freshness through a permanent outage',async()=>{
  state.stored={payload:{results,complete:true,count:1},fetched_at:'2020-01-01T00:00:00Z'};state.live.mockRejectedValue(new Error('offline'));
  expect((await readCommunityRanking('popular-in-year',2025)).fetchedAt).toBe('2020-01-01T00:00:00Z');
 });
 it('rejects a missing/corrupt durable snapshot if the live provider also fails',async()=>{
  state.stored={payload:{results,complete:true,count:250},fetched_at:new Date().toISOString()};state.live.mockRejectedValue(new Error('offline'));
  await expect(readCommunityRanking('all-time',0)).rejects.toThrow('offline');
 });
 it('does not accept duplicate positions or an impossible future receipt',async()=>{
  state.live.mockRejectedValue(new Error('offline'));
  for(const row of [{results:[...results,...results],at:Date.now()},{results,at:Date.now()+60000}]){
   state.stored={payload:{results:row.results,complete:true,count:row.results.length},fetched_at:new Date(row.at).toISOString()};
   await expect(readCommunityRanking('all-time',0)).rejects.toThrow('offline');
  }
 });
 it('bounds historical year keys before any provider or database read',()=>{
  for(const year of [1969,3000,2025.5,Number.NaN])expect(()=>readCommunityRanking('popular-in-year',year)).toThrow('Invalid ranking year');
  expect(state.keys).toEqual([]);expect(state.live).not.toHaveBeenCalled();
 });
});
