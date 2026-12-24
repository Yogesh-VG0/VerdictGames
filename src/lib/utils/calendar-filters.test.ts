import { it, expect } from 'vitest';
import { calendarView, calendarDestination, calendarFilters, getCalendarStatus, matchesCalendarEntry } from './calendar-filters';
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

it('does not infer a full launch from a passed milestone or a scheduled date', () => {
  const game = { releaseDate: '2026-08-01', score: 0 };
  const today = '2026-08-02';
  for (const calendarEntryTag of ['Full release pending', 'Early Access launch']) {
    expect(getCalendarStatus({ ...game, calendarEntryTag }, today).label).toBe('');
  }
  expect(getCalendarStatus({ ...game, releaseStatus: 'upcoming' }, today).label).toBe('Unconfirmed');
  expect(getCalendarStatus({ ...game, releaseStatus: 'released' }, today).label).toBe('Released');
  expect(getCalendarStatus({ ...game, releaseStatus: 'early-access' }, today).label).toBe('Early Access');
  expect(getCalendarStatus({ ...game, releaseStatus: 'early-access',
    calendarOriginalReleaseDate: '2024-01-01' }, '2026-07-01').label).toBe('Coming Soon');
});

it('keeps unmatched provider dates unconfirmed after midnight', () => {
  expect(getCalendarStatus({releaseDate:'2026-12-02', calendarHasDetailPage:false, score:0}, '2026-12-22').label).toBe('Unconfirmed');
  expect(getCalendarStatus({releaseDate:'2026-12-02', calendarHasDetailPage:true, releaseStatus:'released', score:0}, '2026-12-22').label).toBe('Released');
});

it('does not restore a hidden future-only filter when navigating back to the last 30 days', () => {
  const params = new URLSearchParams('range=last30&from=today&platform=switch-2');
  expect(calendarFilters(params)).toMatchObject({future:false, platform:'Nintendo Switch 2'});
  expect(calendarDestination('', 'Nintendo Switch 2', true, 'last30')).toBe('/calendar?range=last30&platform=switch-2');
  params.set('range', 'week');
  expect(calendarFilters(params).future).toBe(true);
});

it('preserves evidence filters through month, range and platform navigation', () => {
  for (const view of ['All','Confirmed','Scheduled','Unconfirmed'] as const) {
    for (const range of [undefined,'week','last30'] as const) {
      const path = calendarDestination('2026-12','Nintendo Switch 2',true,range,view);
      const query = new URL(path,'https://example.test').searchParams;
      expect(calendarView(query.get('status'))).toBe(view);
      expect(query.has('status')).toBe(view !== 'All');
      expect(calendarFilters(query)).toMatchObject({platform:'Nintendo Switch 2',future:range !== 'last30'});
    }
  }
  expect(calendarView(['confirmed','scheduled'])).toBe('All');
  expect(calendarView('__proto__')).toBe('All');
});
