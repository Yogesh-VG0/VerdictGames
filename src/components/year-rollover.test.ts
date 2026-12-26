import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { buildCalendarMonthOptions, buildCalendarPagePath, getCalendarDay, getCalendarMonthKey } from '@/lib/utils/gx-calendar';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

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
