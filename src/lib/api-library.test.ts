import {afterEach,describe,expect,it,vi} from 'vitest';
import {getLibrary,getLibraryStats,getRawgList,searchGames} from './api';
describe('library client preserves unavailable versus empty',()=>{
  afterEach(()=>vi.unstubAllGlobals());
  it.each([getLibrary,getLibraryStats])('propagates an unavailable private read to query error state',async read=>{
    vi.stubGlobal('fetch',vi.fn().mockResolvedValue(new Response(JSON.stringify({success:false,error:'Unavailable'}),{status:503})));
    await expect(read()).rejects.toThrow('Failed to fetch /api/library');
  });
  it('returns a genuine empty library successfully',async()=>{
    vi.stubGlobal('fetch',vi.fn().mockResolvedValue(new Response(JSON.stringify({success:true,data:[]}))));
    expect(await getLibrary()).toEqual([]);
  });
  it('keeps public discovery cookie-free between private account reads',async()=>{
    const send=vi.fn(async()=>Response.json({success:true,data:[]}));
    vi.stubGlobal('fetch',send);
    await getLibrary();
    await searchGames({query:'portal',platform:'PC'});
    await getRawgList('genre',{genre:'adventure',page:2});
    await getLibraryStats();
    for(const [index,credentials] of ['include','omit','omit','include'].entries()){
      expect(send).toHaveBeenNthCalledWith(index+1,expect.any(String),expect.objectContaining({credentials}));
    }
  });
});
