import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
const state=vi.hoisted(()=>({rows:[] as Record<string,unknown>[],filters:[] as unknown[][], failingLower: ''}));
vi.mock('next/cache',()=>({unstable_cache:(fn:unknown)=>fn}));
vi.mock('@/lib/supabase/public',()=>({hasPublicSupabaseEnv:()=>true,getPublicSupabase:()=>({from:()=>{
 const query:Record<string,unknown>={};let ids:string[]|undefined;let columns='';
 let lower = ''; let upper = '';
 for(const method of ['or','gte','gt','lt','lte','not','neq','order','contains','eq'])query[method]=(...args:unknown[])=>{
  state.filters.push([method,...args]);
  if(args[0]==='release_date' && method==='gte')lower=String(args[1]);
  if(args[0]==='release_date' && method==='lt')upper=String(args[1]);
  return query;
 };
 for(const method of ['abortSignal','range','limit'])query[method]=()=>query;
 query.select=(value:string)=>{columns=value;return query;};query.in=(_key:string,value:string[])=>{ids=value;return query;};
 query.then=(resolve:(value:unknown)=>unknown)=>Promise.resolve({
  data:state.rows.filter(row=>(!ids||ids.includes(String(row.id)))&&
   (!lower||String(row.release_date)>=lower)&&(!upper||String(row.release_date)<upper))
   .map(row=>Object.fromEntries(Object.entries(row).filter(([key])=>columns.split(',').includes(key)))),
  error:state.failingLower&&lower===state.failingLower?{code:'57014'}:null,
 }).then(resolve);
 return query;
}})}));
import {loadSearchResults,readPublicationBrowseOrder} from './search';
const request={query:'',platform:'All',genre:'',year:'',monetization:'All',sort:'newest',page:1} as const;
const launch={id:'console-launch',slug:'console-launch',title:'Console Launch',release_date:'2026-11-19',
 platforms:['PlayStation 5','Xbox Series X|S'],genres:['Action'],tags:['Nudity'],description:'A standalone open-world action adventure.',
 cover_image:'https://images.igdb.com/co123.jpg',header_image:'https://images.igdb.com/co123.jpg',
 score:77,verdict_score:77,confidence:0.245543,review_count:104,score_source:'igdb',critic_score:98,critic_source_count:1,release_status:null};
