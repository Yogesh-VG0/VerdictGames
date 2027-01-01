import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {NextRequest} from 'next/server';
import {buildSearchApiPath, buildSearchPagePath, getSearchRobotsRule, parseSearchPageState, searchGamesStateToFilters} from '@/lib/search';
const mocks=vi.hoisted(()=>({load:vi.fn(),configured:vi.fn()}));
vi.mock('@/lib/services/search',()=>({loadSearchResults:mocks.load,SEARCH_API_CACHE_CONTROL:'s-maxage=300, stale-while-revalidate=300',SEARCH_REVALIDATE_SECONDS:300}));
vi.mock('@/lib/supabase/public',()=>({hasPublicSupabaseEnv:mocks.configured}));
import {GET} from './route';
import {measureBrowsePhase} from '@/lib/services/homepage-timing';
describe('public search cache boundary',()=>{
  beforeEach(()=>{mocks.load.mockReset();mocks.configured.mockReturnValue(true);});
  afterEach(()=>vi.unstubAllEnvs());
  it('does not cache database or transport failures at any CDN layer',async()=>{
    mocks.load.mockRejectedValue(new Error('test database timeout'));
    const log=vi.spyOn(console,'warn').mockImplementation(()=>{});
    try {
      const response=await GET(new NextRequest('http://localhost/api/search?sort=recently-added'));
      expect(response.status).toBe(503);
      for(const header of ['cache-control','cdn-cache-control','vercel-cdn-cache-control']){
        expect(response.headers.get(header)).toContain('private, no-store');
      }
      expect(response.headers.get('vary')).toContain('Cookie');
    } finally {log.mockRestore();}
  });
  it('never publishes a temporary Browse fallback to the shared cache',async()=>{
    mocks.load.mockResolvedValueOnce({items:[],total:0,totalIsExact:false,notice:'Limited selection'});
    const response=await GET(new NextRequest('http://localhost/api/search'));
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
  });
  it('shares only simultaneous identical public reads and keeps responses independent', async()=>{
    mocks.load.mockResolvedValue({items:[],total:0});
    const search = (page: number) => GET(new NextRequest('http://localhost/api/search?page=' + page));
    const [a,b] = await Promise.all([search(1),search(1),search(2)]);
    expect(mocks.load).toHaveBeenCalledTimes(2);
    expect(a).not.toBe(b);
    expect(await a.json()).toEqual(await b.json());
    await search(1);
    expect(mocks.load).toHaveBeenCalledTimes(3);
  });
  it('records the failure category without private search or database text', async()=>{
    const log=vi.spyOn(console,'warn').mockImplementation(()=>{});
    try {
      mocks.load.mockRejectedValue({code:'57014',message:'private detail'});
      await GET(new NextRequest('http://localhost/api/search?q=private-query'));
      expect(log).toHaveBeenCalledWith('[API] Browse catalogue read failed', {reason:'query-cancelled',sort:'relevance'});
      expect(JSON.stringify(log.mock.calls)).not.toContain('private');
    } finally {log.mockRestore();}
  });
  it('retains public caching for successful catalogue responses',async()=>{
    mocks.load.mockResolvedValue({items:[],total:0});
    const response=await GET(new NextRequest('http://localhost/api/search'));
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('s-maxage=300, stale-while-revalidate=300');
  });
  it('reports named timing phases without search input or request metadata', async () => {
    mocks.load.mockImplementation(() => measureBrowsePhase('browse_edge', () => ({ items: [], total: 0 })));
    const response = await GET(new NextRequest('http://localhost/api/search?q=unpublished-query', {
      headers: { cookie: 'session=private-session' },
    }));
    expect(response.headers.get('server-timing')).toMatch(
      /^browse_total;dur=[\d.]+, browse_edge;dur=[\d.]+, browse_serialization;dur=[\d.]+$/,
    );
  });
  it('reports missing configuration without attempting a read',async()=>{
    mocks.configured.mockReturnValue(false);
    const response=await GET(new NextRequest('http://localhost/api/search?q=Hades'));
    expect(response.status).toBe(503);
    expect(response.headers.get('retry-after')).toBe('30');
    expect(mocks.load).not.toHaveBeenCalled();
  });
  it('keeps time-sensitive Trending results out of the response CDN',async()=>{
    mocks.load.mockResolvedValue({items:[],total:0});
    const response=await GET(new NextRequest('http://localhost/api/search?sort=trending'));
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
  });
  it('keeps prepared Browse responses out of the response CDN without changing filtered search',async()=>{
    vi.stubEnv('VERDICT_EDGE_BROWSE_ENABLED','true');
    vi.stubEnv('VERDICT_EDGE_BROWSE_EXPIRES_AT','2099-01-01T00:00:00Z');
    mocks.load.mockResolvedValue({items:[],total:0});
    const browse=await GET(new NextRequest('http://localhost/api/search?sort=recently-added'));
    const search=await GET(new NextRequest('http://localhost/api/search?q=Hades'));
    expect(browse.headers.get('cache-control')).toBe('no-store');
    expect(search.headers.get('cache-control')).toBe('s-maxage=300, stale-while-revalidate=300');
  });
  it('preserves evidence filters through both URL serializers and keeps responses out of the CDN', async () => {
    const after = 'a'.repeat(64) + '.98';
    const path = '/search?minReviews=1000&mode=co-op&genre=Action&platform=Nintendo+Switch&page=2&after=' + after;
    const state = parseSearchPageState(new URL('http://localhost' + path).searchParams);
    expect(state.games.discoveryError).toBeUndefined();
    expect(getSearchRobotsRule(state)).toBe('noindex,follow');
    expect(parseSearchPageState(new URL('http://localhost' + buildSearchPagePath(state)).searchParams)).toEqual(state);
    const apiPath = buildSearchApiPath(searchGamesStateToFilters(state.games));
    mocks.load.mockResolvedValue({ items: [], total: 0 });
    const response = await GET(new NextRequest('http://localhost' + apiPath));
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(mocks.load).toHaveBeenCalledWith(state.games);
    expect(buildSearchApiPath({ minReviews: '1000', mode: 'multiplayer' })).not.toBe(buildSearchApiPath({ minReviews: '1000', mode: 'co-op' }));
  });
  it.each(['minReviews=42', 'mode=', 'mode=co-op&mode=multiplayer', 'mode=co-op&q=Hades',
    'mode=co-op&sort=top-rated', 'mode=co-op&page=2', 'mode=co-op&platform=Android', 'mode=co-op&platform=invalid',
    'mode=co-op&tab=deals', 'mode=co-op&activity=rising'])('rejects unsupported scope before a read for %s', async query => {
    const response = await GET(new NextRequest('http://localhost/api/search?' + query));
    expect(response.status).toBe(400);
    expect(response.headers.get('vercel-cdn-cache-control')).toContain('no-store');
    expect(mocks.load).not.toHaveBeenCalled();
  });
});
