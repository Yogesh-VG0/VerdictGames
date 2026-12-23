import { expect, it } from 'vitest';
import { calendarPlatformOption } from '@/components/ui/PlatformIcon';
import { discoveryLink, EXPLORE_PLATFORMS } from './explore-filters';
import { calendarDestination } from './calendar-filters';
import { parseSearchPageState } from '@/lib/search';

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
