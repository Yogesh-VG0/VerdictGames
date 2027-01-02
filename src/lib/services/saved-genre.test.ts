import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { gzipSync } from 'node:zlib';
import { loadExplore } from './explore';
import { verifyHead, savedActionProof, hydrateActionRanking, savedGenrePage } from './saved-genre';

const mock = vi.hoisted(() => ({
  current:vi.fn(), rpc: vi.fn(), cache: vi.fn(), from: vi.fn(), fetch: vi.fn(), checked: vi.fn(),
}));
vi.mock('./explore-query', () => ({ readCataloguePage: mock.rpc }));
vi.mock('./public-verdict-ranks', () => ({ checkedExclusions: mock.checked, rankColumns: 'id,slug,title' }));
vi.mock('next/cache', () => ({
  unstable_cache: (read: (...args: unknown[]) => unknown, keys: string[]) =>
    (...args: unknown[]) => keys.includes('discovery-public-v14') && mock.current() ? Promise.resolve(mock.current()) : keys.includes('discovery-public-v11')
      ? Promise.resolve(mock.cache() ?? read(...args)) : read(...args),
}));
vi.mock('../supabase/public', () => ({ getPublicSupabase: () => ({ from: mock.from }) }));

const games = Array.from({ length: 45 }, (_, i) => ({
  id: String(i), slug: 'game-' + i, title: 'Game ' + i, release_date: '2023-01-01',
  genres: ['Action','Shooter'], platforms: ['PC'], tags: [], description: 'A game', is_adult: false,
  explore_primary_safe: true, review_count: 100 - i, score: 80, release_status: 'released',
}));
const pack = (rows = games) => gzipSync(JSON.stringify({
  rows: rows.map(g => ({ id: g.id, slug: g.slug,
    postings: [['genre',g.genres[0].toLowerCase()],['genre','shooter'],['platform',g.platforms[0].toLowerCase()]] })),
  browse: rows.map((_,i) => i),
})).toString('base64');

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('VERDICT_VERIFIED_HOME','1');
  vi.stubEnv('VERCEL_ENV','production');
  vi.stubEnv('VERDICT_SUPABASE_DISCOVERY','1');
  mock.checked.mockReturnValue([]);
  mock.rpc.mockRejectedValue({ code: '57014' });
  mock.cache.mockReturnValue(pack());
  mock.from.mockImplementation(() => {
    const q = { select: vi.fn().mockReturnThis(), in: mock.fetch, limit: vi.fn().mockReturnThis(),
      abortSignal: async () => ({ data: games.filter(g => mock.fetch.mock.lastCall?.[1].includes(g.id)).reverse(), error: null }) };
    mock.fetch.mockReturnValue(q);
    return q;
  });
});
afterEach(() => vi.unstubAllEnvs());

it.each([24])('uses one exact page of %i from saved Browse after a default genre timeout', async size => {
  const result = await loadExplore('genre',2,size,2025,'shooter','default','PC');
  expect(result).toMatchObject({ degraded:true, page:2, pageSize:size, count:45, hasNext:2*size < 45 });
  expect(result.notice).toContain('Browse order');
  expect(result.items.map(g => g.slug)).toEqual(games.slice(size,2*size).map(g => g.slug));
  expect(mock.rpc).toHaveBeenCalledTimes(1);
  expect(mock.from).toHaveBeenCalledTimes(1);
  expect(mock.fetch).toHaveBeenCalledWith('id',games.slice(size,2*size).map(g => g.id));
});

it('never starts a full build or a database read when neither window is saved', async () => {
  mock.cache.mockReturnValue(undefined);
  await expect(savedGenrePage('Action','',1,24)).rejects.toThrow('No saved snapshot');
  expect(mock.cache).toHaveBeenCalledTimes(2);
  expect(mock.from).not.toHaveBeenCalled();
});

it('requires exact platform and genre and refuses a changed identity', async () => {
  expect(await savedGenrePage('Action','PlayStation 5',1,24)).toBeNull();
  expect(await savedGenrePage('Adventure','',1,24)).toBeNull();
  expect(mock.from).not.toHaveBeenCalled();
  mock.cache.mockReturnValue(pack([{ ...games[0], slug:'stale' }]));
  expect(await savedGenrePage('Action','',1,24)).toBeNull();
});

it('refuses missing visibility evidence and does not degrade unrelated failures', async () => {
  mock.checked.mockImplementation(() => { throw Error('visibility'); });
  await expect(savedGenrePage('Action','',1,24)).rejects.toThrow('visibility');
  await expect(loadExplore('genre',1,24,2025,'action','rating')).rejects.toMatchObject({ code:'57014' });
  mock.rpc.mockRejectedValue({ code:'42501' });
  await expect(loadExplore('genre',1,24,2025,'action')).rejects.toMatchObject({ code:'42501' });
  expect(mock.cache).not.toHaveBeenCalled();
  expect(mock.from).not.toHaveBeenCalled();
});


