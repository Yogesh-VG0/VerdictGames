import { it, expect } from 'vitest';
import { calendarDestination, calendarFilters, matchesCalendarEntry } from './calendar-filters';
import { PLATFORM_FILTER_OPTIONS } from '@/components/ui/PlatformIcon';

it('round trips every calendar filter and month without turning a family into an exact generation', () => {
  for (const { value } of PLATFORM_FILTER_OPTIONS) for (const future of [true, false]) {
    const path = calendarDestination('2025-12', value, future);
    expect(calendarFilters(new URL(path, 'https://example.test').searchParams)).toEqual({
      month: '2025-12', platform: value, future,
    });
  }
  expect(calendarFilters(new URLSearchParams('platform=unknown&from=any'))).toMatchObject({platform:'All',future:false});
});
it('uses the release event platform and includes the local day', () => {
  const row = { releaseDate:'2026-12-13', platforms:['PC','Nintendo Switch 2'], calendarEntryPlatforms:['PC'] } as const;
  const game = { ...row, platforms:[...row.platforms], calendarEntryPlatforms:[...row.calendarEntryPlatforms] };
  expect(matchesCalendarEntry(game,['Nintendo Switch 2'])).toBe(false);
  expect(matchesCalendarEntry(game,['PC'],'2026-12-13')).toBe(true);
  expect(matchesCalendarEntry(game,[],'2026-12-14')).toBe(false);
});
