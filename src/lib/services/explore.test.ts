import { visibleExploreSorts } from '@/lib/utils/explore-filters';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const state = vi.hoisted(() => ({ rows: [] as Record<string, unknown>[], failId: -1, compact: null as Record<string,unknown>|null, upcoming: vi.fn(), dates: vi.fn(), portraits: vi.fn().mockResolvedValue([]) }));
vi.mock('@/lib/services/upcoming-snapshot', () => {
  const snapshot = async () => ({ ...await state.upcoming(), complete: true, fetchedAt: new Date().toISOString() });
  return { readPublishedOnly: snapshot, readCalendarUpcomingSnapshot: snapshot };
});
vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn }));
vi.mock('@/lib/external/rawg', () => ({ getRawgUpcoming: state.upcoming, getRawgCommunityRanking: async () => { throw new Error('RAWG offline'); } }));
vi.mock('@/lib/external/igdb', () => ({ getIgdbPortraits: state.portraits, getIgdbReleaseDates: state.dates }));
vi.mock('@/lib/services/explore-query', () => ({ readCataloguePage: async () => state.compact }));
vi.mock('@/lib/supabase/public', () => ({ getPublicSupabase: () => {
  const query: Record<string, unknown> = {};
  for (const name of ['select','in','not','neq','gt','gte','lte','contains','order','limit','abortSignal','range','or']) query[name] = () => query;
  let failed = false;
  query.in = (_key:string,ids:number[]) => {failed = ids.includes(state.failId);return query;};
  let selected:string[]=[];
  query.select=(fields:string)=>{selected=fields.split(',');return query;};
  const rows=()=>selected.includes('monetization') && selected.includes('rawg_id')
    ? state.rows.map(row=>Object.fromEntries(Object.entries(row).filter(([key])=>selected.includes(key))))
    : state.rows;
  query.then = (resolve: (value: unknown) => unknown) => Promise.resolve(failed ? {data:null,error:new Error('timeout')} : { data: rows(), error: null }).then(resolve);
  return { from: () => query };
} }));
import { readReleaseTimings } from './release-timing';
import { loadExplore, sortExploreItems } from './explore';
import type { RawgListGameItem } from '@/lib/api';

