import { expect, it } from 'vitest';
import { calendarPlatformOption } from '@/components/ui/PlatformIcon';
import { isExploreChart, discoveryGroups, discoveryLink, exploreFilterKey, EXPLORE_PLATFORMS, parseExploreFilters } from './explore-filters';
import { calendarDestination } from './calendar-filters';
import { discoveryScopeError, parseSearchPageState } from '@/lib/search';

it('keeps discovery links scoped without duplicating the annual selector or credits', () => {
  for (const platform of EXPLORE_PLATFORMS) {
    const filters = parseExploreFilters(key => key === 'platform' ? platform : null);
    const links = discoveryGroups(filters, true).flatMap(group => group.links);
    expect(links.some(link => /popular-in-year|#studios/.test(link.href))).toBe(false);
    for (const {href} of links.filter(link => link.href.startsWith('/explore?'))) {
      expect(isExploreChart(Object.fromEntries(new URL(href, 'https://example.test').searchParams))).toBe(true);
      const state = parseSearchPageState(new URL(href, 'https://example.test').searchParams);
      expect(discoveryScopeError(state.games)).toBeUndefined();
      expect(state.games.platform).toBe(platform);
    }
    expect(links.some(link => link.href.startsWith('/search'))).toBe(false);
    expect(links.find(link => link.label === 'Most Played')?.href).toContain('activity=popular');
    expect(discoveryGroups(filters, false).flatMap(group => group.links)
      .some(link => /highest-rated|hidden-gems|developers/.test(link.href))).toBe(false);
  }
});

it('keeps distinct metric, platform and page keys and annual defaults', () => {
  const params = new URLSearchParams('type=best-of-year&platform=PC&page=2&sort=want-to-play');
  const current = parseExploreFilters(key => params.get(key));
  expect(current.sort).toBe('want-to-play');
  const keys = [current, {...current, sort:'default' as const}, {...current, page:1}, {...current, platform:''}].map(exploreFilterKey);
  expect(new Set(keys).size).toBe(4);
  expect(parseExploreFilters(key => key === 'type' ? 'popular-in-year' : null, 2027))
    .toMatchObject({year:2026,sort:'popular'});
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
