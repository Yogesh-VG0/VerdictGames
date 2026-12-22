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

it('uses full 1,000-row pages and rejects a duplicate across the cursor boundary',async()=>{
  const rows=Array.from({length:1000},(_,i)=>({
    id:String(i+1).padStart(4,'0'),slug:'game-'+i,developer:null,publisher:null,genres:[],platforms:[],
  }));
  const cursors:string[]=[];
  await expect(prepareDiscoverySnapshot([],async after=>{
    cursors.push(after);
    return {data:after ? [rows[999]] : rows,count:after ? null : 1001};
  })).rejects.toThrow('identity drift');
  expect(cursors).toEqual(['','1000']);
  await expect(prepareDiscoverySnapshot([],async()=>({data:rows.slice(0,500),count:1001}))).rejects.toThrow('Partial');
});
