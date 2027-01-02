import { beforeEach, describe, expect, it, vi } from 'vitest';
const state=vi.hoisted(()=>({rpc:vi.fn(),cachedReads:0}));
vi.mock('next/cache',()=>({unstable_cache:(fn:(...args:unknown[])=>unknown)=>(...args:unknown[])=>{state.cachedReads++;return fn(...args);}}));
vi.mock('@/lib/supabase/public',()=>({getPublicSupabase:()=>({rpc:state.rpc})}));
const valid={count:1,fetchedAt:'2026-11-15T12:00:00Z',rows:[{slug:'public-game',title:'Public Game',ranking_score:94,rank:1}]};
function response(data:unknown,error:unknown=null) {state.rpc.mockReturnValue({abortSignal:()=>Promise.resolve({data,error})});}
describe('bounded public SQL catalogue reads',()=>{
  beforeEach(()=>{vi.resetModules();state.rpc.mockReset();state.cachedReads=0;});
  it('normalizes unused arguments and caches only common small pages',async()=>{
    response(valid);const {readCataloguePage}=await import('./explore-query');
    await readCataloguePage('all-time',2025,'Action','','default',1,24,'2026-11-15');
    expect(state.rpc).toHaveBeenCalledWith('explore_catalogue_page',expect.objectContaining({p_year:0,p_genre:'',p_page:1,p_page_size:24}));
    expect(state.cachedReads).toBe(1);
    await readCataloguePage('all-time',2025,'Action','','default',1,20,'2026-11-15');
    expect(state.cachedReads).toBe(1);
    response({...valid,rows:[]});
    await readCataloguePage('all-time',2024,'RPG','PC','default',7,40,'2026-11-15');
    expect(state.cachedReads).toBe(1);
    response(valid);
    await readCataloguePage('popular-in-year',1998,'','','default',1,24,'2026-11-15');
    expect(state.cachedReads).toBe(1);
    await readCataloguePage('popular-in-year',2025,'','','default',1,24,'2026-11-15');
    expect(state.cachedReads).toBe(2);
  });
  it('propagates database failures without treating them as a missing function',async()=>{
    response(null,{code:'57014'});const {readCataloguePage}=await import('./explore-query');
    await expect(readCataloguePage('all-time',0,'','','default',1,20,'2026-11-15')).rejects.toMatchObject({code:'57014'});
  });
  it('coalesces identical filtered reads and releases the entry after a timeout', async () => {
    const {readCataloguePage} = await import('./explore-query');
    let fail: (result: {data:null;error:{code:string}}) => void = () => {};
    const blocked = new Promise<{data:null;error:{code:string}}>(resolve => { fail = resolve; });
    state.rpc.mockReturnValueOnce({abortSignal: () => blocked});
    response(valid);
    const read = (platform: string) => readCataloguePage('genre', 0, 'Action', platform, 'default', 1, 20, '2026-12-09');
    const first = read('Nintendo Switch 2');
    const concurrent = read('Nintendo Switch 2');
    expect(await read('Nintendo Switch')).toEqual(valid);
    expect(state.rpc).toHaveBeenCalledTimes(2);
    fail({data:null,error:{code:'57014'}});
    expect((await Promise.allSettled([first, concurrent])).map(result => result.status)).toEqual(['rejected','rejected']);
    expect(await read('Nintendo Switch 2')).toEqual(valid);
    expect(state.rpc).toHaveBeenCalledTimes(3);
    expect(state.cachedReads).toBe(0);
  });
  it('reports a bounded transport cause without logging provider details',async()=>{
    const warn=vi.spyOn(console,'warn').mockImplementation(()=>{});
    const error={code:'',message:'TypeError: fetch failed DO_NOT_LOG',details:'Caused by: Error: socket closed (ECONNRESET) DO_NOT_LOG'};
    try {
      response(null,error);const {readCataloguePage}=await import('./explore-query');
      await expect(readCataloguePage('all-time',0,'','PC','default',1,40,'2026-11-16')).rejects.toBe(error);
      expect(warn).toHaveBeenCalledWith('[Explore] SQL request failed',expect.objectContaining({category:'network',cause:'ECONNRESET',aborted:false,elapsedMs:expect.any(Number)}));
      expect(JSON.stringify(warn.mock.calls)).not.toContain('DO_NOT_LOG');
      expect(state.rpc).toHaveBeenCalledTimes(2);
    } finally {warn.mockRestore();}
  });
  it('recovers one early reset using the same original five-second signal',async()=>{
    const warn=vi.spyOn(console,'warn').mockImplementation(()=>{});
    const timeout=vi.spyOn(AbortSignal,'timeout');
    const first=vi.fn().mockResolvedValue({data:null,error:{code:'',message:'TypeError: fetch failed',details:'ECONNRESET DO_NOT_LOG'}});
    const lastPage={...valid,count:41};
    const second=vi.fn().mockResolvedValue({data:lastPage,error:null});
    try{
      state.rpc.mockReturnValueOnce({abortSignal:first}).mockReturnValueOnce({abortSignal:second});
      const {readCataloguePage}=await import('./explore-query');
      expect(await readCataloguePage('all-time',0,'','PC','default',2,40,'2026-11-17')).toEqual(lastPage);
      expect(state.rpc).toHaveBeenCalledTimes(2);
      expect(timeout).toHaveBeenCalledTimes(1);expect(timeout).toHaveBeenCalledWith(5000);
      expect(first.mock.calls[0][0]).toBe(second.mock.calls[0][0]);
      expect(JSON.stringify(warn.mock.calls)).not.toContain('DO_NOT_LOG');
    }finally{warn.mockRestore();timeout.mockRestore();}
  });
  it.each(['ENOTFOUND','EAI_AGAIN','ETIMEDOUT'])('does not retry a general transport failure: %s',async cause=>{
    const warn=vi.spyOn(console,'warn').mockImplementation(()=>{});
    try{response(null,{code:'',message:'TypeError: fetch failed',details:cause});const {readCataloguePage}=await import('./explore-query');
      await expect(readCataloguePage('all-time',0,'','PC','default',1,40,'2026-11-17')).rejects.toMatchObject({code:''});
      expect(state.rpc).toHaveBeenCalledTimes(1);
    }finally{warn.mockRestore();}
  });
  it('does not retry a reset after meaningful request time has elapsed',async()=>{
    const clock=vi.spyOn(performance,'now').mockReturnValue(300).mockReturnValueOnce(0);
    const warn=vi.spyOn(console,'warn').mockImplementation(()=>{});
    try{response(null,{code:'',message:'TypeError: fetch failed',details:'ECONNRESET'});const {readCataloguePage}=await import('./explore-query');
      await expect(readCataloguePage('all-time',0,'','PC','default',1,40,'2026-11-17')).rejects.toMatchObject({code:''});
      expect(state.rpc).toHaveBeenCalledTimes(1);
    }finally{clock.mockRestore();warn.mockRestore();}
  });
  it('distinguishes an expired caller budget while retaining the five-second bound',async()=>{
    const controller=new AbortController();
    const timeout=vi.spyOn(AbortSignal,'timeout').mockReturnValue(controller.signal);
    const warn=vi.spyOn(console,'warn').mockImplementation(()=>{});
    try {
      state.rpc.mockReturnValue({abortSignal:()=>{controller.abort();return Promise.resolve({data:null,error:{code:'',message:'TimeoutError: operation aborted',details:''}});}});
      const {readCataloguePage}=await import('./explore-query');
      await expect(readCataloguePage('all-time',0,'','','default',1,40,'2026-11-16')).rejects.toMatchObject({code:''});
      expect(timeout).toHaveBeenCalledWith(5000);
      expect(warn).toHaveBeenCalledWith('[Explore] SQL request failed',expect.objectContaining({category:'timeout',aborted:true}));
    } finally {timeout.mockRestore();warn.mockRestore();}
  });
  it('bounds the missing-schema compatibility probe and then recovers',async()=>{
    const now=vi.spyOn(Date,'now').mockReturnValue(100000);response(null,{code:'PGRST202'});
    const {readCataloguePage}=await import('./explore-query');
    expect(await readCataloguePage('all-time',0,'','','default',1,20,'2026-11-15')).toBeNull();
    expect(await readCataloguePage('genre',0,'Action','','default',1,20,'2026-11-15')).toBeNull();
    expect(state.rpc).toHaveBeenCalledTimes(1);
    now.mockReturnValue(160001);response(valid);
    expect(await readCataloguePage('all-time',0,'','','default',1,20,'2026-11-15')).toEqual(valid);
    now.mockRestore();
  });
  it('does not start legacy catalogue fanout for an undefined helper inside an installed RPC',async()=>{
    const warn=vi.spyOn(console,'warn').mockImplementation(()=>{});
    try {
      const error={code:'42883',message:'function public.internal_classifier(text) does not exist',details:''};
      response(null,error);const {readCataloguePage}=await import('./explore-query');
      await expect(readCataloguePage('all-time',0,'','','default',1,20,'2026-11-16')).rejects.toBe(error);
      response(valid);
      expect(await readCataloguePage('all-time',0,'','','default',1,20,'2026-11-16')).toEqual(valid);
      expect(state.rpc).toHaveBeenCalledTimes(2);
    } finally {warn.mockRestore();}
  });
  it.each([{...valid,count:2},{...valid,count:2,rows:[valid.rows[0],valid.rows[0]]},{...valid,rows:[{...valid.rows[0],title:' '}]},{...valid,count:-1},{...valid,fetchedAt:'unknown'},{...valid,rows:[{...valid.rows[0],rank:251}]},{...valid,rows:[{...valid.rows[0],ranking_score:null}]}])('does not admit malformed successful responses',async data=>{
    response(data);const {readCataloguePage}=await import('./explore-query');
    await expect(readCataloguePage('all-time',0,'','','default',1,20,'2026-11-15')).rejects.toThrow('Invalid catalogue query response');
  });
});