describe('Newest release-date eligibility',()=>{
 it('does not promote an old zero-review estimate just because its display state is now unrated',async()=>{
  const unknown={...launch,release_date:'2026-10-22',review_count:0,score:60,verdict_score:0};
  state.rows=[unknown];expect((await loadSearchResults(request)).items).toEqual([]);
  state.rows=[{...unknown,release_status:'released'}];
  expect((await loadSearchResults(request)).items).toMatchObject([{slug:'console-launch',verdictLabel:'NOT YET RATED'}]);
 });
 afterEach(()=>vi.useRealTimers());
 beforeEach(()=>{state.rows=[];state.filters=[];state.failingLower='';vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date('2026-11-19T12:00:00Z'));});
 it('preserves Newest eligibility and ordering across date bands and rejects a partial cohort',async()=>{
  state.rows=[
   {...launch,id:'recent',slug:'recent',title:'Recent Game',release_status:'released'},
   {...launch,id:'range-edge',slug:'range-edge',title:'Range Edge',release_date:'2025-09-01',release_status:'released'},
   {...launch,id:'previous-range',slug:'previous-range',title:'Previous Range',release_date:'2025-08-31',release_status:'released'},
   {...launch,id:'oldest',slug:'oldest',title:'Oldest Game',release_date:'2001-01-01',release_status:'released'},
  ];
  expect(await readPublicationBrowseOrder('newest')).toMatchObject({
   ids:['recent','range-edge','previous-range','oldest'],totalIsExact:true,
  });
  state.failingLower='2022-12-01';
  await expect(readPublicationBrowseOrder('newest')).rejects.toMatchObject({code:'57014'});
 });
 it('requires release confirmation even for a mainstream title with provider ratings',async()=>{
  state.rows=[launch];expect((await loadSearchResults(request)).items).toEqual([]);
  state.rows=[{...launch,release_status:'released'}];const result=await loadSearchResults(request);
  expect(result.items).toHaveLength(1);expect(result.items[0]).toMatchObject({score:77,criticScore:98});
  expect(state.filters.some(([method,condition])=>method==='or'&&String(condition).includes('release_status.in.'))).toBe(true);
 });
 it('does not call a provisional past-date record a released game',async()=>{
  state.rows=[{...launch,release_date:'2026-10-22',id:'pending-enrichment',review_count:0,verdict_label:'COMING SOON',is_provisional:true}];
  expect((await loadSearchResults(request)).items).toEqual([]);
 });
 it('rejects future, explicitly unreleased, cancelled and adult-only records',async()=>{
  state.rows=[{...launch,release_date:'2027-01-01'},{...launch,id:'unreleased',release_status:'upcoming'},
   {...launch,id:'announced',release_status:'announced'},{...launch,id:'tba',release_status:'coming_soon'},
   {...launch,id:'cancelled',release_status:'cancelled'},{...launch,id:'adult',title:'Hentai Clicker'}];
  expect((await loadSearchResults(request)).items).toEqual([]);
 });
 it('uses reviewed exact identity and date in the ranked cohort and its hydrated card',async()=>{
  const row={...launch,slug:'silent-hill-townfall',rawg_id:1018062,release_date:'2026-09-23'};
  state.rows=[row];
  expect((await loadSearchResults(request)).items).toMatchObject([{releaseDate:'2026-09-24',releaseStatus:'released'}]);
  state.rows=[{...row,rawg_id:111111}];
  expect((await loadSearchResults(request)).items).toEqual([]);
 });
 it('honors a reviewed publisher launch even when the generated card still says Coming Soon',async()=>{
  state.rows=[{...launch,slug:'grand-theft-auto-vi',rawg_id:972995,release_date:'2026-11-19',is_provisional:true,verdict_label:'COMING SOON'}];
  expect((await loadSearchResults(request)).items).toMatchObject([{releaseDate:'2026-11-19',releaseStatus:'released',isProvisional:false}]);
 });
 it('retains exact platform predicates on the initial and hydration reads',async()=>{
  state.rows=[launch];await loadSearchResults({...request,platform:'PlayStation 5'});
  expect(state.filters).toContainEqual(['or',expect.stringContaining('or(platforms.cs.{PlayStation 5},platforms.cs.{PlayStation 4})')]);
  expect(state.filters).toContainEqual(['or',expect.stringContaining('id.in.(77f8fd50-f942-4f17-96be-53c15282f4e4)')]);
  expect(state.filters.some(filter=>filter[0]==='contains' && JSON.stringify(filter).includes('PC'))).toBe(false);
 });
});

it('keeps eligibility predicates without sorting ID-scoped upcoming batches',async()=>{
 vi.stubEnv('VERDICT_SUPABASE_DISCOVERY','1');
 vi.doMock('./homepage-isr',()=>({verifiedVercelHome:()=>true}));
 vi.doMock('./public-discovery',()=>({upcomingCandidateIds:async()=>['console-launch']}));
 vi.doMock('./upcoming-search',()=>({loadUpcomingSearch:async(_:unknown,pool:Promise<unknown>)=>{
  await pool;return {items:[],page:1,total:0};
 }}));
 try {
  state.filters=[];
  state.rows=[{...launch,release_status:'upcoming',release_date:'2030-01-02',explore_primary_safe:true}];
  await loadSearchResults({...request,sort:'upcoming'});
  expect(state.filters.some(([method,value])=>method==='or'&&String(value).includes('release_date.gt.'))).toBe(true);
  expect(state.filters.some(([method])=>method==='order')).toBe(false);
 } finally {
  vi.unstubAllEnvs();
  for (const name of ['./homepage-isr','./public-discovery','./upcoming-search']) vi.doUnmock(name);
 }
});
