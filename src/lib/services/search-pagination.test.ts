import {beforeEach,describe,expect,it,vi} from 'vitest';
const state=vi.hoisted(()=>({cache:new Map<string,unknown>(),depth:0,wideReads:0,cardReads:0,ranges:[] as number[][],columns:[] as string[]}));
const prepared=vi.hoisted(()=>vi.fn());
vi.mock('./edge-prepared-browse',()=>({readEdgePreparedBrowse:prepared,usesEdgePreparedBrowse:()=>true}));
vi.mock('next/cache',()=>({unstable_cache:(fn:(...args:unknown[])=>unknown,keys:string[])=>(...args:unknown[])=>{
 // Next bypasses nested unstable_cache entries; mirror that documented runtime
 // boundary so putting the pool inside a response cache cannot pass this test.
 if(state.depth>0)return fn(...args);
 const key=JSON.stringify([keys,args]);if(!state.cache.has(key))state.cache.set(key,(async()=>{
  state.depth++;try{return await fn(...args);}finally{state.depth--;}
 })());return state.cache.get(key);
}}));
const rows=Array.from({length:301},(_,index)=>({id:`game-${index}`,slug:`game-${index}`,title:`Game ${index}`,steam_app_id:1000+index,explore_primary_safe:true,
 release_date:'2020-01-01',created_at:'2020-01-01',platforms:['PC'],genres:['Action'],tags:['Singleplayer'],
 developer:'Studio',publisher:'Studio',cover_image:'https://images.igdb.com/co123.jpg',header_image:'https://images.igdb.com/co123.jpg',
 description:'A complete standalone action adventure with a substantial story.',score:90,verdict_score:90,confidence:0.9,
 review_count:1000000,steam_total_count:1000000,steam_positive_count:950000,current_players:1000+index,is_provisional:false,verdict_label:'MUST PLAY'}));
vi.mock('@/lib/supabase/public',()=>({hasPublicSupabaseEnv:()=>true,getPublicSupabase:()=>({from:()=>{
 const query:Record<string,unknown>={};let ids:string[]|undefined;let range=[0,999];let columns='';
 for(const method of ['or','gte','gt','lte','not','neq','order','abortSignal','contains','eq'])query[method]=()=>query;
 query.select=(value:string)=>{columns=value;return query;};
 query.in=(_field:string,values:string[])=>{ids=values;return query;};query.range=(a:number,b:number)=>{range=[a,b];return query;};
 query.then=(resolve:(value:unknown)=>unknown)=>{
  const data=(ids?rows.filter(row=>ids!.includes(row.id)):rows.slice(range[0],range[1]+1)).map(row=>
   Object.fromEntries(Object.entries(row).filter(([key])=>columns.split(',').includes(key))));
  state.columns.push(columns);
  if(ids)state.cardReads++;else{state.wideReads++;state.ranges.push(range);}
  return Promise.resolve({data,error:null}).then(resolve);
 };return query;
}})}));
import {loadSearchResults} from './search';
describe('stable public Browse pagination and compact cohort cache',()=>{
 beforeEach(()=>{state.cache.clear();state.depth=0;state.wideReads=0;state.cardReads=0;state.ranges=[];state.columns=[];prepared.mockReset().mockResolvedValue(null);});
 it('shares simultaneous identical keyword misses without retaining results or mixing pages',async()=>{
  // Simulate independent Next misses by bypassing the fixture's own cache.
  state.depth=1;
  const search={query:'Game',platform:'All',genre:'',year:'',monetization:'All',sort:'relevance',page:1} as const;
  const [first,second,next]=await Promise.all([
   loadSearchResults({...search}),loadSearchResults({...search}),loadSearchResults({...search,page:2}),
  ]);
  expect(first.items).toEqual(second.items);
  expect(first.items).toHaveLength(25);
  expect(next.items).toHaveLength(25);
  expect(next.items.some(item=>first.items.some(other=>other.id===item.id))).toBe(false);
  expect(state.wideReads).toBe(2);
  expect(state.cardReads).toBe(4);
  await loadSearchResults({...search});
  expect(state.wideReads).toBe(3);
  expect(state.cardReads).toBe(6);
 });
 it('reads only ordered IDs before hydrating typed results in bounded batches',async()=>{
  const result=await loadSearchResults({query:'Game',platform:'All',genre:'',year:'',monetization:'All',sort:'relevance',page:1});
  expect(state.columns[0]).toBe('id');
  expect(state.ranges).toEqual([[0,149]]);
  expect(state.cardReads).toBe(2);
  expect(result.items).toHaveLength(25);
  expect(new Set(result.items.map(game=>game.id)).size).toBe(25);
 });
 it('shares one ranked source cohort across four pages and transfers only page cards afterward',async()=>{
  const ids:string[]=[];
  for(let page=1;page<=4;page++) {
   const result=await loadSearchResults({query:'',platform:'All',genre:'',year:'',monetization:'All',sort:'relevance',page});
   expect(result.items).toHaveLength(25);ids.push(...result.items.map(row=>row.id));
  }
  expect(new Set(ids).size).toBe(100);
  expect((await loadSearchResults({query:'',platform:'All',genre:'',year:'',monetization:'All',sort:'relevance',page:7})).items).toHaveLength(25);
  expect(state.wideReads).toBe(1);expect(state.cardReads).toBe(5);expect(state.ranges).toEqual([[0,299]]);
  const cached=await Promise.all([...state.cache.values()]);
  const {decodePublic}=await import('./compact-public-cache');
  const decoded=cached.map(value=>decodePublic(value as Parameters<typeof decodePublic>[0]));
  const cohort=decoded.find(value=>value && typeof value==='object' && 'ids' in value) as {ids:string[];totalIsExact:boolean};
  expect(Object.keys(cohort).sort()).toEqual(['ids','totalIsExact']);
  expect(JSON.stringify(cohort)).not.toContain('description');expect(Buffer.byteLength(JSON.stringify(cohort))).toBeLessThan(40000);
  expect(state.columns[0].split(',')).not.toContain('verdict_summary');
  expect(state.columns[0].split(',')).not.toContain('description');
  expect(state.columns[1].split(',')).toContain('verdict_summary');
 });
 it('hydrates the prepared order with current public scores using one indexed page read',async()=>{
  prepared.mockResolvedValue({page:1,pageSize:25,total:2,totalIsExact:true,hasMore:false,expiresAt:Date.now()+60000,
   items:[{id:'game-7',slug:'game-7',score:10},{id:'game-1',slug:'game-1',score:12}]});
  const result=await loadSearchResults({query:'',platform:'All',genre:'',year:'',monetization:'All',sort:'relevance',page:1});
  expect(result.items.map(({id,score})=>[id,score])).toEqual([['game-7',90],['game-1',90]]);
  expect(state.wideReads).toBe(0);
  expect(state.cardReads).toBe(1);
 });
 it('uses the incumbent result when a prepared identity no longer matches the public source',async()=>{
  prepared.mockResolvedValue({page:1,pageSize:25,total:1,totalIsExact:true,hasMore:false,expiresAt:Date.now()+60000,
   items:[{id:'game-7',slug:'old-canonical-slug'}]});
  const result=await loadSearchResults({query:'',platform:'All',genre:'',year:'',monetization:'All',sort:'relevance',page:1});
  expect(result.items).toHaveLength(25);
  expect(result.items.find(({slug})=>slug==='old-canonical-slug')).toBeUndefined();
  expect(state.wideReads).toBe(1);
 });
});
