import { expect, it, vi } from 'vitest';
import { decodePublic, encodePublic, compactPublicCache } from './compact-public-cache';

it('preserves ordinary JSON values, including empty and null results',()=>{
  for (const value of [null,false,[],0,'', {gzip:'not an envelope'}]) {
    expect(decodePublic(encodePublic(value))).toEqual(value);
  }
});

it('bounds expansion, rejects damaged data and round-trips Unicode',()=>{
  const value=Array.from({length:400},(_,i)=>({id:i,title:'Café — 旅',genres:['Action','RPG']}));
  const stored=encodePublic(value);
  expect(stored).toHaveProperty('gzip');
  expect(decodePublic(stored)).toEqual(value);
  expect(JSON.stringify(stored).length).toBeLessThan(8192);
  expect(()=>decodePublic({gzip:'not-valid'})).toThrow();
  expect(()=>encodePublic('a'.repeat(2*1024*1024))).toThrow();
});

vi.mock('next/cache', () => ({ unstable_cache: (read: unknown) => read }));

it('delivers oversized public reads once without caching and propagates source failures',async()=>{
  const value = 'x'.repeat(2*1024*1024);
  const read = vi.fn().mockResolvedValueOnce(value).mockRejectedValueOnce(new Error('source'));
  const cached = compactPublicCache(read,['oversize-test'],{revalidate:300});
  expect(await cached()).toBe(value);
  await expect(cached()).rejects.toThrow('source');
  expect(read).toHaveBeenCalledTimes(2);
});
