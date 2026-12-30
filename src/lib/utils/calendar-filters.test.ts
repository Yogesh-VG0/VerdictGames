import { it, expect } from 'vitest';
import { eventSelection, calendarView, calendarDestination, calendarFilters, getCalendarStatus, matchesCalendarEntry } from './calendar-filters';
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
    expect(getCalendarStatus({ ...game, calendarEntryTag }, today).label).toBe('Unconfirmed');
  }
  expect(getCalendarStatus({ ...game, releaseStatus: 'upcoming' }, today).label).toBe('Unconfirmed');
  expect(getCalendarStatus({ ...game, releaseStatus: 'released' }, today).label).toBe('Released');
  expect(getCalendarStatus({ ...game, releaseStatus: 'early-access' }, today).label).toBe('Early Access');
  expect(getCalendarStatus({ ...game, releaseStatus: 'early-access',
    calendarOriginalReleaseDate: '2024-01-01' }, '2026-07-01').label).toBe('Upcoming');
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

it('keeps status and filter membership aligned at UTC midnight, regardless of stale scores', () => {
  const target = { releaseDate:'2027-01-01T00:00:00Z', score:95, releaseStatus:'announced' };
  expect(getCalendarStatus(target, '2026-12-31')).toMatchObject({label:'Upcoming', group:'Scheduled'});
  expect(getCalendarStatus(target, '2027-01-01')).toMatchObject({label:'Unconfirmed', group:'Unconfirmed'});
  expect(getCalendarStatus({...target,releaseStatus:'delayed'}, '2027-01-02')).toMatchObject({label:'Delayed', group:'Unconfirmed'});
  expect(getCalendarStatus({...target,releaseStatus:'released'}, '2027-01-01')).toMatchObject({label:'Released', group:'Confirmed'});
});

it('filters Today onward by the precise evidence day and excludes placeholders', () => {
  const target = { releaseDate:'2027-01-31', platforms:[], score:0 };
  const month = { ...target, releaseTiming:{precision:'month' as const, value:'2027-01'} };
  const day = { ...target, releaseTiming:{precision:'day' as const, value:'2027-01-01'} };
  expect(matchesCalendarEntry(month, [], '2027-01-01')).toBe(false);
  expect(matchesCalendarEntry(day, [], '2027-01-01')).toBe(true);
  expect(matchesCalendarEntry(day, [], '2027-01-02')).toBe(false);
  expect(getCalendarStatus(month,'2027-01-01')).toMatchObject({label:'TBA', group:'Unconfirmed'});
});

it.each(['week', 'last30'] as const)('defaults %s to notable games and keeps Show all in shared links', range => {
  expect(eventSelection(new URLSearchParams({ range })).notable).toBe(true);
  const href = calendarDestination('', 'All', false, range, 'All', false, { kind: 'all', notable: false });
  expect(eventSelection(new URL(href, 'https://example.org').searchParams).notable).toBe(false);
  expect(eventSelection(new URLSearchParams()).notable).toBe(false);
});