it('reserves time for the saved genre fallback without retrying an expired ranking',async()=>{
  vi.resetModules();
  state.rpc.mockReset();
  const signal=AbortSignal.abort(new DOMException('expired','TimeoutError'));
  const timeout=vi.spyOn(AbortSignal,'timeout').mockReturnValue(signal);
  const warn=vi.spyOn(console,'warn').mockImplementation(()=>{});
  try {
    response(null,{code:'',message:'TimeoutError: operation aborted',details:''});
    const {readCataloguePage}=await import('./explore-query');
    await expect(readCataloguePage('genre',0,'Action','','default',1,20,'2026-12-31')).rejects.toMatchObject({name:'TimeoutError'});
    expect(timeout).toHaveBeenCalledWith(1600);
    expect(state.rpc).toHaveBeenCalledTimes(1);
  } finally {timeout.mockRestore();warn.mockRestore();}
});

it('uses the checked ranking only for common unfiltered Action pages and refuses to mix SQL pages on a miss',async()=>{
  vi.resetModules();
  state.rpc.mockReset();
  vi.stubEnv('VERCEL_ENV','production');
  vi.stubEnv('VERDICT_VERIFIED_HOME','1');
  vi.stubEnv('VERDICT_SUPABASE_DISCOVERY','1');
  const savedActionProof=vi.fn().mockResolvedValueOnce(valid).mockResolvedValue(null);
  vi.doMock('./saved-genre',()=>({savedActionProof,hydrateActionRanking:async()=>valid}));
  try {
    const {readCataloguePage}=await import('./explore-query');
    const read=(genre:string,platform='')=>readCataloguePage('genre',0,genre,platform,'default',1,24,'2027-01-02');
    expect(await read('Action')).toEqual(valid);
    expect(state.rpc).not.toHaveBeenCalled();
    response(valid);
    await expect(read('Action')).rejects.toThrow('Current Action ranking unavailable');
    await read('Action','PC');
    await read('RPG');
    expect(state.rpc).toHaveBeenCalledTimes(2);
    expect(savedActionProof).toHaveBeenCalledTimes(2);
  } finally {
    vi.doUnmock('./saved-genre');
    vi.unstubAllEnvs();
    vi.resetModules();
  }
});
