import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { buildCalendarMonthOptions, buildCalendarPagePath, getCalendarDay, getCalendarMonthKey } from '@/lib/utils/gx-calendar';

import { calendarDestination } from '@/lib/utils/calendar-filters';
import { parseExploreFilters } from '@/lib/utils/explore-filters';
import { dailyCacheControl, observeUtcDay } from '@/lib/utils/utc-day';
import { releaseWindow } from '@/lib/utils/release-window';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it.each([
  ['2026-12-31T23:59:59.999Z', '2026-12-31', '2026-12', '2026-09', '2027-08'],
  ['2027-01-01T00:00:00.000Z', '2027-01-01', '2027-01', '2026-10', '2027-09'],
])('moves the implicit Calendar month at the UTC year boundary: %s', (instant, day, month, first, last) => {
  vi.setSystemTime(new Date(instant));
  expect(getCalendarDay(new Date())).toBe(day);
  expect(getCalendarMonthKey()).toBe(month);
  const options = buildCalendarMonthOptions(month);
  expect([options[0].key, options.at(-1)!.key]).toEqual([first, last]);
  expect(options.map(option => option.key)).toContain('2027-01');
  expect(buildCalendarPagePath(month)).toBe('/calendar');
});

it('keeps December 2026 addressable after the rollover', () => {
  vi.setSystemTime(new Date('2027-01-01T00:00:00Z'));
  expect(buildCalendarPagePath('2026-12')).toBe('/calendar?month=2026-12');
  expect(buildCalendarMonthOptions('2026-12').find(option => option.key === '2026-12')).toMatchObject({ label: 'December 2026' });
});

it('retains a bookmarked current month while changing platform and evidence filters', () => {
  vi.setSystemTime(new Date('2026-12-31T23:59:59.999Z'));
  const href = calendarDestination('2026-12', 'Nintendo Switch 2', false, undefined, 'Confirmed', true);
  expect(href).toBe('/calendar?month=2026-12&platform=switch-2&status=confirmed');
  expect(calendarDestination('2026-12', 'All', false)).toBe('/calendar');
  const get = (name: string) => name === 'type' ? 'popular-in-year' : null;
  expect(parseExploreFilters(get).year).toBe(2025);
  vi.advanceTimersByTime(1);
  expect(parseExploreFilters(get).year).toBe(2026);
  expect(parseExploreFilters(key => key === 'year' ? '2025' : get(key)).year).toBe(2025);
  expect(releaseWindow('week', new Date())).toEqual({
    first:'2026-12-28', last:'2027-01-03', months:['2026-12','2027-01'],
  });
});

it('rechecks visible days once at midnight and once after sleeping through a leap day', () => {
  vi.setSystemTime(new Date('2026-12-31T23:59:59Z'));
  const page = Object.assign(new EventTarget(), { setTimeout, clearTimeout });
  const doc = Object.assign(new EventTarget(), {visibilityState:'visible'});
  vi.stubGlobal('window', page);
  vi.stubGlobal('document', doc);
  const refresh = vi.fn();
  const stop = observeUtcDay('2026-12-31', refresh);
  vi.advanceTimersByTime(999);
  expect(refresh).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(refresh.mock.calls).toEqual([['2027-01-01']]);
  doc.visibilityState = 'hidden';
  doc.dispatchEvent(new Event('visibilitychange'));
  expect(vi.getTimerCount()).toBe(0);
  vi.setSystemTime(new Date('2028-03-01T12:00:00Z'));
  doc.visibilityState = 'visible';
  page.dispatchEvent(new Event('pageshow'));
  doc.dispatchEvent(new Event('visibilitychange'));
  expect(refresh.mock.calls).toEqual([['2027-01-01'],['2028-03-01']]);
  stop();
  vi.advanceTimersByTime(86_400_000);
  page.dispatchEvent(new Event('pageshow'));
  expect(refresh).toHaveBeenCalledTimes(2);
  expect(vi.getTimerCount()).toBe(0);
});

it('does not let stale serving cross a UTC cache boundary', () => {
  const start = Date.parse('2026-12-31T23:54:00Z');
  expect(dailyCacheControl(start,300,3600,start)).toBe('s-maxage=300, stale-while-revalidate=60');
  expect(dailyCacheControl(start,300,3600,start+359_500)).toBe('no-store');
  expect(dailyCacheControl(start,300,3600,start+361_000)).toBe('no-store');
});
