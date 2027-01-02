import {afterEach,expect,it,vi} from 'vitest';
const {read,live}=vi.hoisted(()=>({read:vi.fn(),live:vi.fn()}));
vi.mock('@/lib/supabase/server',()=>({getServerSupabase:()=>({from:()=>({
 select(){return this},eq(){return this},in(){return this},abortSignal:read
})})}));
vi.mock('@/lib/external/igdb',()=>({getIgdbReleaseDates:live}));
vi.mock('next/cache',()=>({unstable_cache:(fn:unknown)=>fn}));
import {readReleaseTimings} from './release-timing';
afterEach(()=>vi.unstubAllEnvs());
it('uses matching stored claims only during provider outage',async()=>{
 vi.stubEnv('NODE_ENV','production');
 vi.stubEnv('TWITCH_CLIENT_ID','fixture');vi.stubEnv('TWITCH_CLIENT_SECRET','fixture');
 const game={title:'Sample',id:'g',igdbId:14};
 const row={game_id:'g',source_game_id:'14',provider_id:14,release_dates:[{date:Date.UTC(2026,2,3)/1000,date_format:{format:'YYYYMMDD'}}]};
 read.mockResolvedValueOnce({data:[row]});
 const result=await readReleaseTimings([game]);
 expect(result(game,'2026-03-03')).toEqual({precision:'day',value:'2026-03-03'});
 for(const data of [[row,row],[{...row,provider_id:13}],[{...row,source_game_id:'12'}],[]]){
  read.mockResolvedValueOnce({data});
  expect((await readReleaseTimings([game]))(game)).toBeUndefined();
 }
 const error=vi.fn();
 read.mockRejectedValueOnce(Error('offline'));
 expect((await readReleaseTimings([game],true,error))(game)).toBeUndefined();
 expect(error).toHaveBeenCalledOnce();
 expect(live).not.toHaveBeenCalled();
});