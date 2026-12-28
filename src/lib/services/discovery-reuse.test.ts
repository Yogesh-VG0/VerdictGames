import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { catalogueYears, upcomingCandidateIds, savedBrowseIndex } from './public-discovery';

const mocks = vi.hoisted(() => ({ snapshot: vi.fn(), legacy: vi.fn(), checked: vi.fn() }));
vi.mock('./public-verdict-ranks', () => ({ checkedExclusions: mocks.checked, rankColumns: 'id,slug,title' }));
vi.mock('next/cache', () => ({ unstable_cache: (_read:unknown, keys:string[]) => keys.includes('discovery-public-v10') ? mocks.legacy : mocks.snapshot }));
const pack = (year: number) => gzipSync(JSON.stringify({
  revision: 'a'.repeat(64), witnesses: ['highest-rated-v2'],
  years: { 'all:All': [year], 'released:All': [year] },
  rows: [{ id: String(year) }], upcoming: [0], browse: [0],
})).toString('base64');

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(Date.parse('2026-12-28T05:30Z'));
  vi.resetAllMocks();
  mocks.checked.mockReturnValue(['a']);
  mocks.legacy.mockRejectedValue(Error('missing legacy'));
  mocks.snapshot.mockResolvedValue(pack(2026));
});
afterEach(() => vi.useRealTimers());

it('reuses the existing decoded snapshot without extending the five minute deadline', async () => {
  expect(await catalogueYears()).toEqual([2026]);
  vi.setSystemTime(Date.now() + 299999);
  expect(await catalogueYears('released')).toEqual([2026]);
  expect(await upcomingCandidateIds()).toEqual(['2026']);
  expect(mocks.snapshot).toHaveBeenCalledTimes(1);
  expect(mocks.checked).toHaveBeenCalledTimes(3);
  vi.setSystemTime(Date.now() + 1);
  mocks.snapshot.mockResolvedValue(pack(2027));
  expect(await catalogueYears()).toEqual([2027]);
  expect(mocks.snapshot).toHaveBeenCalledTimes(2);
});

it('checks exclusions even on hits and never crosses a six hour boundary', async () => {
  vi.setSystemTime(Date.parse('2026-12-28T05:59:59Z'));
  expect(await catalogueYears()).toEqual([2026]);
  mocks.checked.mockImplementationOnce(() => { throw Error('binding'); });
  await expect(catalogueYears()).rejects.toThrow('binding');
  mocks.checked.mockReturnValue(['b']);
  mocks.snapshot.mockResolvedValue(pack(2028));
  expect(await catalogueYears()).toEqual([2028]);
  vi.setSystemTime(Date.now() + 1000);
  mocks.snapshot.mockResolvedValue(pack(2029));
  expect(await catalogueYears()).toEqual([2029]);
});

it('never promotes the fallback or hides recovery, and keeps saved-only lookups independent', async () => {
  mocks.checked.mockReturnValue(['c']);
  mocks.snapshot.mockRejectedValueOnce(Error('refresh')).mockResolvedValueOnce(pack(2025));
  expect(await catalogueYears()).toEqual([2025]);
  expect(await catalogueYears()).toEqual([2026]);
  mocks.snapshot.mockResolvedValue(pack(2027));
  expect((await savedBrowseIndex()).years['all:All']).toEqual([2027]);
  expect(await catalogueYears()).toEqual([2027]);
  expect(mocks.snapshot).toHaveBeenCalledTimes(5);
});

it('retries malformed compressed data instead of retaining it', async () => {
  mocks.checked.mockReturnValue(['d']);
  mocks.snapshot.mockResolvedValueOnce('invalid');
  await expect(catalogueYears()).rejects.toThrow();
  expect(await catalogueYears()).toEqual([2026]);
});

it('does not retain a valid gzip envelope with a missing year directory', async () => {
  mocks.checked.mockReturnValue(['e']);
  mocks.snapshot.mockResolvedValueOnce(gzipSync('{}').toString('base64'));
  await expect(catalogueYears()).rejects.toThrow();
  expect(await catalogueYears()).toEqual([2026]);
});

it('keeps concurrent callers on one pending read and retries after a clock reversal', async () => {
  mocks.checked.mockReturnValue(['f']);
  const values = await Promise.all([catalogueYears(), upcomingCandidateIds(), catalogueYears('released')]);
  expect(values).toEqual([[2026], ['2026'], [2026]]);
  expect(mocks.snapshot).toHaveBeenCalledTimes(1);
  vi.setSystemTime(Date.now() - 100);
  mocks.snapshot.mockResolvedValue(pack(2028));
  expect(await catalogueYears()).toEqual([2028]);
});

it('prefers the current gzip generation to a previous window without promoting it', async () => {
  mocks.checked.mockReturnValue(['g']);
  mocks.snapshot.mockRejectedValue(Error('cold'));
  mocks.legacy.mockResolvedValue(pack(2025));
  expect(await catalogueYears()).toEqual([2025]);
  expect(mocks.legacy).toHaveBeenCalledTimes(1);
  expect(mocks.legacy.mock.calls[0][1].id).toBe(mocks.snapshot.mock.calls[0][1].id);
  mocks.snapshot.mockResolvedValue(pack(2026));
  expect(await catalogueYears()).toEqual([2026]);
  expect(mocks.legacy).toHaveBeenCalledTimes(1);
});

it('only uses the preceding gzip window as a final saved fallback', async () => {
  mocks.checked.mockReturnValue(['h']);
  mocks.snapshot.mockRejectedValue(Error('cold'));
  mocks.legacy.mockRejectedValueOnce(Error('current missing')).mockResolvedValue(pack(2025));
  expect(await catalogueYears()).toEqual([2025]);
  expect(mocks.legacy).toHaveBeenCalledTimes(2);
  expect(mocks.legacy.mock.calls[1][1].id).toBe(mocks.snapshot.mock.calls[0][1].id - 1);
});
