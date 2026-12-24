import { expect, it } from 'vitest';
import { checkedExclusions } from './public-verdict-ranks';
import { browseFacets, prepareDiscoverySnapshot } from './public-discovery';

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

it('keeps all eligible pages and derives years from release evidence, including sparse decades',()=>{
  const games = Array.from({length:8101},(_,i)=>({
    id:String(i),slug:'game-'+i,developer:null,publisher:null,genres:[],platforms:['PC'],review_count:i,
    release_date:['1999-02-28','2026-12-26','2028-01-05','2025-02-29',null][i%5],
    release_status:i%5===0 ? 'released' : 'upcoming',
  }));
  const {browse,years}=browseFacets(games,games.map(({id})=>({id,postings:[]})),'2026-12-25');
  expect(browse.slice(324*25)).toEqual([0]);
  expect(new Set(browse).size).toBe(8101);
  expect(years['annual:PC']).toEqual([1999]);
  expect(years['upcoming:All']).toEqual([2028,2026]);
  expect(years['all:All']).toEqual([2028,2026,1999]);
});
