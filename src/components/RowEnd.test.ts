import { expect, it } from 'vitest';
import { leadSpan, rowEnd } from './RowEnd';
import { eventState } from './CalendarPreview';

it('fills exactly the places left at every grid width', () => {
  for (let count = 1; count <= 48; count++) {
    const { style, full, needed } = rowEnd(count);
    for (const size of [2, 3, 4, 6]) {
      const gap = (style as Record<string, number>)['--end-' + size];
      expect((count + gap) % size).toBe(0);
      expect(full.split(' ').includes(String(size))).toBe(gap === 0);
    }
    expect(needed).toBe(count % 12 !== 0);
  }
  expect(rowEnd(0).needed).toBe(false);
});

it('lets the first card absorb the spare places in two and three columns', () => {
  for (let count = 1; count <= 30; count++) {
    const { cell } = leadSpan(count);
    const two = /sm:col-span-2/.test(cell) ? 2 : 1;
    const three = Number(/lg:col-span-(\d)/.exec(cell)?.[1] ?? two);
    expect((count - 1 + two) % 2, `two columns, ${count}`).toBe(0);
    expect((count - 1 + three) % 3, `three columns, ${count}`).toBe(0);
  }
});

it('describes an event by what matters now', () => {
  const now = Date.parse('2027-01-01T12:00:00Z');
  const at = (hours: number, length: number | null = 2) => eventState({ start: now + hours * 3_600_000, end: length === null ? null : now + (hours + length) * 3_600_000 }, now);
  expect(at(-1)).toEqual({ label: 'Live now', live: true });
  expect(at(-3)).toEqual({ label: 'Ended', past: true });
  expect(at(-3, null)).toEqual({ label: 'Ended', past: true });
  expect(at(0.5).label).toBe('Starts in 30 min');
  expect(at(1).label).toBe('Starts in 1 hour');
  expect(at(24).label).toBe('Tomorrow');
  expect(at(240).label).toBe('In 10 days');
});
