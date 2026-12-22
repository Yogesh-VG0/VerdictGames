import { expect, it } from 'vitest';
import { checkedExclusions } from './public-verdict-ranks';
import { prepareDiscoverySnapshot } from './public-discovery';

it('refuses a missing, changed or duplicated exclusion set', () => {
  expect(() => checkedExclusions('')).toThrow('visibility');
  expect(() => checkedExclusions('1,2,3,4,5,6,7')).toThrow('visibility');
  expect(() => checkedExclusions('1,2,3,4,5,6,6')).toThrow('visibility');
});

it('fails before caching an incomplete page or a denied identity', async () => {
  const game = { id:'a',slug:'a', developer:null,publisher:null,genres:[],platforms:[] };
  await expect(prepareDiscoverySnapshot([], async()=>({data:[game],count:2}))).rejects.toThrow('Partial');
  await expect(prepareDiscoverySnapshot(['a'],async()=>({data:[game],count:1}))).rejects.toThrow('identity drift');
  await expect(prepareDiscoverySnapshot([],async()=>({data:[game,game],count:2}))).rejects.toThrow('identity drift');
  await expect(prepareDiscoverySnapshot([],async()=>({data:[],count:null}))).rejects.toThrow('coverage');
});
