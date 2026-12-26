import {afterEach,describe,expect,it,vi} from 'vitest';
import {getLibrary,getLibraryStats,updateLibraryGame,removeFromLibrary,getRawgList,searchGames} from './api';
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

describe('library mutations require confirmation', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('checks the signed-in account and sends just the selected fields', async () => {
    const change = { gameId: 'example', notes: 'finish tutorial' };
    const send = vi.fn(async () => Response.json({ success: true, data: change }));
    vi.stubGlobal('fetch', send);
    await expect(updateLibraryGame(change, 'viewer')).resolves.toEqual(change);
    expect(send).toHaveBeenCalledExactlyOnceWith(expect.any(String), expect.objectContaining({
      method: 'POST', headers: expect.objectContaining({ 'x-verdict-account': 'viewer' }),
      cache: 'no-store', body: JSON.stringify({ guardedGameId: change.gameId, notes: change.notes }),
    }));
  });

  it('makes removals invalid on deployments without account checks', async () => {
    const send = vi.fn(async () => Response.json({ success: true, data: { removed: true } }));
    vi.stubGlobal('fetch', send);
    await removeFromLibrary('example', 'viewer', 'version');
    expect(send).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
      method: 'DELETE', body: JSON.stringify({ guardedGameId: 'example', expectedUpdatedAt: 'version' }),
    }));
  });

  it('rejects server failures, mismatched saves and unconfirmed removal', async () => {
    const send = vi.fn()
      .mockResolvedValueOnce(Response.json({ success: false }, { status: 401 }))
      .mockResolvedValueOnce(Response.json({ success: true, data: { gameId: 'other', notes: 'ok' } }))
      .mockResolvedValueOnce(Response.json({ success: true, data: { removed: false } }));
    vi.stubGlobal('fetch', send);
    const change = { gameId: 'fixture', notes: 'ok' };
    await expect(updateLibraryGame(change, 'viewer')).rejects.toThrow();
    await expect(updateLibraryGame(change, 'viewer')).rejects.toThrow();
    await expect(removeFromLibrary('fixture', 'viewer')).rejects.toThrow();
    expect(send).toHaveBeenCalledTimes(3);
  });
});
