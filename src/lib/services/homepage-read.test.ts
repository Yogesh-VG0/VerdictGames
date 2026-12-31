import {beforeEach,describe,expect,it,vi} from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import HeroCarousel from '@/components/HeroCarousel';
import { withCachedHomeRender } from './homepage-budget';
import { createHomepageSlots } from './homepage-slots';
const state=vi.hoisted(()=>({ids:[] as string[][],responses:[] as unknown[],discovery:[] as unknown[], intervals:[] as number[], cacheSteps:[] as string[]}));
vi.mock('@/lib/services/upcoming-snapshot',()=>({readPublishedOnly:async()=>({results:state.discovery})}));
vi.mock('@/lib/services/community-ranking',()=>({readHomepageReleaseRanking:async()=>null}));
vi.mock('next/cache',()=>({unstable_cache:(read:(...args:unknown[])=>unknown, keys:string[], options:{revalidate:number}) =>
  (...args:unknown[]) => { state.intervals.push(options.revalidate); state.cacheSteps.push(keys[0]); return read(...args); }}));
vi.mock('@/lib/supabase/public',()=>({getPublicSupabase:()=>({from:()=>{
  const chain:Record<string,unknown>={};
  for(const key of ['select','eq','not','neq','gte','lte','lt','gt','order','limit','in','or','abortSignal'])chain[key]=()=>chain;
  chain.in=(field:string,ids:string[])=>{if(field==='id') state.ids.push(ids);return chain;};
  chain.then=(resolve:(value:unknown)=>unknown,reject:(error:unknown)=>unknown)=>Promise.resolve(state.responses.shift()).then(resolve,reject);
  return chain;
}})}));
import {selectEvergreenMembers,fetchHomepageTrendingCandidates,fetchHomepageRecommendations,fetchNewReleases,fetchHeroCandidates,fetchHomepageTopRated,readSharedActivityCandidates,rotateHomepageOpening} from './homepage';
describe('homepage trending read failures',()=>{
 beforeEach(()=>{state.ids=[];state.responses=[];state.discovery=[];state.intervals=[];state.cacheSteps=[]});
 it('retains canonical collisions and applies the evergreen floor after ranking',()=>{
   const row=(id:string,steam_app_id:number,title:string,current_players=0)=>({id,title,steam_app_id,current_players,updated_at:'2026-12-20T00:00:00Z'});
   const pool=[row('floor',12,'Floor',500),row('quiet',13,'Quiet',499),
    row('older',14,'Older'),row('newer',14,'Newer'),row('first',15,'Twin'),row('second',16,'Twin'),
    row('classic',10,'Classic'),row('modern',730,'Modern')];
   expect(selectEvergreenMembers(pool)?.ids).toEqual(['floor','older','newer','first','second','classic','modern']);
   expect(selectEvergreenMembers([pool[1]])?.ids).toEqual([]);
   expect(selectEvergreenMembers([{...pool[0],updated_at:''},pool[1]])).toBeNull();
   expect(selectEvergreenMembers([...Array.from({length:106},(_,i)=>row(String(i),10000+i,'Title '+i,501)),pool[1]])).toBeNull();
 });
 it('rechecks evergreen membership on drift and skips the wide read for an empty selection',async()=>{
   const member={id:'first',title:'First',steam_app_id:71000,current_players:501,updated_at:'2026-12-20T00:00:00Z'};
   const quiet={...member,id:'quiet',title:'Quiet',steam_app_id:71001,current_players:1};
   const miss={data:[],error:null};
   const initial=[miss,miss,miss];
   const selection=selectEvergreenMembers([member,quiet]);
   expect(selection?.ids).toEqual(['first']);
   state.responses=[...initial,{data:[{...member,updated_at:'changed'}],error:null},miss];
   expect(await fetchHomepageTopRated(20,undefined,selection)).toEqual([]);
   expect(state.ids).toEqual([['first']]);
   expect(state.responses).toHaveLength(0);
   state.responses=[...initial,miss];
   expect(await fetchHomepageTopRated(20,undefined,selectEvergreenMembers([quiet]))).toEqual([]);
   expect(state.responses).toHaveLength(1);
 });
 it('refills one preferred Top Rated slot from twenty qualified rows without admitting weak or unreleased records',async()=>{
   const released=new Date(Date.now()-46*86400000).toISOString().slice(0,10);
   const base={release_date:released,release_status:'released',description:'A complete standalone action adventure with independent rating evidence and detailed coverage.',
     cover_image:'https://images.igdb.com/co123.jpg',platforms:['PC'],genres:['Action'],tags:[],score:90,verdict_score:90,
     confidence:0.8,review_count:6000,steam_total_count:6000,verdict_label:'MUST PLAY',developer:'Studio',publisher:'Studio'};
   const qualified=Array.from({length:20},(_,id)=>({...base,id:String(id),slug:`games-${id}`,title:`Game ${id}`,
     steam_app_id:10000+id,current_players:id===0?2000:0,players_updated_at:new Date().toISOString()}));
   const blocked=[
     {...base,id:'future',slug:'future',title:'Future Game',release_status:'upcoming'},
     {...base,id:'weak',slug:'weak',title:'Weak Game',review_count:1,steam_total_count:1,confidence:0},
     {...base,id:'missing',slug:'missing',title:'Missing Art',cover_image:''},
     {...qualified[0],id:'same-steam-app',slug:'same-steam-app'},
   ];
   state.responses=[{data:[...qualified,...blocked],error:null},{data:[],error:null}];
   const rail=await fetchHomepageTopRated(20);
   expect(rail).toHaveLength(20);
   expect(new Set(rail.map(game=>game.steamAppId)).size).toBe(20);
   expect(rail.map(game=>game.id)).not.toContain('future');
   expect(rail.map(game=>game.id)).not.toContain('weak');
   expect(state.responses).toHaveLength(0);
   // The indexed hydration may return a different physical order. Preserve
   // ranked membership and the same fallback while applying current evidence.
   state.responses=[{data:[...qualified,...blocked].reverse(),error:null},{data:[],error:null}];
   const cached=await fetchHomepageTopRated(20,[...qualified,...blocked].map(row=>row.id));
   expect(cached.map(game=>game.id)).toEqual(rail.map(game=>game.id));
   expect(state.responses).toHaveLength(0);
 });
 it('uses discovery to select a hero without replacing the canonical Verdict or adding reads per slide',async({onTestFinished})=>{
   // December 31 is intentionally treated as an imprecise provider date.
   vi.useFakeTimers({toFake:['Date']});
   onTestFinished(()=>{vi.useRealTimers();});
   vi.setSystemTime(new Date('2026-12-30T12:00:00Z'));
   const today=new Date().toISOString().slice(0,10);
   const base={release_date:today,description:'A standalone action adventure with substantial review coverage.',
    cover_image:'https://images.igdb.com/co123.jpg',header_image:'https://images.igdb.com/igdb/image/upload/t_1080p/scene.jpg',
    platforms:['PC'],genres:['Action'],tags:[],score:95,verdict_score:95,confidence:0.9,
    review_count:100000,steam_total_count:100000,steam_app_id:123,user_score:95,
    current_players:10000,players_updated_at:new Date().toISOString(),developer:'Studio',publisher:'Studio',verdict_label:'MUST PLAY'};
   const rows=Array.from({length:6},(_,i)=>({...base,id:`hero-${i}`,slug:`hero-${i}`,title:`Hero ${i}`,steam_app_id:100+i}));
   Object.assign(rows[0], {
     title: 'Legacy Spotlight',
     description: 'Legacy Spotlight is an upcoming action adventure with a substantial open world.',
     release_date: new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10),
     is_provisional: false,
   });
   const launch={...base,id:'launch',rawg_id:972995,igdb_id:52189,slug:'grand-theft-auto-vi',title:'Grand Theft Auto VI',steam_app_id:null,release_status:'released',
    steam_total_count:null,user_score:null,score:77,verdict_score:77,confidence:0.245543,review_count:104};
   state.discovery=[{id:972995,name:'Grand Theft Auto VI',slug:'grand-theft-auto-vi',released:today,tba:false,added:1000,
    background_image:base.header_image,tags:[],genres:[],platforms:[]}];
   state.responses=[{data:rows,error:null},{data:[],error:null},{data:rows,error:null},{data:[launch],error:null}];
   const result=await fetchHeroCandidates(6);
   expect(result).toHaveLength(6);expect(result[0]).toMatchObject({id:'launch',score:77,verdictScore:77,verdictLabel:'WORTH IT',isProvisional:false});
   expect(result[0].headerImage).toContain('/ar6i4p.jpg');
   expect(result[0].description).toContain('Vice City');
   const carousel = renderToStaticMarkup(createElement(HeroCarousel, { games: result }));
   expect(carousel).toContain('rel="preconnect" href="https://images.igdb.com"');
   expect(carousel).toContain('t_thumb/ar6i4p.webp');
   expect(carousel.match(/<img [^>]*fetchPriority="high"/gi)).toHaveLength(1);
   expect(carousel).toMatch(/<link [^>]*rel="preload"[^>]*as="image"[^>]*ar6i4p/);
   expect(carousel).not.toContain('/scene.webp');
   const launchMarkup = renderToStaticMarkup(createElement(HeroCarousel, { games: [result[0]] }));
   expect(launchMarkup).toContain('Recent Release');
   expect(launchMarkup).toContain('Limited rating evidence');
   expect(launchMarkup).toContain('View game');
   expect(launchMarkup).not.toContain('WORTH IT');
   expect(launchMarkup).not.toContain('>77<');
   const spotlight = result.find(game => game.id === 'hero-0');
   expect(spotlight).toMatchObject({ description: '' });
   const markup = renderToStaticMarkup(createElement(HeroCarousel, { games: [spotlight!] }));
   expect(markup).toContain('Legacy Spotlight');
    expect(markup).toContain('Read verdict');
    expect(markup).not.toContain('based on the available rating evidence');
   expect(markup).not.toContain('is an upcoming action adventure');
   expect(state.responses).toHaveLength(0);
 });
 it('never shows Coming Soon inside New Releases, while preserving a low-confidence console launch',async()=>{
  const launch={id:'launch',slug:'launch',release_status:'released',title:'Console Launch',description:'A standalone action adventure with an open world.',
   release_date:new Date().toISOString().slice(0,10),cover_image:'https://images.igdb.com/co123.jpg',header_image:'https://images.igdb.com/co123.jpg',
   platforms:['PlayStation 5'],genres:['Action'],tags:['Nudity'],score:77,verdict_score:77,confidence:0.245543,review_count:104,
   developer:'Studio',publisher:'Studio',score_source:'igdb',critic_score:98,critic_source_count:1,verdict_label:'WORTH IT'};
  const pending={...launch,id:'pending',title:'Unconfirmed Release',release_date:'2025-01-01',review_count:1000,is_provisional:true};
  const draft={...launch,id:'draft',slug:'draft-release',critic_source_count:0,review_count:0,score_source:'rawg'};
  const rows=[launch,pending,draft];state.responses=[{data:rows,error:null},{data:rows,error:null}];
  const result=await fetchNewReleases(10);
  expect(result.map(game=>game.id)).toEqual(['launch']);expect(result[0].score).toBe(77);
 });
 it('considers independently reviewed confirmed launches without a provider ranking snapshot', async () => {
   const release = { id:'confirmed', slug:'confirmed-launch', title:'Confirmed Console Launch',
     description:'A complete standalone action adventure, available on consoles.', release_status:'released',
     release_date:new Date().toISOString().slice(0,10), cover_image:'https://images.igdb.com/co123.jpg',
     header_image:'https://images.igdb.com/igdb/image/upload/t_1080p/scene.jpg', platforms:['PlayStation 5'], genres:['Action'], tags:[],
     score:55, verdict_score:77, critic_score:98, critic_source_count:1, confidence:0.24, review_count:104 };
   const pool = Array.from({length:6}, (_,i)=>({...release,id:`historical-${i}`,slug:`historical-${i}`,
     title:`Historical ${i}`,release_date:'2020-11-20',steam_app_id:8000+i}));
   state.responses = [{data:[release],error:null},{data:[],error:null},{data:pool,error:null}];
   expect((await fetchHeroCandidates(6))[0]).toMatchObject({id:'confirmed',verdictScore:77});
   expect(state.responses).toHaveLength(0);
 });
 it('only admits an unrated recent release with strong fresh player counts',async()=>{
  const row={id:'unrated-release',slug:'unrated-release',title:'Unrated Release',description:null,
   release_date:new Date(Date.now()-29*86400000).toISOString().slice(0,10),release_status:'released',
   cover_image:'https://images.igdb.com/co123.jpg',platforms:['PC'],genres:['RPG'],tags:[],score:60,verdict_score:0,
   review_count:0,steam_app_id:123,developer:'Studio',publisher:'Studio',score_source:'rawg'};
  const popular={...row,current_players:10000,players_updated_at:new Date().toISOString()};
  state.responses=[{data:[row,{...popular,players_updated_at:'2020-01-01'}],error:null}];
  expect(await fetchNewReleases(20)).toEqual([]);
  state.responses=[{data:[popular],error:null}];
  const [game] = await fetchNewReleases(20);
  expect(game).toMatchObject({id:'unrated-release',score:0,verdictLabel:'NOT YET RATED'});
  const slots = createHomepageSlots();
  slots.claim([game], 6, 'hero');
  slots.claim([game], 20, 'trending');
  slots.claim([game], 20, 'topRated');
  expect(slots.claim([game, game], 20, 'newReleases')).toEqual([game]);
  const alternate = { ...game, id: 'alternate', slug: 'alternate' };
  const date = Date.parse(`${game.releaseDate}T00:00:00Z`);
  expect(rotateHomepageOpening([game, alternate], date)[0].id)
    .not.toBe(rotateHomepageOpening([game, alternate], date + 86_400_000)[0].id);
 });
 it('restores publisher-confirmed legacy records and excludes conflicting lifecycle and dates', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-11-23T13:00:00Z'));
  try {
    const base = { id:'sulfur',slug:'sulfur', title:'SULFUR', description:'A standalone action adventure with a distinctive world.',
      release_date:'2026-10-28',release_status:null,cover_image:'https://images.igdb.com/co123.jpg',
      platforms:['PC'],genres:['Action'],tags:['Early Access'],score:88,verdict_score:88,review_count:500,
      steam_app_id:2124120,developer:'Studio',publisher:'Studio',verdict_label:'WORTH IT' };
    const silentHill = { ...base,id:'townfall',slug:'silent-hill-townfall',title:'Silent Hill: Townfall',
      release_date:'2026-09-23',steam_app_id:null,rawg_id:1018062,tags:[] };
    const blocked = [
      { ...base,id:'wrong-id',steam_app_id:9999 },
      { ...base,id:'wrong-date',release_date:'2026-10-27' },
      { ...base,id:'early',release_status:'early-access' },
      { ...base,id:'ambiguous',slug:'unreviewed',steam_app_id:9999 },
      { ...base,id:'outside',slug:'outside',release_date:'2026-04-20',release_status:'released' },
      { ...base,id:'upcoming',release_status:'upcoming' },
    ];
    state.responses = [{ data:[silentHill,base,...blocked],error:null }];
    expect(await fetchNewReleases(20)).toMatchObject([
      { id:'sulfur',releaseDate:'2026-10-28',releaseStatus:'released' },
      { id:'townfall',releaseDate:'2026-09-24',releaseStatus:'released' },
    ]);
    expect(silentHill.release_date).toBe('2026-09-23');
  } finally { clock.mockRestore(); }
 });
 it('propagates a failed candidate pool rather than caching a successful empty rail',async()=>{
  const error={code:'57014',message:'Controlled statement cancellation'};
  state.responses=[{data:[],error:null},{data:null,error}];
  await expect(fetchHomepageTrendingCandidates()).rejects.toBe(error);
  expect(state.responses).toHaveLength(0);
 });
 it('still accepts a genuinely empty successful candidate pool',async()=>{
  state.responses=Array.from({length:4},()=>({data:[],error:null}));
  await expect(fetchHomepageTrendingCandidates()).resolves.toEqual([]);
 });
 it('only hydrates missing established cards and restores the rank order', async()=>{
  const a={id:'activity'}, b={id:'popular'}, c={id:'third'}, d={id:'fourth'};
  state.responses=[[a],[b],[d,c],[]].map(data=>({data,error:null}));
  expect(await fetchHomepageTrendingCandidates([b.id,c.id,a.id,d.id])).toEqual([a,b,c,d]);
  expect(state.ids).toEqual([[c.id,d.id]]);
 });
 it('skips a fully covered established read without skipping the editorial check',async()=>{
  const a={id:'first'}, b={id:'second'}, c={id:'editorial'};
  state.responses=[[a],[b],[c]].map(data=>({data,error:null}));
  expect(await fetchHomepageTrendingCandidates([a.id,b.id])).toEqual([a,b,c]);
  expect(state.ids).toEqual([]);
  expect(state.responses).toHaveLength(0);
 });
 it('reads the durable review-rank cache before entering the shorter activity cache',async()=>{
  const fresh={id:'activity'};
  const established={id:'established'};
  const editorial={id:'editorial'};
  state.responses=[{data:[{id:established.id}],error:null},{data:[fresh],error:null},
    {data:[{id:'popular'}],error:null},{data:[established],error:null},{data:[editorial],error:null}];
  await expect(readSharedActivityCandidates()).resolves.toEqual([fresh,{id:'popular'},established,editorial]);
  expect(state.cacheSteps).toEqual(['homepage-established-trending-ids-v2','homepage-trending-v6']);
 });
 it('keeps five-minute interactive reads independent from the generated homepage',async()=>{
  vi.stubEnv('VERCEL_ENV','production');
  vi.stubEnv('VERDICT_VERIFIED_HOME','1');
  try {
   const read = async () => {
    state.responses = Array.from({length:4}, () => ({data:[],error:null}));
    await readSharedActivityCandidates();
   };
   await withCachedHomeRender(read);
   await read();
   expect(state.intervals).toEqual([14400,2400,14400,300]);
   expect(state.cacheSteps.slice(0,2)).toEqual(state.cacheSteps.slice(2));
   expect(state.responses).toHaveLength(0);
  } finally { vi.unstubAllEnvs(); }
 });
 it('applies the document interval to both recommendation membership checks only during prerender',async()=>{
  vi.stubEnv('VERCEL_ENV','preview');
  vi.stubEnv('VERDICT_VERIFIED_HOME','1');
  try {
   const read = async () => {
    state.responses = [{data:[],error:null},{data:[],error:null}];
    await fetchHomepageRecommendations();
   };
   await withCachedHomeRender(read);
   await read();
   expect(state.intervals).toEqual([2400,2400,900,900]);
  } finally { vi.unstubAllEnvs(); }
 });
 it('keeps the primary recommendation pool on discovery failure and ranks only fresh member rows',async()=>{
  state.responses=[{data:[{id:'cached'}],error:null},{data:null,error:{code:'57014'}},
    {data:[{id:'different'}],error:null}];
  await expect(fetchHomepageRecommendations()).resolves.toEqual([]);
  expect(state.responses).toHaveLength(0);
  expect(state.cacheSteps).toEqual(['homepage-recommendation-primary-membership-v2','homepage-recommendation-discovery-membership-v2']);
 });
});