it('keeps Browse tag semantics, exact filters and the prior saved window on a cold current miss', async () => {
  mock.cache.mockReturnValueOnce(undefined).mockReturnValue(pack([games[0]]));
  const provide = (fields: Record<string,unknown>) => mock.from.mockReturnValueOnce({
    select: vi.fn().mockReturnThis(), in: vi.fn().mockReturnThis(), limit: vi.fn().mockReturnThis(),
    abortSignal: async () => ({ data: [{ ...games[0], ...fields }], error: null }),
  });
  provide({ genres: ['Adventure'], tags: ['Shooter'] });
  const page = await loadExplore('genre',1,24,2025,'shooter','default','PC');
  expect(page.notice).toContain('genre and tag matches');
  expect(page.items.map(item => item.slug)).toEqual(['game-0']);
  expect(mock.cache).toHaveBeenCalledTimes(2);
  for (const change of [
    { genres: ['Other'] }, { platforms: ['Android'] }, { is_adult: true },
    { release_status: 'cancelled' }, { explore_primary_safe: false },
  ]) {
    provide(change);
    expect(await savedGenrePage('Shooter','PC',1,24)).toBeNull();
  }
});

it('refuses an incomplete or failed RLS read and never retries it', async () => {
  for (const reply of [{data: games.slice(1,24),error:null}, {data:null,error:{code:'57014'}}]) {
    mock.from.mockReturnValueOnce({
      select: vi.fn().mockReturnThis(), in: vi.fn().mockReturnThis(), limit: vi.fn().mockReturnThis(),
      abortSignal: async () => reply,
    });
    await expect(loadExplore('genre',1,24,2025,'shooter')).rejects.toMatchObject({ code:'57014' });
  }
  expect(mock.from).toHaveBeenCalledTimes(2);
});

it('hydrates an exact current Action ranking in order and refuses incomplete or changed evidence',async()=>{
  const day=new Date().toISOString().slice(0,10);
  const rows=games.map(({id,slug})=>({id,slug,postings:[]}));
  const top=games.map((g,offset)=>({offset,reviews:g.review_count}));
  const publish=(ranked=top,observed=day)=>mock.current.mockReturnValue(gzipSync(JSON.stringify({
    rows,genreRanks:{day:observed,total:rows.length,top:ranked}
  })).toString('base64'));
  const read=async()=>{
    const proof=await savedActionProof(day,1);
    return proof && hydrateActionRanking(day,proof,AbortSignal.timeout(1500));
  };
  publish();
  const result=await read();
  expect(result?.rows.map(g=>g.slug)).toEqual(games.slice(0,24).map(g=>g.slug));
  expect(mock.fetch.mock.calls[0][1]).toHaveLength(24);
  publish(top,'2000-01-01');
  expect(await read()).toBeNull();
  publish(top.slice(1));
  expect(await read()).toBeNull();
  publish([top[0],...top.slice(0,-1)]);
  expect(await read()).toBeNull();
  expect(mock.from).toHaveBeenCalledTimes(1);
  publish(top.map(x=>({...x,reviews:0})));
  expect(await read()).toBeNull();
  publish();
  for(const change of [{genres:['RPG'],tags:['Action']},{release_status:'cancelled'},{is_adult:true},{slug:'renamed'}]){
    mock.from.mockReturnValueOnce({
      select:vi.fn().mockReturnThis(),in:vi.fn().mockReturnThis(),limit:vi.fn().mockReturnThis(),
      abortSignal:async()=>({data:[{...games[0],...change},...games.slice(1,24)],error:null}),
    });
    expect(await read()).toBeNull();
  }
});

it('continues the same order after the first three pages and handles the short final page', async()=>{
  const day=new Date().toISOString().slice(0,10);
  const rows=Array.from({length:77},(_,i)=>({...games[0],slug:'test-'+i,id:String(i),review_count:99-i}));
  const top=rows.map(({review_count},offset)=>({offset,reviews:review_count}));
  mock.current.mockReturnValue(gzipSync(JSON.stringify({
    rows,genreRanks:{day,top,total:rows.length},
  })).toString('base64'));
  const tail=await savedActionProof(day,4);
  expect(tail?.selected.map(r=>r.id)).toEqual(['72','73','74','75','76']);
  mock.from.mockReturnValueOnce({
    select:vi.fn().mockReturnThis(),in:vi.fn().mockReturnThis(),limit:vi.fn().mockReturnThis(),
    abortSignal:async()=>({data:rows.slice(72).reverse(),error:null}),
  });
  const result=await hydrateActionRanking(day,tail!,AbortSignal.timeout(1600));
  expect(result?.count).toBe(77);
  expect(result?.rows.map(r=>r.id)).toEqual(['72','73','74','75','76']);
  const empty=await savedActionProof(day,5);
  expect(await hydrateActionRanking(day,empty!,AbortSignal.timeout(1600))).toMatchObject({count:77,rows:[]});
  expect(mock.from).toHaveBeenCalledTimes(1);
});

