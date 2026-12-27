import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

const state = vi.hoisted(() => ({
  cache: new Map<string, Promise<unknown>>(), calls: [] as {columns:string; ids?:string[]; filters:unknown[][]; range:number[]}[],
  active: 0, peak: 0, failChunk: false, failClassificationFallback:false, bypassCache:false, availableRows:1000,
}));
vi.mock('next/cache', () => ({unstable_cache: (fn:(...args:unknown[])=>Promise<unknown>, keys:string[]) => (...args:unknown[]) => {
  if (state.bypassCache) return fn(...args);
  const key = JSON.stringify([keys, args]);
  if (!state.cache.has(key)) {
    const pending = fn(...args).catch(error => {state.cache.delete(key); throw error;});
    state.cache.set(key, pending);
  }
  return state.cache.get(key);
}}));
const rows = Array.from({length:1000}, (_, index) => ({
  id:`game-${index}`, slug:`game-${index}`, title:`Game ${index}`, steam_app_id:1000+index,
  release_date:'2025-01-01', created_at:new Date(Date.UTC(2026, 0, 1, 0, 0, 1000-index)).toISOString(),
  platforms:['PC'], genres:['Action'], tags:['Singleplayer'], developer:'Studio', publisher:'Studio',
  cover_image:'https://images.igdb.com/co123.jpg', header_image:'https://images.igdb.com/co123.jpg',
  description:'A complete standalone action adventure with a substantial story.',
  score:90, verdict_score:90, confidence:0.9, review_count:1000000, steam_total_count:1000000,
  steam_positive_count:950000, current_players:1000, momentum:0.2, is_provisional:false, verdict_label:'MUST PLAY',
  players_updated_at:'2026-11-19T11:59:00Z',
  explore_primary_safe:true as boolean|null, is_adult:false,
}));
vi.mock('@/lib/supabase/public', () => ({hasPublicSupabaseEnv:()=>true, getPublicSupabase:()=>({from:()=>{
  const query:Record<string,unknown> = {};
  let ids:string[]|undefined, columns='', range=[0,999];
  let signal:AbortSignal;
  const filters:unknown[][]=[];
  for (const method of ['or','gte','gt','lte','not','neq','order','contains','eq']) {
    query[method]=(...args:unknown[])=>{filters.push([method,...args]);return query;};
  }
  query.abortSignal=(value:AbortSignal)=>{signal=value;return query;};
  query.select=(value:string)=>{columns=value;return query;};
  query.in=(_field:string,values:string[])=>{ids=values;return query;};
  query.range=(a:number,b:number)=>{range=[a,b];return query;};
  query.then=(resolve:(value:unknown)=>unknown, reject:(error:unknown)=>unknown)=>{
    state.calls.push({columns,ids,filters,range});
    return (async()=>{
      const hydration=Boolean(ids && ids.length>25);
      if(hydration){state.active++;state.peak=Math.max(state.peak,state.active);}
      try {
        await new Promise(done=>setTimeout(done,2));
        signal.throwIfAborted();
        if(state.failChunk && ids?.includes('game-200'))return {data:null,error:{code:'57014'}};
        if(state.failClassificationFallback && columns.includes('description'))return {data:null,error:{code:'57014'}};
        // Hydration is deliberately unordered: the loader must restore the ID cohort.
        const selected=ids?rows.filter(row=>ids!.includes(row.id)).reverse():rows.slice(range[0],Math.min(range[1]+1,state.availableRows));
        return {data:selected.map(row=>Object.fromEntries(Object.entries(row).filter(([key])=>columns.split(',').includes(key)))),error:null};
      } finally {if(hydration)state.active--;}
    })().then(resolve,reject);
  };
  return query;
}})}));
vi.mock('./homepage', () => ({ readSharedActivityCandidates: async () => rows.slice(0, 100) }));
import {loadSearchResults, readAuthoritativePreparedBrowse} from './search';

