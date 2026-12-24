import { expect, it } from 'vitest';
import { calendarPlatformOption } from '@/components/ui/PlatformIcon';
import { discoveryGroups, discoveryLink, EXPLORE_PLATFORMS, parseExploreFilters } from './explore-filters';
import { calendarDestination } from './calendar-filters';
import { discoveryScopeError, parseSearchPageState } from '@/lib/search';

it('rolls annual links forward and keeps supported platform and order without leaking paging', () => {
  for (const platform of EXPLORE_PLATFORMS) {
    for (const sort of ['default', 'rating', 'popular']) {
      const query = new URLSearchParams({type:'popular-in-year',platform,pageSize:'40',year:'2026',sort,page:'3'});
      const filters = parseExploreFilters(key => query.get(key), 2027);
      const groups = discoveryGroups(filters, 2027, true);
      expect(groups[0].links.map(link => [link.label, link.active])).toEqual([['Best of 2027 so far',false],['Best of 2026',true]]);
      for (const [index, link] of groups[0].links.entries()) {
        const params = new URL(link.href, 'https://example.test').searchParams;
        expect(parseExploreFilters(key => params.get(key), 2027)).toMatchObject({
          type:'popular-in-year', platform, sort, pageSize:40, year:2027-index, page:1,
        });
      }
      for (const {href} of groups.flatMap(group => group.links).filter(link => link.href.startsWith('/search?'))) {
        const parsed = new URL(href, 'https://example.test');
        const state = parseSearchPageState(parsed.searchParams);
        expect(discoveryScopeError(state.games)).toBeUndefined();
      }
    }
  }
});

it('never transfers RAWG All-Time order onto annual review rankings or exposes disabled charts', () => {
  const filters = parseExploreFilters(key => key === 'type' ? 'all-time' : null, 2026);
  const groups = discoveryGroups(filters, 2026, false);
  const params = new URL(groups[0].links[1].href, 'https://example.test').searchParams;
  expect(parseExploreFilters(key => params.get(key), 2026)).toMatchObject({type:'popular-in-year',sort:'popular',year:2025});
  expect(groups.flatMap(group => group.links).some(link => /highest-rated|hidden-gems|developers|#studios/.test(link.href))).toBe(false);
});

it('keeps Switch 2 exact and uses families only for generations with no dedicated Calendar option', () => {
  for (const value of EXPLORE_PLATFORMS) {
    const option = calendarPlatformOption(value);
    expect(option?.value).toBe(value === 'PlayStation 4' ? 'PlayStation 5' : value === 'Xbox One' ? 'Xbox Series X|S' : value);
  }
  expect(calendarDestination('',calendarPlatformOption('Nintendo Switch 2')!.value,false,'week')).toBe('/calendar?range=week&platform=switch-2');
  expect(calendarPlatformOption('')).toBeUndefined();
});

it('preserves valid platform, activity, sort and studio fragment across Explore and Browse', () => {
  for (const value of EXPLORE_PLATFORMS) {
    for (const path of ['/search?sort=upcoming','/search?sort=trending&activity=popular','/search?sort=most-reviewed#studios']) {
      const dest=new URL(discoveryLink(path,value),'https://example.test');
      const state=parseSearchPageState(dest.searchParams);
      const unsupported=path.endsWith('#studios') && ['Android','iOS'].includes(value);
      expect(state.games.platform).toBe(unsupported ? 'All' : value);
      expect(state.games.sort).toBe(dest.searchParams.get('sort'));
      if(path.includes('popular')) expect(state.games.activity).toBe('popular');
      if(path.includes('#')) expect(dest.hash).toBe('#studios');
    }
  }
  expect(discoveryLink('/developers','PC')).toBe('/developers');
  expect(discoveryLink('/search?sort=upcoming','unknown')).toBe('/search?sort=upcoming');
});