it('never substitutes Browse relevance for Action rankings on timeout',async()=>{
  for(const platform of ['', 'PC']){
    await expect(loadExplore('genre',4,24,2025,'action','default',platform)).rejects.toMatchObject({code:'57014'});
  }
  expect(mock.from).not.toHaveBeenCalled();
});

it('serves fresh public Action cards without a second read, checks visibility and expires them',async()=>{
  const day=new Date().toISOString().slice(0,10);
  const top=games.map(({review_count},offset)=>({offset,reviews:review_count}));
  const publish=(age:number, first=games[0])=>mock.current.mockReturnValue(gzipSync(JSON.stringify({
    rows:games,genreRanks:{day,top,total:games.length},
    actionCards:{startedAt:Date.now()-age,cards:[first,...games.slice(1)].reverse()}
  })).toString('base64'));
  const read=async()=>{
    const proof=await savedActionProof(day,1);
    return proof && hydrateActionRanking(day,proof,AbortSignal.timeout(1600));
  };
  publish(10);
  expect((await read())?.rows.map(row=>row.id)).toEqual(games.slice(0,24).map(row=>row.id));
  for(const patch of [{is_adult:true},{slug:'wrong'},{explore_primary_safe:false},{review_count:0}]){
    publish(10,{...games[0],...patch});
    expect(await read()).toBeNull();
  }
  expect(mock.from).not.toHaveBeenCalled();
  publish(1800001);
  expect((await read())?.rows.length).toBe(24);
  expect(mock.from).toHaveBeenCalledTimes(1);
});

it('renews the complete head together after review updates, including the page-four boundary', async()=>{
  const day=new Date().toISOString().slice(0,10);
  const rows=Array.from({length:110},(_,i)=>({...games[0],steam_app_id:null,id:String(i),slug:'slug-'+i,review_count:200-i}));
  const top=rows.map((row,offset)=>({offset,reviews:row.review_count}));
  mock.current.mockReturnValue(gzipSync(JSON.stringify({
    rows,revision:'c'.repeat(64),genreRanks:{day,total:rows.length,top},
    actionCards:{startedAt:Date.now()-1800001,cards:rows.slice(0,96)}
  })).toString('base64'));
  rows[24].review_count=500;
  const fetchCounts=vi.fn().mockResolvedValue({data:rows.slice(0,97).reverse(),error:null});
  mock.from.mockImplementation(()=>({
    select:vi.fn().mockReturnThis(),in:vi.fn().mockReturnThis(),limit:vi.fn().mockReturnThis(),abortSignal:fetchCounts
  }));
  const ids:string[]=[];
  for(let page=1;page<=5;page++){
    const proof=await savedActionProof(day,page);
    expect(proof?.total).toBe(110);
    ids.push(...proof!.selected.map(g=>g.id));
  }
  expect(ids).toEqual(['24',...rows.filter(r=>r.id!=='24').map(r=>r.id)]);
  expect(fetchCounts).toHaveBeenCalledTimes(4); // test adapter bypasses the shared cache
  const proof=await savedActionProof(day,1);
  mock.from.mockReturnValueOnce({
    select:vi.fn().mockReturnThis(),in:vi.fn().mockReturnThis(),limit:vi.fn().mockReturnThis(),
    abortSignal:async()=>({data:proof!.selected.map(({id})=>rows[Number(id)]),error:null})
  });
  expect((await hydrateActionRanking(day,proof!,AbortSignal.timeout(1000)))?.rows[0].review_count).toBe(500);
});

it('rejects missing, changed and duplicate identities and movement across the verified head',()=>{
  const rows=Array.from({length:97},(_,i)=>({...games[0],steam_app_id:null,id:String(i),slug:'slug-'+i,review_count:200-i}));
  const expected=rows.map(g=>({id:g.id,slug:g.slug,reviews:g.review_count}));
  expect(verifyHead(expected,rows.slice().reverse())).toEqual(expected);
  expect(()=>verifyHead(expected,rows.slice(1))).toThrow();
  for (const change of [{slug:'replaced'}, {id:'0',slug:'slug-0'}, {review_count:900}, {review_count:-1}]){
    expect(()=>verifyHead(expected,[...rows.slice(0,96),{...rows[96],...change}])).toThrow();
  }
});
