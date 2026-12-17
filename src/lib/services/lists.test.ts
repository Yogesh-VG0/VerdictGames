import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/lib/supabase/types';
vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn }));
vi.mock('@/lib/utils/curatedLists', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/utils/curatedLists')>(),
  passesCuratedListSelection: () => true,
}));
import { prepareManagedOverview, readListSummaries } from './lists';
function client(errorTable = '', empty = false, managed = true) {
  const calls: string[] = [];
  const rows: Record<string, unknown[]> = {
    lists: [{id:'list',slug:'collection',title:'Collection',is_public:true,is_system_managed:managed,tags:[]}],
    list_items: Array.from({length:empty?0:8},(_,i)=>({list_id:'list',game_id:String(i),position:i})),
    games: Array.from({length:8},(_,i)=>({id:String(i),title:`Game ${i}`,slug:`game-${i}`,cover_image:`poster-${i}.jpg`,description:'A full long description should never travel to an overview.',tags:[],genres:[]})),
  };
  return { calls, db:{ from:(table:string) => {
    calls.push(table);
    const query:Record<string,unknown> = {};
    for(const method of ['select','eq','in','order','range','abortSignal']) query[method]=()=>query;
    query.then=(resolve:(value:unknown)=>unknown)=>Promise.resolve({data:rows[table],error:table===errorTable?new Error('Unavailable'):null}).then(resolve);
    return query;
  } } as unknown as SupabaseClient<Database> };
}
describe('collection summary contracts',()=>{
  afterEach(()=>vi.restoreAllMocks());
  it('keeps a full visible game count while transferring only four thumbnail records',async()=>{
    const {db,calls}=client();const result=await readListSummaries(db,1);
    expect(result.items[0].gameCount).toBe(8);
    expect(result.items[0].games).toHaveLength(4);
    expect(result.items[0].games[0]).toEqual({id:'0',title:'Game 0',slug:'game-0',coverImage:'poster-0.jpg'});
    expect(calls).toEqual(['lists','list_items','games']);
    expect(JSON.stringify(result)).not.toContain('full long description');
  });
  it('removes withdrawn members before counts, managed artwork and thumbnail selection',async()=>{
    const {items}=await readListSummaries(client().db,1,undefined,false,'all',row=>row.id==='4');
    expect(items[0].gameCount).toBe(1);
    expect(items[0].coverImage).toBe('poster-4.jpg');
    expect(items[0].games.map(x=>x.id)).toEqual(['4']);
  });
  it('omits unqualified managed promotion while keeping an empty personal list', async () => {
    expect((await readListSummaries(client('', true).db, 1)).items).toEqual([]);
    expect((await readListSummaries(client('', true, false).db, 1, 'owner', true)).items[0].gameCount).toBe(0);
  });
  it.each(['lists','list_items','games'])('propagates a failed %s read rather than caching an empty success',async table=>{
    await expect(readListSummaries(client(table).db,1)).rejects.toThrow('Unavailable');
  });
});


it('reuses only an unchanged public editorial page from the exact live generation', async () => {
  const generation = 'a'.repeat(64);
  const inventory = new Map([['4','game-4']]);
  const snapshot = await prepareManagedOverview(client().db, generation, inventory, Date.now()+60000);
  expect(snapshot?.result.items[0].gameCount).toBe(1);
  const read = async (changes = {}, mine = false, owner?: string, managed = true) => {
    const current = client('',false,managed);
    await readListSummaries(current.db,1,owner,mine,'all',g=>inventory.get(g.id)===g.slug,
      {generation, snapshot: {...snapshot!,...changes}});
    return current.calls;
  };
  expect(await read()).toEqual(['lists','list_items']);
  for(const drift of [{generation:'b'.repeat(64)},{fingerprint:'changed'},{expires:1}])
    expect(await read(drift)).toContain('games');
  expect(await read({},true)).toContain('games');
  expect(await read({},false,'owner')).toContain('games');
  expect(await read({},false,undefined,false)).toContain('games');
  await expect(readListSummaries(client('list_items').db,1,undefined,false,'all',()=>true,
    {generation,snapshot})).rejects.toThrow('Unavailable');
});