describe('Explore catalogue regressions', () => {
  it('requires a recent provider update after the first dated feed and rejects holds',async()=>{
    const updated=Math.floor(Date.now()/1000);
    const signals=[{updated},{updated:1},undefined,{updated,status:'On Hold'},{updated,status:'Cancelled'}];
    state.upcoming.mockResolvedValue({count:signals.length,results:signals.map((anticipation,index)=>({
      id:312751+index,name:'Light '+index,slug:'light-'+index,released:'2099-04-02',tba:false,
      rating:0,ratings_count:0,tags:[],genres:[],platforms:[],added:10,anticipation
    }))});
    expect((await loadExplore('best-of-year')).items.map(x=>x.slug)).toEqual(['light-0']);
  });
  it('keeps low-interest titles available by date but excludes expansions in both views',async()=>{
    const fixture={id:112375,name:'Sunlit',slug:'sunlit',released:'2099-04-02',tba:false,rating:0,ratings_count:0,tags:[],genres:[],platforms:[],added:1};
    state.upcoming.mockResolvedValue({count:3,results:[fixture,{...fixture,id:112376,name:'Skylit',slug:'skylit',added:2},
      {...fixture,id:1021186,slug:'forza-horizon-6-racers-paradise',name:'Forza Horizon 6: Racers Paradise',added:30}]});
    const ranked=await loadExplore('best-of-year',1,20,2026,'action','default');
    expect(ranked.items.map(x=>x.slug)).toEqual(['skylit']);
    const dated=await loadExplore('best-of-year',1,20,2026,'action','oldest','',undefined,{dateBrowse:true});
    expect(dated.items.map(x=>x.slug).sort()).toEqual(['skylit','sunlit']);
  });
  it('reconciles reviewed full launches before the recent UTC window, platform filter and pagination', async () => {
    vi.spyOn(Date,'now').mockReturnValue(Date.parse('2026-12-22T23:59:59Z'));
    const base = { release_status:'released', review_count:0, platforms:['PC'], tags:[], genres:[], description:'' };
    const row = (slug:string, day:string, status='released') => ({...base, title:slug, slug, id:slug, release_date:day, release_status:status});
    state.compact = {count:0,rows:[]};
    state.rows = [
      { ...base, id:'298478cc-4a3e-4892-9ff6-aeeae15dbfd7', slug:'path-of-exile-2', title:'Path of Exile 2',
        steam_app_id:2694490, rawg_id:391403, release_date:'2024-12-06', release_status:'early_access', tags:['Early Access'] },
      row('first','2026-09-30'), row('older','2026-09-29'), row('today','2026-12-22'), row('tomorrow','2026-12-23'),
      row('preview','2026-12-05','early_access'), row('late','2026-12-05','unreleased'),
      row('Game Demo','2026-12-06'), {...row('restricted','2026-12-04'),is_adult:true},
      {...row('other','2026-12-10'),platforms:['Linux']},
    ];
    try {
      const pages = await Promise.all([1,2].map(page => loadExplore('recent', page, 2, 2026, '', 'default', 'PC')));
      expect(pages[0]).toMatchObject({count:3, hasNext:true});
      expect(pages[1].hasNext).toBe(false);
      expect(pages.flatMap(p=>p.items.map(i=>i.slug))).toEqual(['today','path-of-exile-2','first']);
      expect(pages[0].items[1]).toMatchObject({released:'2026-12-11',earlyAccess:false});
    } finally { vi.restoreAllMocks(); }
  });
  it('keeps mixed commercial review counts off older SQL pages', async () => {
    state.compact = { count:1, rows:[{slug:'deltarune-itch',steam_app_id:1671210,review_count:96223}] };
    const page = await loadExplore('genre',1,20,2026,'action','popular');
    expect(page.items).toEqual([]);
  });

  it('excludes Early Access by default and ranks confirmed dates without year placeholders', async () => {
    state.upcoming.mockResolvedValue({results:['2099-12-31','2099-10-25','2099-09-14'].map((released,index)=>({
      released,id:9801+index,slug:'quest-'+index,name:'Quest '+index,tags:index===1 ? [{name:'Early Access'}] : [],
      genres:[],platforms:[],added:7-index,rating:0,ratings_count:0,tba:false,
    }))});
    const anticipated = await loadExplore('best-of-year');
    expect(anticipated.items.map(item=>item.rawgId)).toEqual([9801,9803]);
    expect(anticipated.items[0].releaseTiming).toEqual({precision:'year',value:'2099'});
    expect((await loadExplore('best-of-year',1,20,2026,'action','confirmed')).items.map(item=>item.rawgId)).toEqual([9803]);
    expect((await loadExplore('best-of-year',1,20,2026,'action','with-early-access')).count).toBe(3);
    expect(state.dates).not.toHaveBeenCalled();
  });
  it('ranks direct intent separately from additions before pagination and excludes missing counts', async () => {
    const counts = [0, undefined, 4, 17, 4, -2, 2.5, 31];
    state.upcoming.mockResolvedValue({count:counts.length, results:counts.map((toplay, index) => ({
      id:8000+index, name:'Upcoming '+index, slug:'upcoming-'+index, released:'2099-04-01',
      background_image:'poster.jpg', tags:[], genres:[], tba:false, rating:0, ratings_count:0,
      platforms:[{platform:{name:index===7?'Linux':'PC'}}], added:100-index, added_by_status:{toplay},
    }))});
    const read = (page:number, platform='') => loadExplore('best-of-year',page,2,2026,'action','want-to-play',platform);
    const first = await read(1);
    expect(first).toMatchObject({count:4,hasNext:true});
    expect(first.items.map(x=>x.rawgId)).toEqual([8007,8003]);
    expect((await read(2)).items.map(x=>x.rawgId)).toEqual([8002,8004]);
    expect((await read(1,'PC')).items.map(x=>x.rawgId)).toEqual([8003,8002]);
    expect((await loadExplore('best-of-year')).items[0].rawgId).toBe(8000);
  });
  it('distinguishes interest values even when the order agrees and hides unavailable or identical signals', async () => {
    for (const [factor, show] of [[0, false], [1, false], [2, true]] as const) {
      state.upcoming.mockResolvedValue({count:2, results:[10,5].map(added => ({
        id:8100+added, name:'Preview '+added, slug:'preview-'+added, released:'2099-04-01',
        background_image:'poster.jpg', tags:[], genres:[], tba:false, rating:0, ratings_count:0,
        platforms:[], added, added_by_status:{toplay:factor ? added / factor : 0},
      }))});
      const list = await loadExplore('best-of-year',1,1);
      expect(list.interestMetrics?.additions).toBe(true);
      expect(visibleExploreSorts('best-of-year', list).some(option => option.value === 'want-to-play')).toBe(show);
    }
  });
  it('does not substitute review volume when direct interest is unavailable', async () => {
    state.upcoming.mockRejectedValue(new Error('provider offline'));
    await expect(loadExplore('best-of-year',1,20,2026,'action','want-to-play')).rejects.toThrow();
  });
  it('selects a stable upcoming identity before applying the requested display order', async () => {
    const item = { name: 'Same title', released: '2099-01-01', tba: false, rating: 0, ratings_count: 0,
      background_image: 'poster.jpg', tags: [], genres: [], platforms: [] };
    state.upcoming.mockResolvedValue({ count: 3, results: [
      { ...item, id: 6001, slug: 'same-a', added: 100 },
      { ...item, id: 6002, slug: 'same-b', added: 900 },
      { ...item, id: 6003, slug: 'another', name: 'Another title', added: 200 },
    ] });
    for (const sort of ['default', 'oldest', 'newest', 'name-asc', 'name-desc'] as const) {
      const pages = await Promise.all([1, 2].map(page => loadExplore('best-of-year', page, 1, 2026, 'action', sort)));
      expect(pages.map(p => p.count)).toEqual([2, 2]);
      expect(pages.flatMap(p => p.items.map(g => g.rawgId)).sort()).toEqual([6002, 6003]);
    }
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
  it.each([false,true])('never returns an unchecked preview on lookup failure (calendar=%s)',async calendar=>{
    const results=Array.from({length:101},(_,i)=>({
      id:77000+i,name:'Future Adventure '+i,slug:'future-adventure-'+i,released:'2099-04-01',
      tba:false,rating:0,ratings_count:0,tags:[],genres:[],platforms:[],added:4,
    }));
    const read=()=>loadExplore('best-of-year',1,200,2026,'action','oldest','',undefined,{calendar,snapshotOnly:true,dateBrowse:true});
    try {
      state.failId=77100;
      state.upcoming.mockResolvedValue({count:1,results:results.slice(-1)});
      await expect(read()).rejects.toThrow('identity checks unavailable');
      state.upcoming.mockResolvedValue({count:101,results});
      const result=await read();
      expect(result.verifiedSubset).toBe(true);
      expect(result.degraded).toBe(true);
      expect(result.items.length).toBeGreaterThan(0);
      expect(result.items.some(game=>game.rawgId===77100)).toBe(false);
    } finally {state.failId=-1;}
  });
  beforeEach(() => { state.rows = []; state.compact = null; state.upcoming.mockReset(); state.dates.mockReset(); });
  it('keeps unsafe matches as exclusions across Explore and Calendar', async () => {
    const matches = [' Withdrawn ', 'CANCELED', 'delisted', 'upcoming', 'upcoming'];
    const results = matches.map((_,i)=>({
      id:73000+i,name:['Copper Shore','Jade Jungle','Forest Tides','Dusty Valley','Silver Hill'][i],slug:'future-adventure-'+i,released:'2099-04-01',
      tba:false,rating:0,ratings_count:0,tags:[],genres:[],platforms:[],added:2,
    }));
    state.upcoming.mockResolvedValue({count:results.length,results});
    state.rows=results.map((item,i)=>({id:'game-'+i,slug:item.slug,rawg_id:item.id,title:item.name,
      release_date:item.released,release_status:matches[i],tags:[],genres:[],description:'',is_adult:i===3}));
    for(const calendar of [false,true]){
      const response=await loadExplore('best-of-year',1,20,2026,'action','default','',undefined,{calendar,snapshotOnly:true});
      expect(response.items.map(item=>item.slug)).toEqual([results[4].slug]);
    }
  });

  it('corrects the exact Metroid preview before platform filtering, while keeping it a provider preview', async () => {
    const preview = { id: 1019941, name: 'Metroid Ravenous', slug: 'metroid-ravenous', released: '2027-01-28',
      tba: false, rating: 0, ratings_count: 0, tags: [], genres: [], platforms: [{ platform: { name: 'Nintendo Switch' } }], added: 2 };
    state.upcoming.mockResolvedValue({ count: 1, results: [preview] });
    const onSwitch2 = await loadExplore('best-of-year', 1, 20, 2026, 'action', 'default', 'Nintendo Switch 2');
    expect(onSwitch2.items).toMatchObject([{ slug: preview.slug, platforms: ['Nintendo Switch 2'], metricSource: 'rawg' }]);
    expect(onSwitch2.items[0].catalogueId).toBeUndefined();
    expect((await loadExplore('best-of-year', 1, 20, 2026, 'action', 'default', 'Nintendo Switch')).items).toEqual([]);

    state.rows = [{ id: 'canonical-metroid', rawg_id: null, steam_app_id: null, igdb_id: 408719,
      slug: preview.slug, title: preview.name, release_date: preview.released, release_status: 'upcoming',
      platforms: ['Nintendo Switch 2'], tags: [], genres: [] }];
    expect((await loadExplore('best-of-year', 1, 20, 2026, 'action', 'default', 'Nintendo Switch 2')).items)
      .toMatchObject([{ catalogueId: 'canonical-metroid', slug: preview.slug, rawgId: preview.id }]);

    state.upcoming.mockResolvedValue({ count: 1, results: [{ ...preview, id: 2, slug: 'metroid-ravenous-special-edition' }] });
    expect((await loadExplore('best-of-year', 1, 20, 2026, 'action', 'default', 'Nintendo Switch 2')).items).toEqual([]);
  });
  it('checks the whole Calendar cohort before selecting a page', async () => {
    const results=Array.from({length:143},(_,i)=>({
      id:70000+i, name:'Studio Quest '+i, slug:'studio-quest-'+i, released:'2099-01-15',
      tba:false, rating:0, ratings_count:0, tags:[], genres:[], platforms:[], added:i,
    }));
    state.rows=[];
    state.upcoming.mockResolvedValue({count:results.length,results});
    const read=(page:number)=>loadExplore('best-of-year',page,100,2099,'action','oldest','',undefined,
      {snapshotOnly:true,calendar:true,releaseMonth:'2099-01'});
    const first=await read(1);
    const second=await read(2);
    expect(first.count).toBe(143);
    expect(second.hasNext).toBe(false);
    expect(second.degraded).toBe(false);
    expect(new Set([...first.items,...second.items].map(g=>g.rawgId)).size).toBe(143);
  });
  it('indexes dates once while rejecting ambiguous names, empty keys and missing explicit IDs', async () => {
    vi.stubEnv('TWITCH_CLIENT_ID', 'fixture');
    vi.stubEnv('TWITCH_CLIENT_SECRET', 'fixture');
    try {
      const release_dates = [{ y: 2027, date_format: { format: 'YYYY' } }];
      const names = vi.fn((i: number) => ['A-B','AB','Unique','\u6771\u4eac'][i]);
      state.dates.mockResolvedValue([0,1,2,3].map(i => ({
        get name() { return names(i); }, id:i+1, release_dates:i===1 ? [] : release_dates,
      })));
      const lookup = await readReleaseTimings([{title:'Unique'}]);
      expect(lookup({title:'A B'})).toBeUndefined();
      expect(lookup({title:'\u6771\u4eac'})).toBeUndefined();
      expect(lookup({title:'Unique',igdbId:99})).toBeUndefined();
      expect(lookup({title:'A B',igdbId:1})).toEqual({precision:'year',value:'2027'});
      expect(lookup({title:'Unique'})).toEqual({precision:'year',value:'2027'});
      expect(names).toHaveBeenCalledTimes(4);
    } finally { vi.unstubAllEnvs(); }
  });
  it('retains past dates supported by IGDB beyond the first hundred names and drops collector bundles',async()=>{
    vi.stubEnv('TWITCH_CLIENT_ID','fixture');
    vi.stubEnv('TWITCH_CLIENT_SECRET','fixture');
    const released='2020-11-12';
    const results=Array.from({length:144},(_,i)=>({
      id:80000+i,name:i===0?"Game: Collector's Bundle":'Quest '+i,slug:'quest-'+i,released,
      tba:false,rating:0,ratings_count:0,tags:[],genres:[],platforms:[],added:i,
    }));
    state.rows=[];
    state.dates.mockImplementation(async (names:string[])=>names.map(name=>({
      name,id:Number(name.split(' ')[1]),release_dates:[{date:Date.parse(released+'T00:00:00Z')/1000,date_format:{format:'YYYYMMMMDD'}}],
    })));
    state.upcoming.mockResolvedValue({count:144,results});
    const page=await loadExplore('best-of-year',1,200,2020,'action','oldest','',undefined,
      {snapshotOnly:true,calendar:true,releaseMonth:'2020-11'});
    expect(page.items).toHaveLength(143);
    expect(page.items.some(game=>game.rawgId===80000)).toBe(false);
    expect(page.items.some(game=>game.name==='Quest 99')).toBe(true);
  });
  it('shows the reviewed Catalyst year and omits its obsolete provider date from the calendar', async () => {
    vi.stubEnv('TWITCH_CLIENT_ID', 'fixture');
    vi.stubEnv('TWITCH_CLIENT_SECRET', 'fixture');
    const released = '2027-12-31';
    const name = 'Tomb Raider: Catalyst';
    state.upcoming.mockResolvedValue({ count: 1, results: [{
      id: 1015411, slug: 'tomb-raider-catalyst', name, released, tba: false, rating: 0, ratings_count: 0,
      background_image: 'poster.jpg', tags: [], genres: [], platforms: [], added: 100,
    }] });
    state.dates.mockResolvedValue([{ name, id: 10, release_dates: [{ y: 2027, date_format: { format: 'YYYY' } }] }]);
    expect((await loadExplore('best-of-year')).items[0]).toMatchObject({
      releaseWindow: '2028', releaseTiming: { precision: 'year', value: '2028' },
    });
    const calendar = await loadExplore('best-of-year', 1, 20, 2027, 'action', 'default', '', undefined,
      { snapshotOnly: true, releaseMonth: '2027-12' });
    expect(calendar.items).toEqual([]);
  });
  it('keeps an explicit December 31 launch and excludes a year-only entry from a December view', async () => {
    vi.stubEnv('TWITCH_CLIENT_ID', 'fixture');
    vi.stubEnv('TWITCH_CLIENT_SECRET', 'fixture');
    const released = '2099-12-31';
    const names = ['Year Window', 'Confirmed Day'];
    state.upcoming.mockResolvedValue({ count: 2, results: names.map((name, index) => ({
      id: index + 1, slug: index ? 'confirmed-day' : 'year-window', name, released, tba: false,
      rating: 0, ratings_count: 0, background_image: 'poster.jpg', tags: [], genres: [], platforms: [], added: 100,
    })) });
    state.dates.mockResolvedValue(names.map((name, index) => ({ name, id: index + 10, release_dates: [{
      date: Date.parse(released + 'T00:00:00Z') / 1000,
      date_format: { format: index ? 'YYYYMMMMDD' : 'YYYY' },
    }] })));
    const all = await loadExplore('best-of-year', 1, 20, 2099, 'action', 'default', '', undefined, { snapshotOnly: true });
    expect(all.items.find(game => game.slug === 'year-window')).toMatchObject({
      released, releaseWindow: '2099', releaseTiming: { precision: 'year', value: '2099' },
    });
    const december = await loadExplore('best-of-year', 1, 20, 2099, 'action', 'default', '', undefined,
      { snapshotOnly: true, calendar: true, releaseMonth: '2099-12' });
    expect(december.items).toHaveLength(1);
    expect(december.items[0]).toMatchObject({ slug: 'confirmed-day', released, releaseTiming: { precision: 'day', value: released } });
  });
  it('keeps the provider upcoming pool even when only one entry is tracked locally, and resolves its cover and canonical slug', async () => {
    state.rows = [{ rawg_id: 1, slug: 'canonical-one', cover_image: 'https://images.igdb.com/igdb/image/upload/t_cover_big/co123.jpg' }];
    state.upcoming.mockResolvedValue({ count: 3, results: [1,2,3].map(id => ({ id, slug: `game-${id}`, name: `Game ${id}`, released: '2099-01-01', tba: false, rating:0, ratings_count:0, background_image: `scene-${id}.jpg`, tags: id === 3 ? [{name:'NSFW'}] : [], genres: [], platforms: [], added: 100, added_by_status: {} })) });
    const first = await loadExplore('best-of-year', 1, 1);
    expect(first.count).toBe(2);
    expect(first.hasNext).toBe(true);
    expect(first.items[0]).toMatchObject({ slug: 'canonical-one', image: 'https://images.igdb.com/igdb/image/upload/t_cover_big/co123.jpg' });
    expect((await loadExplore('best-of-year', 2, 1)).items[0].slug).toBe('game-2');
  });
  it('keeps independently confirmed recent Calendar dates without returning old provider guesses to Explore', async () => {
    vi.stubEnv('TWITCH_CLIENT_ID', 'fixture');
    vi.stubEnv('TWITCH_CLIENT_SECRET', 'fixture');
    const released = '2020-12-07';
    const games = ['Confirmed Earlier Release', 'Unconfirmed Earlier Release'].map((name, index) => ({
      id: index + 1, slug: index ? 'unconfirmed-earlier' : 'confirmed-earlier', name, released, tba: false,
      rating: 0, ratings_count: 0, tags: [], genres: [], platforms: [], added: 1,
    }));
    state.upcoming.mockResolvedValue({ count: games.length, results: games });
    state.dates.mockResolvedValue([{ name: games[0].name, release_dates: [{
      date: Date.parse(released) / 1000, date_format: { format: 'YYYYMMDD' }, status: { name: 'Full Release' },
    }] }]);
    expect((await loadExplore('best-of-year', 1, 20, 2020, 'action', 'default', '', undefined,
      { calendar: true, snapshotOnly: true, releaseMonth: '2020-12' })).items).toMatchObject([
      { name: games[0].name, releaseTiming: { precision: 'day', value: released } },
    ]);
    expect((await loadExplore('best-of-year')).items).toEqual([]);
  });
  it('uses the reviewed portrait for the exact upcoming edition and retains its landscape art without a provider lookup', async () => {
    state.upcoming.mockResolvedValue({ count: 1, results: [{ id: 973389, slug: 'exodus-archetype-entertainment', name: 'Exodus (Archetype Entertainment)', released: '2099-04-07', tba:false, rating:0, ratings_count:0, background_image: 'https://media.rawg.io/media/screenshots/c78/example.jpg', tags: [], genres: [], platforms: [], added: 23, added_by_status: { toplay: 12 } }] });
    const result = await loadExplore('best-of-year');
    expect(result.items[0].image).toContain('/steam/apps/3230960/');
    expect(result.items[0].imageKind).toBe('cover');
    expect(result.items[0].landscapeImage).toContain('/screenshots/c78/example.jpg');
    expect(state.portraits).not.toHaveBeenCalled();
    expect(result.items[0].metricSource).toBe('rawg');
    expect(result.items[0].added).toBe(23);
    expect(visibleExploreSorts('best-of-year', result)[0].label).toBe('Library additions');
  });
  it('uses stored records on a provider failure without inventing RAWG counters', async () => {
    state.upcoming.mockRejectedValue(new Error('429'));
    state.rows = [{ id: '1', slug: 'upcoming', title: 'Upcoming', release_date: '2099-01-01', cover_image: 'poster.jpg', review_count: 999, tags: [], genres: [] }];
    const result = await loadExplore('best-of-year');
    expect(result.degraded).toBe(true);
    expect(result.items[0]).toMatchObject({ added: 0, toplay: 0, metricSource: 'catalogue' });
  });
  it('labels the actual catalogue order during an interest outage and respects a manual sort', async () => {
    state.upcoming.mockRejectedValue(new Error('offline'));
    state.rows = ['Alpha', 'Bravo'].map((title, i) => ({ title, slug: title.toLowerCase(), id: String(i + 1),
      release_date: '2099-01-01', cover_image: 'poster.jpg', review_count: 10 + i, tags: [], genres: [] }));
    const saved = await loadExplore('best-of-year');
    expect(saved.items.map(game => game.name)).toEqual(['Bravo', 'Alpha']);
    expect(saved.definition).toContain('review count');
    expect(saved.definition).not.toContain('library additions');
    const sorts = visibleExploreSorts('best-of-year', saved);
    expect(sorts[0]).toEqual({ label: 'Review count', value: 'default' });
    expect(sorts.some(option => option.value === 'want-to-play')).toBe(false);
    const named = await loadExplore('best-of-year', 1, 20, 2026, 'action', 'name-asc');
    expect(named.items.map(game => game.name)).toEqual(['Alpha', 'Bravo']);
    expect(named.definition).not.toContain('review count');
    expect(visibleExploreSorts('best-of-year', named).some(option => option.value === 'default')).toBe(false);
  });
  it('labels Browse relevance only when the genre ranking falls back to Browse', () => {
    const saved = { source:'catalogue' as const, count:0, page:1, pageSize:20, hasNext:false, items:[] };
    expect(visibleExploreSorts('genre', saved)[0].label).toBe('Popularity by reviews');
    expect(visibleExploreSorts('genre', { ...saved, fallbackOrder: 'browse' })[0].label).toBe('Browse order');
  });
  it('excludes a locally verified full release from provider TBA discovery without changing remaining interest counts',async()=>{
    state.rows=[{rawg_id:1,slug:'released',release_status:'released',tags:['Early Access'],cover_image:'https://images.igdb.com/igdb/image/upload/t_cover_big/co123.jpg'}];
    state.upcoming.mockResolvedValue({count:2,results:[1,2].map(id=>({id,slug:`game-${id}`,name:`Game ${id}`,released:null,tba:true,rating:0,ratings_count:0,background_image:'poster.jpg',tags:[],genres:[],platforms:[],added:123,added_by_status:{toplay:17}}))});
    const result=await loadExplore('best-of-year');
    expect(result.count).toBe(1);
    expect(result.items[0]).toMatchObject({slug:'game-2',added:123,toplay:17,metricSource:'rawg'});
  });
  it('keeps verified full releases out of the legacy upcoming fallback despite historical tags',async()=>{
    state.upcoming.mockRejectedValue(new Error('Provider unavailable'));
    state.rows=[{id:'1',slug:'released',title:'Released',release_date:'2020-09-17',release_status:'released',tags:['Early Access'],genres:[],cover_image:'poster.jpg'},
      {id:'2',slug:'awaiting',title:'Awaiting',release_date:'2099-01-01',release_status:null,tags:['Early Access'],genres:[],cover_image:'poster.jpg'}];
    expect((await loadExplore('best-of-year')).items).toEqual([]);
    const result=await loadExplore('best-of-year',1,20,2026,'action','with-early-access');
    expect(result.items.map(item=>item.slug)).toEqual(['awaiting']);
    expect(result.items[0]).toMatchObject({added:0,toplay:0,metricSource:'catalogue'});
  });
  it('sorts the complete result set before slicing and keeps the Top 250 ranks stable under filters', async () => {
    state.rows = Array.from({ length: 40 }, (_, i) => ({ id: String(i), slug: `game-${i}`, title: `Game ${String(39-i).padStart(2,'0')}`, score: 60+i, review_count:10000, release_date:'2025-01-01', platforms: i%2 ? ['PC'] : ['PlayStation 5'], tags:[], genres:[] }));
    const first = await loadExplore('popular-in-year', 1, 5, 2025, 'action', 'name-asc');
    expect(first.items.map(i => i.name)).toEqual(['Game 00','Game 01','Game 02','Game 03','Game 04']);
    const ranked = await loadExplore('all-time', 1, 5, 2025, 'action', 'rating', 'PC');
    expect(ranked.items.map(i => i.rank)).toEqual([1,3,5,7,9]);
  });
  it('never substitutes Verdict when RAWG ranking is unavailable', async () => {
    vi.stubEnv('NEXT_PUBLIC_VERDICT_CHARTS','1');
    await expect(loadExplore('all-time')).rejects.toThrow('Saved community ranking unavailable');
    await expect(loadExplore('popular-in-year', 1, 20, 2025, 'action', 'default')).rejects.toThrow('Saved community ranking unavailable');
  });
  it('uses deterministic slug tie breaks', () => {
    const items = [{ name:'Same', slug:'b' }, { name:'Same', slug:'a' }] as RawgListGameItem[];
    expect(sortExploreItems(items, 'name-asc', 'genre').map(i => i.slug)).toEqual(['a','b']);
  });
  it('records failed provider work and the accurate catalogue fallback separately', async () => {
    state.upcoming.mockRejectedValue(new Error('provider unavailable'));
    const timings: [string,number][] = [];
    const result = await loadExplore('best-of-year',1,20,2025,'action','default','',(phase,ms)=>timings.push([phase,ms]));
    expect(result).toMatchObject({source:'catalogue',degraded:true,items:[]});
    expect(timings.map(([phase])=>phase)).toEqual(['snapshot','legacy_pool']);
    expect(timings.every(([,ms])=>Number.isFinite(ms)&&ms>=0)).toBe(true);
  });
  it('uses title cover art instead of a gameplay header for year and genre grids', async () => {
    state.rows = [{ slug:'game', title:'Game', release_date:'2026-05-02', cover_image:'poster.jpg', header_image:'gameplay.jpg', score:90, tags:[], genres:[] }];
    expect((await loadExplore('popular-in-year',1,20,2026)).items[0].image).toBe('poster.jpg');
  });
  it.each(['compact', 'legacy'])('reuses stored artwork without Steam HEAD calls on the %s path', async mode => {
    const rows = Array.from({ length: 16 }, (_, index) => ({
      id: String(index), slug: 'game-' + String(index).padStart(2, '0'), title: 'Game ' + index,
      release_date: '2020-01-01', score: 90, verdict_score: 90, confidence: 1,
      review_count: 1000, tags: [], genres: [], platforms: ['PC'], steam_app_id: index + 100,
      cover_image: index === 10 ? 'https://media.rawg.io/media/screenshots/game.jpg'
        : 'https://images.igdb.com/igdb/image/upload/t_cover_big/co123.jpg',
      ranking_score: 90, rank: index + 1,
    }));
    state.rows = rows;
    if (mode === 'compact') state.compact = { count: 16, rows, fetchedAt: new Date().toISOString() };
    const externalFetch = vi.fn();
    vi.stubGlobal('fetch', externalFetch);
    const result = await loadExplore('all-time', 1, 16, 2025, 'action', 'rating');
    expect(externalFetch).not.toHaveBeenCalled();
    expect(result.items.find(item => item.slug === 'game-10')).toMatchObject({
      image: 'https://media.rawg.io/media/screenshots/game.jpg', imageKind: 'artwork',
    });
    expect(result.items.filter(item => item.imageKind === 'cover')).toHaveLength(15);
  });
});