const request = {query:'',platform:'All',genre:'',year:'',monetization:'All',sort:'recently-added',page:1} as const;
describe('bounded Recently Added cohort',()=>{
  it('honours an explicit adult-only flag even when the stored classifier says safe', async () => {
    rows[0].is_adult = true;
    try {
      const result = await loadSearchResults(request);
      expect(result.items.map(game => game.id)).not.toContain('game-0');
      expect(result.items[0].id).toBe('game-1');
      expect(state.calls[0].columns.split(',')).toContain('is_adult');
      expect(state.calls.some(call => call.ids?.includes('game-0'))).toBe(false);
      expect(state.calls.find(call => call.ids)?.columns.split(',')).toContain('is_adult');
    } finally {
      rows[0].is_adult = false;
    }
  });
  it('looks up exact canonical slugs for punctuation-free title searches', async () => {
    await loadSearchResults({ ...request, query: 'Zeus Poseidon', sort: 'relevance' });
    expect(state.calls[0].filters).toContainEqual(['or', expect.stringContaining(',slug.eq.zeus-poseidon')]);
  });
  it('hydrates the certified cover on the exact Search result without caching the projected card', async () => {
    const original = rows[0];
    const id = '3d1931b3-14bf-4c68-8c77-207b819bc4b2';
    const cover = 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/1000/library_600x900_2x.jpg';
    rows[0] = { ...original, id, cover_image: 'https://media.rawg.io/media/games/abc/example.jpg' };
    vi.stubEnv('VERDICT_EDGE_INDEXED_LOOKUPS_ENABLED', 'true');
    vi.stubEnv('VERDICT_EDGE_BROWSE_ORIGIN', 'https://browse.account.workers.dev');
    vi.stubEnv('VERDICT_EDGE_BROWSE_KEY', 'b'.repeat(64));
    const observedAt = Date.now() - 2000;
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ success: true, data: {
      items: [{ id, slug: original.slug, publishedCover: { id: original.steam_app_id, observedAt, value: cover } }],
      page: 1, pageSize: 25, total: 1, totalIsExact: true, hasMore: false,
    } }, { headers: { 'Cache-Control': 'private, no-store', 'X-Verdict-Catalogue-Generation': 'a'.repeat(64),
      'X-Verdict-Catalogue-Certificate': 'c'.repeat(64), 'X-Verdict-Catalogue-Expires': String(Date.now() + 60_000) } })));
    try {
      const lookup = () => readAuthoritativePreparedBrowse({ ...request, query: 'Game 0', sort: 'relevance' });
      const [page, concurrent] = await Promise.all([lookup(), lookup()]);
      expect(concurrent).toEqual(page);
      expect(state.calls).toHaveLength(1);
      await lookup();
      expect(state.calls).toHaveLength(2);
      expect(page?.items).toEqual([expect.objectContaining({ id, slug: original.slug, coverImage: cover, verdictScore: 90 })]);
      expect(state.calls[0].columns.split(',')).toContain('last_enriched_at');
      expect(state.cache.size).toBe(0);
    } finally {
      rows[0] = original;
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    }
  });
  it('shares a cached hydrate across rankings while preserving each display order', async () => {
    const firstPage = rows.slice(0, 25);
    const original = firstPage.map(row => row.verdict_score);
    try {
      for (const row of firstPage) row.verdict_score = 99;
      const recent = await loadSearchResults(request);
      const rated = await loadSearchResults({ ...request, sort: 'top-rated' });
      const ids = (result: typeof recent) => result.items.map(row => row.id);
      expect([...ids(recent)].sort()).toEqual([...ids(rated)].sort());
      expect(ids(recent)).not.toEqual(ids(rated));
      expect(state.calls.filter(call => call.ids?.length === 25)).toHaveLength(1);
    } finally {
      firstPage.forEach((row, index) => { row.verdict_score = original[index]; });
    }
  });
  it('orders by catalogue addition time before quality, with stable ID ties',async()=>{
    const original=rows.slice(0,3).map(row=>({...row}));
    try{
      rows[0].verdict_score=80;rows[0].score=80;
      rows[1].verdict_score=99;rows[1].score=99;rows[2].created_at=rows[1].created_at;
      const result=await loadSearchResults(request);
      expect(result.items.slice(0,3).map(game=>game.id)).toEqual(['game-0','game-1','game-2']);
    }finally{original.forEach((row,index)=>Object.assign(rows[index],row));}
  });
  beforeEach(()=>{
    state.cache.clear();state.calls=[];state.active=0;state.peak=0;state.failChunk=false;state.failClassificationFallback=false;state.bypassCache=false;
    vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date('2026-11-19T12:00:00Z'));
  });
  it('fails closed if missing-classification metadata cannot be read',async()=>{
    const prior=rows[0].explore_primary_safe;
    try{
      rows[0].explore_primary_safe=null;state.failClassificationFallback=true;
      await expect(loadSearchResults(request)).rejects.toEqual({code:'57014'});
      expect(state.cache.size).toBe(0);
    }finally{rows[0].explore_primary_safe=prior;}
  });
  afterEach(()=>vi.useRealTimers());
  it('keeps all 1,000 candidates, restores their order and shares the cohort across pages',async()=>{
    const first=await loadSearchResults(request);
    const second=await loadSearchResults({...request,page:2});
    expect(first.total).toBe(1000);expect(first.totalIsExact).toBe(false);
    expect(first.items.map(row=>row.id)).toEqual(rows.slice(0,25).map(row=>row.id));
    expect(second.items.map(row=>row.id)).toEqual(rows.slice(25,50).map(row=>row.id));
    const initial=state.calls.filter(call=>!call.ids);
    expect(initial).toHaveLength(1);
    expect(initial[0].range).toEqual([0,999]);
    expect(initial[0].columns.split(',')).toContain('explore_primary_safe');
    expect(initial[0].columns.split(',')).not.toContain('description');
    expect(state.calls.filter(call=>call.ids).map(call=>call.ids!.length)).toEqual([25,25]);
  });
  it('loads original full safety metadata for an unclassified row and excludes classified unsafe rows',async()=>{
    const first=rows[0].explore_primary_safe,second=rows[1].explore_primary_safe;
    try{
      rows[0].explore_primary_safe=null;rows[1].explore_primary_safe=false;
      const result=await loadSearchResults(request);
      expect(result.items.some(row=>row.id==='game-0')).toBe(true);
      expect(result.items.some(row=>row.id==='game-1')).toBe(false);
      expect(state.calls.some(call=>call.ids?.length===1 && call.ids[0]==='game-0' && call.columns.includes('description'))).toBe(true);
    }finally{rows[0].explore_primary_safe=first;rows[1].explore_primary_safe=second;}
  });
  it('reapplies platform and release-year filters to every bounded read',async()=>{
    const result=await loadSearchResults({...request,platform:'PC',year:'2012'});
    expect(result.items).toHaveLength(25);
    expect(state.calls).toHaveLength(2);
    for(const call of state.calls){
      expect(call.filters).toContainEqual(['contains','platforms',['PC']]);
      expect(call.filters).toContainEqual(['gte','release_date','2012-01-01']);
      expect(call.filters).toContainEqual(['lte','release_date','2012-12-31']);
      expect(call.filters).toContainEqual(['order','created_at',{ascending:false}]);
    }
  });
  it('uses the homepage candidate set and rechecks visibility one activity page at a time',async()=>{
    const current = {...request,sort:'trending'} as const;
    const first = await loadSearchResults(current);
    const second = await loadSearchResults({...current,page:2});
    expect(first.totalIsExact).toBe(false);
    expect([...first.items,...second.items].map(row=>row.id)).toEqual(rows.slice(0,100).map(row=>row.id).sort((a,b)=>a.localeCompare(b)).slice(0,50));
    expect(state.calls.map(call=>call.ids?.length)).toEqual([25,25]);
  });
  it('coalesces simultaneous cohort refreshes even when the framework starts each callback',async()=>{
    state.bypassCache=true;
    const results=await Promise.all([1,2,3].map(page=>loadSearchResults({...request,page})));
    expect(results.every(result=>result.total===1000)).toBe(true);
    expect(new Set(results.flatMap(result=>result.items.map(row=>row.id))).size).toBe(75);
    expect(state.calls.filter(call=>!call.ids)).toHaveLength(1);
    expect(state.calls.filter(call=>call.ids).map(call=>call.ids!.length)).toEqual([25,25,25]);
  });
  it('bounds 500-row sorts after the same wide-read failure was observed in Top Rated',async()=>{
    const result=await loadSearchResults({...request,sort:'top-rated'});
    expect(result.total).toBe(500);expect(result.totalIsExact).toBe(false);
    expect(result.items.map(row=>row.id)).toEqual(rows.slice(0,500).map(row=>row.id).sort((a,b)=>a.localeCompare(b)).slice(0,25));
    expect(state.calls[0].columns).toBe('id');expect(state.calls[0].range).toEqual([0,499]);
    expect(state.calls.filter(call=>call.ids && call.ids.length>25).map(call=>call.ids!.length)).toEqual([125,125,125,125]);
    expect(state.peak).toBe(2);
  });
  it('does not rebuild a filtered Top Rated cohort for an empty second page', async () => {
    state.availableRows = 22;
    try {
      const filtered = { ...request, platform: 'PC', genre: 'Action', monetization: 'Free', sort: 'top-rated' } as const;
      const first = await loadSearchResults(filtered);
      const callsAfterFirst = state.calls.length;
      const next = await loadSearchResults({ ...filtered, page: 2 });
      expect(first).toMatchObject({ total: 22, totalIsExact: true, hasMore: false });
      expect(first.items).toHaveLength(22);
      expect(next).toMatchObject({ items: [], total: 22, totalIsExact: true, page: 2, hasMore: false });
      expect(state.calls).toHaveLength(callsAfterFirst);
      expect(state.calls.filter(call => !call.ids)).toHaveLength(1);
    } finally {
      state.availableRows = 1000;
    }
  });
  it('fails the entire read on a chunk error and does not retain a partial success',async()=>{
    const topRated = {...request,sort:'top-rated'} as const;
    state.failChunk=true;
    await expect(loadSearchResults(topRated)).rejects.toEqual({code:'57014'});
    await new Promise(done=>setTimeout(done,5));
    expect(state.active).toBe(0);
    expect(state.cache.size).toBe(0);
    state.failChunk=false;
    expect((await loadSearchResults(topRated)).total).toBe(500);
  });

  it('moves qualifying observations into Past Momentum when they pass 24 hours',async()=>{
    const trending = {...request,sort:'trending'} as const;
    expect((await loadSearchResults(trending)).items[0]?.trendingReason).toBe('Trending Up');
    vi.setSystemTime(new Date('2026-11-20T12:00:00Z'));
    expect((await loadSearchResults(trending)).items).toEqual([]);
    expect((await loadSearchResults({...trending,activity:'past'})).items[0]?.trendingReason).toBe('Past Momentum');
    expect(state.calls.map(call=>call.ids?.length)).toEqual([25,25]);
  });

  it('quarantines the removed Knockout City offer even with a stale positive free flag', async()=>{
    const id='55ef4fdd-01c6-414f-bdd5-938417c60ccc';
    await loadSearchResults({...request,monetization:'Free'});
    expect(state.calls[0].filters).toContainEqual(['or',
      `id.neq.${id},slug.neq.knockout-city,steam_app_id.is.null,steam_app_id.neq.1301210`]);
    const before=state.calls.length;
    await loadSearchResults({...request,monetization:'Unknown'});
    expect(state.calls[before].filters).toContainEqual(['or',
      expect.stringContaining(`and(id.eq.${id},slug.eq.knockout-city,steam_app_id.eq.1301210,monetization.eq.Free)`)]);
  });

  it('uses the same unlisted offer evidence for Free and Unknown on every Browse read',async()=>{
    const id='4211a9ca-92c8-4d03-b236-b5578ef9e927';
    await loadSearchResults({...request,monetization:'Free'});
    expect(state.calls.length).toBeGreaterThan(0);
    for (const call of state.calls) expect(call.filters).toContainEqual(['or',
      `id.neq.${id},slug.neq.half-life-2-lost-coast,steam_app_id.is.null,steam_app_id.neq.340,is_free.not.is.false`]);
    const before=state.calls.length;
    await loadSearchResults({...request,monetization:'Unknown'});
    expect(state.calls.length).toBeGreaterThan(before);
    for (const call of state.calls.slice(before)) expect(call.filters).toContainEqual(['or',
      expect.stringContaining(`and(id.eq.${id},slug.eq.half-life-2-lost-coast,steam_app_id.eq.340,monetization.eq.Free,is_free.is.false)`)]);
  });

  it('shares a ranked filtered cohort across pages while hydrating only each page',async()=>{
    const filtered = {...request,platform:'PC',year:'2025',genre:'Action',monetization:'Paid'} as const;
    const first = await loadSearchResults(filtered);
    const second = await loadSearchResults({...filtered,page:2});
    expect(first.items.map(game=>game.id)).toEqual(rows.slice(0,25).map(row=>row.id));
    expect(second.items.map(game=>game.id)).toEqual(rows.slice(25,50).map(row=>row.id));
    expect(state.calls.filter(call=>!call.ids)).toHaveLength(1);
    expect(state.calls.filter(call=>call.ids).map(call=>call.ids!.length)).toEqual([25,25]);
    for (const call of state.calls) expect(call.filters).toContainEqual(['or', expect.stringMatching(/^monetization\.eq\.Paid,and\(monetization\.eq\.Free,is_free\.is\.false,id\.in\./)]);
  });

  it('shares concurrent hydration of the same filtered page and releases it after completion',async()=>{
    state.bypassCache=true;
    const filtered = {...request,platform:'PC',genre:'Action'} as const;
    const results = await Promise.all([loadSearchResults(filtered),loadSearchResults(filtered),loadSearchResults(filtered)]);
    expect(results[0].items).toHaveLength(25);
    expect(results).toEqual([results[0],results[0],results[0]]);
    expect(state.calls.filter(call=>call.ids?.length===25)).toHaveLength(1);
    await loadSearchResults(filtered);
    expect(state.calls.filter(call=>call.ids?.length===25)).toHaveLength(2);
  });
});
