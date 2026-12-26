import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {NextRequest} from 'next/server';
const load=vi.hoisted(()=>vi.fn());
vi.mock('@/lib/services/explore',()=>({loadExplore:load,EXPLORE_TYPES:new Set(['best-of-year']),EXPLORE_GENRES:{action:'Action'},EXPLORE_SORTS:new Set(['default']),EXPLORE_PLATFORMS:new Set(['PC'])}));
import {GET} from './route';
describe('public discovery recovery cache lifetime',()=>{
 beforeEach(()=>{
  load.mockReset();
  vi.useFakeTimers({toFake:['Date']});
  vi.setSystemTime(new Date('2026-12-31T12:00:00Z'));
 });
 afterEach(()=>vi.useRealTimers());
 it.each([true,false])('keeps degraded=%s public with the appropriate recovery lifetime',async degraded=>{
  load.mockResolvedValue({items:[],count:0,degraded});
  const response=await GET(new NextRequest('https://example.test/api/rawg/lists?type=best-of-year'));
  expect(response.status).toBe(200);
  expect(response.headers.get('Cache-Control')).toContain(degraded?'s-maxage=60,':'s-maxage=3600,');
  expect(response.headers.get('Cache-Control')).toContain('public');
  expect(response.headers.get('Vary') || '').not.toContain('Cookie');
  expect(response.headers.get('CDN-Cache-Control')).toBeNull();
  expect(response.headers.get('Vercel-CDN-Cache-Control')).toBeNull();
 });
});

it('bounds annual and anticipated caches at midnight, preserving explicitly requested years', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    load.mockResolvedValue({items: [], count: 0});
    const annual = (extra = '') => GET(new NextRequest('https://example.test/api/rawg/lists?type=popular-in-year' + extra));
    vi.setSystemTime(new Date('2026-12-31T23:59:50Z'));
    expect((await annual()).headers.get('cache-control')).toBe('public, s-maxage=10, stale-while-revalidate=0');
    expect(load.mock.lastCall?.[3]).toBe(2025);
    load.mockImplementationOnce(() => {
      vi.setSystemTime(new Date('2027-01-01T00:00:00Z'));
      return {items: [], count: 0};
    });
    const crossing = await GET(new NextRequest('https://example.test/api/rawg/lists?type=best-of-year'));
    expect(crossing.headers.get('cache-control')).toBe('no-store');
    await annual();
    expect(load.mock.lastCall?.[3]).toBe(2026);
    await annual('&year=2025');
    expect(load.mock.lastCall?.[3]).toBe(2025);
  } finally { vi.useRealTimers(); }
});
