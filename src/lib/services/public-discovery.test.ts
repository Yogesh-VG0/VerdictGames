import { expect, it, vi } from 'vitest';
import { checkedExclusions } from './public-verdict-ranks';
import { browseFacets, prepareDiscoverySnapshot, completeDiscoverySources, readCurrentOrSaved } from './public-discovery';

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


const sample = (n:number)=>({
  id:String(n).padStart(4,'0'),slug:'game-'+n,developer:null,publisher:null,
  genres:[],platforms:[],title:'Game '+n,
});

it('recovers the first timeout at the same key and never retries the smaller page',async()=>{
  const calls:[string,number][]=[];
  const timeout={code:'57014',message:'canceling statement due to statement timeout'};
  await expect(prepareDiscoverySnapshot([],async (after,signal,size)=>{
    calls.push([after,size]);
    if (!after && size===1000 || after) throw timeout;
    return {data:Array.from({length:500},(_,i)=>sample(i+1)),count:501};
  })).rejects.toBe(timeout);
  expect(calls).toEqual([['',1000],['',500],['0500',500]]);
  calls.length=0;
  await expect(prepareDiscoverySnapshot([],async (after,signal,size)=>{
    calls.push([after,size]);
    if (!after) return {data:Array.from({length:1000},(_,i)=>sample(i+1)),count:1001};
    throw timeout;
  })).rejects.toBe(timeout);
  expect(calls).toEqual([['',1000],['1000',1000],['1000',500]]);
});

it('preserves true classifier rows and reads all other identities in bounded serial batches',async()=>{
  const rows=Array.from({length:256},(_,i)=>({...sample(i),
    explore_primary_safe:i<3 ? true : i%2 ? false : null,
  }));
  const batches:number[]=[];
  let active=false;
  const full=await completeDiscoverySources(rows,new AbortController().signal,async ids=>{
    expect(active).toBe(false);
    active=true;
    batches.push(ids.length);
    await Promise.resolve();
    active=false;
    return ids.map(id=>({...rows[Number(id)],description:id==='0004'?'adult only':null}));
  });
  expect(batches).toEqual([128,125]);
  expect(full.map(r=>r.id)).toEqual(rows.map(r=>r.id));
  expect(full[0]).toBe(rows[0]);
  expect(full[4].description).toBe('adult only');
});

it('fails closed on incomplete, substituted or unverified supplemental rows',async()=>{
  const signal=new AbortController().signal;
  const complete=(rows:ReturnType<typeof sample>[])=>completeDiscoverySources([sample(1)],signal,async()=>rows);
  await expect(complete([])).rejects.toThrow('Incomplete');
  await expect(complete([sample(1)])).rejects.toThrow('Invalid');
  const drift=[{...sample(2),description:'Other game'}];
  await expect(complete(drift)).rejects.toThrow('Invalid');
});

it('uses the saved snapshot only while today is pending or failed, and still finishes today',async()=>{
  const later=<T>(value:T,ms:number)=>new Promise<T>(resolve=>setTimeout(resolve,ms,value));
  const saved=vi.fn(async()=>'yesterday');
  const keep=vi.fn<(work:Promise<unknown>)=>void>();
  expect(await readCurrentOrSaved(Promise.resolve('today'),saved,keep,20)).toBe('today');
  expect(saved).not.toHaveBeenCalled();
  const slow=later('today',60);
  expect(await readCurrentOrSaved(slow,saved,keep,5)).toBe('yesterday');
  expect(keep).toHaveBeenCalledTimes(1);
  expect(await keep.mock.calls[0][0]).toBe('today');
  expect(await readCurrentOrSaved(Promise.reject(new Error('57014')),saved,keep,20)).toBe('yesterday');
  // Without a saved snapshot the build's own result, or its error, decides.
  const missing=async()=>{throw new Error('No saved discovery snapshot');};
  expect(await readCurrentOrSaved(later('today',20),missing,keep,5)).toBe('today');
  await expect(readCurrentOrSaved(Promise.reject(new Error('57014')),missing,keep,5)).rejects.toThrow('57014');
  expect(keep).toHaveBeenCalledTimes(2);
});
