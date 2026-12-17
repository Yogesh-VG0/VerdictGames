import { describe, expect, it } from 'vitest';
import { listFilters } from '@/lib/api/list-filters';
import { publicLists } from '../../../ops/catalogue/edge/public-lists.mjs';

const base='https://www.verdict.games/api/lists';
const generation='a'.repeat(64);
const manifest={generation,runtime:['/catalogue-runtime/test.js'],listInventory:[['visible','first']]};
function fixture(fault=''){
  const calls:string[]=[];
  const signed={async fetch(request:Request){
    if(request.method!=='HEAD'){
      calls.push('app');
      return Response.json({success:true,data:[]});
    }
    expect(request.headers.has('cookie')).toBe(false);
    expect(request.headers.has('authorization')).toBe(false);
    calls.push('probe');
    if(fault==='outage')throw new Error();
    return new Response(null,{headers:{'x-verdict-generation':fault==='revoked'&&calls.length>1?'b'.repeat(64):generation}});
  }};
  const read=async(page:number,owner:string|undefined,kind:string,visible:(g:{id:string;slug:string})=>boolean)=>{
    calls.push([page,owner,kind].join('/'));
    if(fault==='database')throw new Error();
    const items=[{id:'visible',slug:'first'},{id:'withdrawn',slug:'first'},{id:'visible',slug:'changed'}].filter(visible);
    return {page,items,hasNext:true};
  };
  const handle=publicLists(manifest,signed,listFilters,read);
  return {calls,get:(query:string)=>handle(new Request(base+query,{headers:{cookie:'private',authorization:'Bearer test'}}),{})};
}
describe('public collection edge delivery',()=>{
  it('keeps the public page contract and brackets every read with live visibility',async()=>{
    const {calls,get}=fixture();
    const owner='a'.repeat(36);
    const res=await get('?view=summary&kind=community&page=2&owner='+owner);
    expect(await res.json()).toEqual({success:true,data:{page:2,hasNext:true,items:[{id:'visible',slug:'first'}]}});
    expect(res.headers.get('cache-control')).toContain('no-store');
    expect((await (await get('?kind=community')).json()).data).toEqual([{id:'visible',slug:'first'}]);
    expect(calls).toEqual(['probe','2/'+owner+'/community','probe','probe','1//community','probe']);
  });
  it('preserves the authenticated application path for private collections',async()=>{
    const {get,calls}=fixture();await get('?scope=mine');
    expect(calls).toEqual(['app']);
  });
  it.each(['revoked','outage','database'])('fails closed on %s',async fault=>{
    const res=await fixture(fault).get('?kind=community');
    expect(res.status).toBe(503);
    expect(res.headers.get('cache-control')).toContain('no-store');
    expect(await res.text()).not.toContain('first');
  });
  it.each(['?page=0','?kind=bad','?owner=bad'])('rejects %s before reading membership',async query=>{
    const {get,calls}=fixture();
    expect((await get(query)).status).toBe(400);
    expect(calls).toEqual(['probe']);
  });
});
