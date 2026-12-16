import {describe,expect,it,vi} from 'vitest';
import type {SupabaseClient} from '@supabase/supabase-js';
import type {Database} from '@/lib/supabase/types';
vi.mock('next/cache',()=>({unstable_cache:(fn:unknown)=>fn}));
import {ownsList,readOwnedList} from './public-list';
const owner='00000000-0000-4000-8000-000000000001';
function client(fail=false,missingTags=false,embed:Record<string,unknown>={}){
  const filters:[string,string,unknown][]=[];
  const db={from:(table:string)=>{
    const conditions=new Map<string,unknown>();const query:Record<string,unknown>={};
    filters.push([table,'read',null]);
    for(const name of ['select','order','limit','gt','in','abortSignal'])query[name]=()=>query;
    query.eq=(key:string,value:unknown)=>{filters.push([table,key,value]);conditions.set(key,value);return query;};
    query.maybeSingle=async()=>({error:fail?new Error('Unavailable'):null,data:conditions.get('owner_id')===owner?{id:'list',slug:'private',title:'Private',description:'',preview_text:'',body_text:'',tags:missingTags?null:[],owner_id:owner,is_public:false,...embed}:null});
    query.then=(resolve:(value:unknown)=>unknown)=>Promise.resolve({data:[],error:null}).then(resolve);
    return query;
  }} as unknown as SupabaseClient<Database>;
  return {db,filters};
}
describe('uncached owner collection reads',()=>{
  it('checks ownership without fetching or serializing any items',async()=>{
    const {db,filters}=client();
    expect(await ownsList(db,'private',owner)).toBe(true);
    expect(await ownsList(db,'private','00000000-0000-4000-8000-000000000002')).toBe(false);
    expect(await ownsList(db,'invalid/path',owner)).toBe(false);
    expect(await ownsList(db,'private','invalid')).toBe(false);
    expect(filters.every(([table])=>table==='lists')).toBe(true);
    await expect(ownsList(client(true).db,'private',owner)).rejects.toThrow('Unavailable');
  });
  it('renders legacy lists without tags',async()=>{
    expect((await readOwnedList(client(false,true).db,'private',owner))?.tags).toEqual([]);
  });
  it('applies the caller owner predicate on every read, without sharing an owner result',async()=>{
    const {db,filters}=client();
    expect(await readOwnedList(db,'private',owner)).toMatchObject({id:'list',ownerId:owner,isPublic:false});
    expect(await readOwnedList(db,'private','00000000-0000-4000-8000-000000000002')).toBeNull();
    expect(filters.filter(([,key])=>key==='owner_id')).toEqual([['lists','owner_id',owner],['lists','owner_id','00000000-0000-4000-8000-000000000002']]);
  });
  it('propagates database failure instead of returning or caching empty success',async()=>{
    await expect(readOwnedList(client(true).db,'private',owner)).rejects.toThrow('Unavailable');
  });
});

it('uses the bounded owner embed only when the response is complete and owned', async()=>{
  vi.stubEnv('VERDICT_PRIVATE_LIST_EMBED','1');
  try {
    const entries=[{id:'1',game_id:'hidden',position:1,game:null}];
    for(const count of [1,2]) {
      const {db,filters}=client(false,false,{entries,membership:[{count}]});
      expect(await readOwnedList(db,'private',owner)).toMatchObject({games:[]});
      expect(filters.some(([table])=>table==='list_items')).toBe(count!==1);
    }
    const other=client(false,false,{owner_id:'other',entries,membership:[{count:1}]});
    expect(await readOwnedList(other.db,'private',owner)).toBeNull();
  } finally {
    vi.unstubAllEnvs();
  }
});
