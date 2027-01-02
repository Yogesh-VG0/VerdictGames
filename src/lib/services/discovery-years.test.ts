import { createHash } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { packSnapshot, unpackSnapshot } from './discovery-codec';
import { catalogueYearOptions, upcomingCandidateIds, savedBrowseIndex } from './public-discovery';

const mocks = vi.hoisted(() => ({
  cache: new Map<string,unknown>(), snapshot: vi.fn(), checked: vi.fn(), reads: vi.fn(),
}));
vi.mock('./discovery-codec', { spy:true });
vi.mock('./public-verdict-ranks', () => ({ checkedExclusions: mocks.checked, rankColumns: 'id,slug,title' }));
vi.mock('next/cache', () => ({ unstable_cache: (read:()=>Promise<unknown>, keys:string[]) => {
  if (keys[0] === 'discovery-public-v14') return mocks.snapshot;
  if (keys[0] === 'discovery-public-v11') return async () => { throw Error('No legacy'); };
  return async () => {
    const key = JSON.stringify(keys);
    mocks.reads(key);
    if (!mocks.cache.has(key)) mocks.cache.set(key, await read());
    return mocks.cache.get(key);
  };
} }));
const directory = (year:number) => ({all:[year+1,year], released:[year], upcoming:[year+1]});
const pack = (year:number) => packSnapshot({
  revision: 'a'.repeat(64), witnesses: ['highest-rated-v2'],
  rows: [{ id: String(year), slug:'game', publisher:'', year:String(year), score:1, postings:[] }],
  upcoming: [0], browse: [0],
  years: { 'all:All':[year+1,year], 'released:All':[year], 'upcoming:All':[year+1] },
})!;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(Date.parse('2026-12-28T05:30Z'));
  vi.clearAllMocks();
  mocks.cache.clear();
  mocks.checked.mockReturnValue([]);
});
afterEach(() => vi.useRealTimers());

it('avoids a repeated full decode for identical bytes and rechecks every different snapshot', async () => {
  const a = pack(2021), b = pack(2022);
  mocks.snapshot.mockResolvedValueOnce(a).mockResolvedValueOnce(b).mockResolvedValue(a);
  for (const year of [2021,2022,2021]) {
    expect(await catalogueYearOptions()).toEqual(directory(year));
    expect(await catalogueYearOptions()).toEqual(directory(year));
    vi.setSystemTime(Date.now()+300000);
  }
  expect(mocks.snapshot).toHaveBeenCalledTimes(3);
  expect(mocks.checked).toHaveBeenCalledTimes(6);
  expect(unpackSnapshot).toHaveBeenCalledTimes(2);
  expect(await upcomingCandidateIds()).toEqual(['2021']);
  expect(unpackSnapshot).toHaveBeenCalledTimes(3);
});

it('does not decode twice for simultaneous years and full requests, or reuse across exclusions or windows', async () => {
  mocks.snapshot.mockResolvedValue(pack(2023));
  vi.setSystemTime(Date.parse('2026-12-28T05:59:59Z'));
  expect(await Promise.all([catalogueYearOptions(), upcomingCandidateIds()])).toEqual([directory(2023), ['2023']]);
  expect(unpackSnapshot).toHaveBeenCalledTimes(1);
  expect(mocks.reads).not.toHaveBeenCalled();
  expect(mocks.snapshot).toHaveBeenCalledTimes(1);
  mocks.checked.mockReturnValue(['changed']);
  await catalogueYearOptions();
  vi.setSystemTime(Date.now()+1000);
  await catalogueYearOptions();
  expect(mocks.snapshot).toHaveBeenCalledTimes(3);
  mocks.checked.mockImplementationOnce(()=>{throw Error('binding');});
  await expect(catalogueYearOptions()).rejects.toThrow('binding');
});

it('never stores fallback years and keeps saved-only reads independent of the directory', async () => {
  mocks.snapshot.mockRejectedValueOnce(Error('cold')).mockResolvedValueOnce(pack(2024)).mockResolvedValue(pack(2025));
  expect(await catalogueYearOptions()).toEqual(directory(2024));
  expect(mocks.cache.size).toBe(0);
  expect(await catalogueYearOptions()).toEqual(directory(2025));
  mocks.snapshot.mockResolvedValue(pack(2026));
  expect((await savedBrowseIndex()).years['released:All']).toEqual([2026]);
  expect(mocks.snapshot).toHaveBeenCalledTimes(4);
});

it('rejects truncated bytes even with a new digest, without poisoning the next verified read', async () => {
  const packed=pack(2027);
  const truncated=Buffer.from(packed.slice(68),'base64').subarray(0,-2);
  const digest=createHash('sha256').update(truncated).digest('hex');
  mocks.snapshot.mockResolvedValueOnce(packed).mockResolvedValueOnce(packed.slice(0,-8))
    .mockResolvedValueOnce('b1.'+digest+'.'+truncated.toString('base64')).mockResolvedValue(pack(2028));
  expect(await catalogueYearOptions()).toEqual(directory(2027));
  vi.setSystemTime(Date.now()+300000);
  await expect(catalogueYearOptions()).rejects.toThrow();
  await expect(catalogueYearOptions()).rejects.toThrow();
  expect(await catalogueYearOptions()).toEqual(directory(2028));
});

it('uses the verified source during directory outages and rejects mixed or malformed years', async () => {
  mocks.snapshot.mockResolvedValueOnce(pack(2015)).mockResolvedValueOnce(pack(2016)).mockResolvedValue(pack(2015));
  expect(await catalogueYearOptions()).toEqual(directory(2015));
  const key = mocks.reads.mock.calls[0][0];
  vi.setSystemTime(Date.now()+300000);
  mocks.reads.mockImplementationOnce(() => {throw Error('cache unavailable');});
  expect(await catalogueYearOptions()).toEqual(directory(2016));
  vi.setSystemTime(Date.now()+300000);
  mocks.cache.set(key,{hash:JSON.parse(key)[1],options:{...directory(2015),all:['bad']}});
  expect(await catalogueYearOptions()).toEqual(directory(2015));
  expect(unpackSnapshot).toHaveBeenCalledTimes(3);
});

it('rejects incomplete or malformed year data on the first and subsequent calls', async () => {
  for (const data of [{revision:'bad'}, {revision:'c'.repeat(64), years:{'all:All':[2026,2027]}}]) {
    mocks.snapshot.mockResolvedValue(packSnapshot({
      rows:[{id:'x',slug:'x',publisher:'',year:'',score:0,postings:[]}],
      witnesses:[],browse:[],upcoming:[], ...data,
    }));
    await expect(catalogueYearOptions()).rejects.toThrow('year directory');
    await expect(catalogueYearOptions()).rejects.toThrow('year directory');
  }
  expect(mocks.cache.size).toBe(0);
  mocks.snapshot.mockResolvedValue(pack(2030));
  expect(await catalogueYearOptions()).toEqual(directory(2030));
});
