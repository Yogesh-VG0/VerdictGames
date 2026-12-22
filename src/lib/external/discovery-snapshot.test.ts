import {beforeEach,describe,expect,it,vi} from 'vitest';
const state=vi.hoisted(()=>({read:vi.fn(),capacity:vi.fn()}));
vi.mock('../../../scripts/lib/rawg-client.mjs',()=>({rawgFetchJson:state.read}));
vi.mock('../../../scripts/lib/maintenance-provider-budget.mjs',()=>({hasOptionalMaintenanceFetchCapacity:state.capacity}));
import {refreshDiscoverySnapshot,refreshCommunitySnapshots,prepareCatalogueDiscovery} from '../../../scripts/lib/discovery-snapshot.mjs';
const game=(id:number)=>({id,name:`Game ${id}`,slug:`game-${id}`,released:'2027-01-01',tba:false,rating:0,ratings_count:0,added:10,tags:[],genres:[],platforms:[],description:'discard me'});
function database() {
 const write=vi.fn().mockResolvedValue([]);
 return Object.assign(write,{json:(value:unknown)=>value});
}
describe('existing discovery worker public snapshot maintenance',()=>{
 beforeEach(()=>{state.read.mockReset();state.capacity.mockReset().mockReturnValue(true);});
 it('writes one complete compact upcoming snapshot after reading the final provider page',async()=>{
  const sql=database();state.read.mockResolvedValueOnce({count:46,results:Array.from({length:40},(_,i)=>game(i+1))})
    .mockResolvedValueOnce({count:46,results:Array.from({length:6},(_,i)=>game(i+41))});
  const observed='1797756879865',receipt=vi.fn();
  sql.mockResolvedValueOnce([{observed}]).mockResolvedValueOnce([{observed,rows:46,digest:'b'.repeat(64)}]);
  expect(await refreshDiscoverySnapshot(sql,undefined,receipt)).toBe(46);
  expect(sql).toHaveBeenCalledTimes(2);
  expect(sql.mock.calls[0][0].join(' ')).toMatch(/INSERT INTO public.gx_cache/);
  expect(sql.mock.calls[1][0].join(' ')).toMatch(/SELECT .*floor/);
  expect(sql.mock.calls[1][1]).toEqual(sql.mock.calls[0][1]);
  expect(receipt).toHaveBeenCalledWith(expect.objectContaining({rows:46,payloadSha256:'b'.repeat(64)}));
  expect(state.read).toHaveBeenCalledWith('/games',expect.objectContaining({params:expect.objectContaining({page:2,page_size:40})}));
  const payload=sql.mock.calls[0][1];expect(payload.complete).toBe(true);expect(payload.results).toHaveLength(46);expect(JSON.stringify(payload)).not.toContain('discard me');
 });
 it('does not overwrite a successful durable value with a failed later page',async()=>{
  const sql=database();state.read.mockResolvedValueOnce({count:46,results:Array.from({length:40},(_,i)=>game(i+1))}).mockRejectedValueOnce(new Error('provider unavailable'));
  await expect(refreshDiscoverySnapshot(sql)).rejects.toThrow();expect(sql).not.toHaveBeenCalled();
 });
 it('prepares only unmatched, non-colliding provider identities in a read-only source transaction',async()=>{
  const games=[game(1),game(2),game(3),{...game(4),name:'Explicit Adults Only Game'}];
  const snapshot={results:games,count:games.length,complete:true};
  const tx=Object.assign(vi.fn(async (parts:TemplateStringsArray,...values:unknown[])=>{
    const query=parts.join(' ');
    if(query.includes('SELECT DISTINCT rawg_id'))return [{rawg_id:1}];
    if(query.includes('SELECT slug'))return [{slug:'game-2'}];
    expect(query).not.toMatch(/INSERT|UPDATE|DELETE/i);
    if(query.includes('SELECT fetched_at')){
      expect(query).toContain('discovery:rawg:upcoming:v1');
      expect(values[0]).toEqual(snapshot);
      return [{source_fetched_at:'2026-12-03T14:53:00Z'}];
    }
    return [];
  }),{json:(value:unknown)=>value});
  const sql={begin:async (options:string,run:(connection:typeof tx)=>Promise<unknown>)=>{
   expect(options).toBe('read only');return run(tx);
  }};
  expect(await prepareCatalogueDiscovery(sql,snapshot,[],{slot:'2026-12-03T14:53:00Z'})).toMatchObject({provider:'rawg', state:'awaiting-identity-review',
   sourceFetchedAt:'2026-12-03T14:53:00Z',candidates:[{providerId:3,slug:'game-3'}]});
  await expect(prepareCatalogueDiscovery(sql,{...snapshot,complete:false})).rejects.toThrow('complete source snapshot');
 });
 const receipt={observed:'1797756879865',digest:'b'.repeat(64)};
 const allTime=(page:number)=>({count:250,results:Array.from({length:page===7?10:40},(_,i)=>game(i+1+40*(page-1)))});
 function rankingDb(saved:unknown[]=[]) {
  return Object.assign(vi.fn((query:unknown,...args:unknown[])=>{
   if(!Array.isArray(query)||!('raw' in query))return query;
   if(String(query[0]).includes('SELECT feed_key'))return Promise.resolve(saved);
   const payload=args[1] as {count:number};
   return Promise.resolve([{...receipt,rows:payload.count}]);
  }),{json:(value:unknown)=>value});
 }
 it('verifies committed All-Time and three release years without storing provider URLs in receipts',async()=>{
  const sql=rankingDb();
  state.read.mockImplementation((path,options)=>path.endsWith('/popular')?allTime(options.params.page):{count:1,results:[game(1)]});
  const result=await refreshCommunitySnapshots(sql);
  expect(result.map(r=>'rows' in r ? r.rows : null)).toEqual([250,1,1,1]);
  expect(result.every(r=>r.ok && 'payloadSha256' in r && r.payloadSha256===receipt.digest)).toBe(true);
  const year=new Date().getUTCFullYear();
  expect(sql.mock.calls.map(call=>call[1])).toEqual([
   'discovery:rawg:all-time:0:v1',...Array.from({length:3},(_,index)=>`discovery:rawg:popular-in-year:${year-index}:v1`)].flatMap(key=>[key,key]));
 });
 it('rejects short all-time snapshots and a missing post-commit readback',async()=>{
  const sql=database();
  state.read.mockResolvedValue({count:1,results:[game(1)]});
  sql.mockResolvedValueOnce([receipt]).mockResolvedValueOnce([]);
  await expect(refreshCommunitySnapshots(sql)).rejects.toThrow('readback failed');
  expect(sql.mock.calls[0][1]).toContain('popular-in-year');
 });
 it('preserves old ranking snapshots during a provider outage and propagates database errors',async()=>{
  const sql=database();state.read.mockRejectedValue(new Error('offline'));
  expect((await refreshCommunitySnapshots(sql)).every(row=>!row.ok)).toBe(true);expect(sql).not.toHaveBeenCalled();
  state.read.mockResolvedValue({count:1,results:[game(1)]});sql.mockRejectedValue({code:'42501'});
  await expect(refreshCommunitySnapshots(sql)).rejects.toMatchObject({code:'42501'});
 });
 it('retains a fresh ranking, spends at most seven remaining calls and reports deferred keys',async()=>{
  const year=new Date().getUTCFullYear();
  const sql=rankingDb([{feed_key:`discovery:rawg:popular-in-year:${year}:v1`,fetched_at:new Date()}]);
  state.capacity.mockImplementation((_,calls)=>state.read.mock.calls.length+calls<=7);
  state.read.mockImplementation((_,options)=>allTime(options.params.page));
  const ranked=await refreshCommunitySnapshots(sql,true);
  expect(ranked).toMatchObject([{type:'all-time',year:0,rows:250,ok:true},
   {year:year-1,reason:'provider-budget',ok:false},{year:year-2,reason:'provider-budget',ok:false}]);
  expect(state.read).toHaveBeenCalledTimes(7);
  expect(state.read.mock.calls.every(([,options])=>options.attempts===1)).toBe(true);
 });
});
