import { afterEach, expect, it, vi } from 'vitest';
import { readCalendarSnapshot } from './calendar-snapshot';
import { boundedHomepageRead } from './homepage-budget';

const read = vi.hoisted(() => vi.fn());
vi.mock('@/lib/supabase/server', () => ({
  getServerSupabase: () => ({
    from: () => ({
      select() { return this; },
      eq() { return this; },
      abortSignal() { return this; },
      maybeSingle: read,
    }),
  }),
}));

const now = Date.parse('2027-03-01T00:00:00Z');
const events = ['2027-01-31', '2027-02-14', '2027-03-01'].map((date, i) => ({
  igdb: i + 1, title: 'Fixture ' + i, slug: 'fixture-' + i, steam: null, date,
  kind: 'full', cover: 'co1', shot: null, platforms: ['PlayStation 5'], seen: now,
}));
const ok = { data: { fetched_at: new Date(now).toISOString(), payload: { version: 1, events } } };
afterEach(() => { vi.unstubAllEnvs(); read.mockReset(); });

it('reads one feed across three months without sharing filtered results or stale data', async () => {
  vi.stubEnv('VERDICT_CALENDAR_EVENTS', 'igdb-v1');
  read.mockResolvedValue(ok);
  const results = await Promise.all(events.map(e => readCalendarSnapshot(e.date.slice(0, 7), now)));
  expect(results.map(r => r?.rows)).toEqual(events.map(e => [e]));
  expect(read).toHaveBeenCalledTimes(1);
  await readCalendarSnapshot('2027-03', now);
  expect(read).toHaveBeenCalledTimes(2);
});

it('shares neither errors after settlement nor caller-specific deadlines', async () => {
  vi.stubEnv('VERDICT_CALENDAR_EVENTS', 'igdb-v1');
  read.mockRejectedValueOnce(Error('offline')).mockResolvedValue(ok);
  const load = () => readCalendarSnapshot('2027-03', now);
  const pair = await Promise.allSettled([load(), load()]);
  expect(pair.map(r => r.status)).toEqual(['rejected', 'rejected']);
  expect(read).toHaveBeenCalledTimes(1);
  const fresh = await Promise.all([boundedHomepageRead(1000, load), load()]);
  expect(fresh.map(r => r?.rows)).toEqual([[events[2]], [events[2]]]);
  expect(read).toHaveBeenCalledTimes(3);
});

it('evaluates source age for each reader and skips disabled or out-of-range reads', async () => {
  vi.stubEnv('VERDICT_CALENDAR_EVENTS', '');
  expect(await readCalendarSnapshot('2027-03', now)).toBeUndefined();
  vi.stubEnv('VERDICT_CALENDAR_EVENTS', 'igdb-v1');
  expect(await readCalendarSnapshot('2028-01', now)).toBeUndefined();
  read.mockResolvedValue(ok);
  const pair = await Promise.allSettled([now, now + 37 * 3600000].map(t => readCalendarSnapshot('2027-03', t)));
  expect(pair.map(r => r.status)).toEqual(['fulfilled', 'rejected']);
  expect(read).toHaveBeenCalledTimes(1);
});
