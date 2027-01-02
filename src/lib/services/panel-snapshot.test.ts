import {expect,it,vi} from 'vitest';
import {panelSnapshot,validateSnapshot} from './panel-snapshot';
import {preparePanel} from '../../../scripts/expansion/panels';
const calls=vi.hoisted(()=>({read:vi.fn(),steam:vi.fn(),schema:vi.fn(),Missing:class extends Error {}}));
vi.mock('@/lib/supabase/server',()=>({getServerSupabase:()=>({from:()=>({select:()=>({eq:()=>({abortSignal:()=>({maybeSingle:calls.read})})})})})}));
vi.mock('@/lib/external/steam',()=>({
 getSteamAppDetails:calls.steam,extractSystemRequirements:()=>({pc:{minimum:'test'}}),
 getSteamNews:()=>[],MissingAchievementSchema:calls.Missing,getSteamAchievementPage:()=>calls.schema()??({total:0,achievements:[]})
}));
const g={id:'test-2',slug:'fixture',app:50,revision:'a',public:true,adult:false,verified:true};
it('requires capacity, ownership and a matched app before generating a snapshot',async()=>{
 for(const invalid of [{adult:true},{verified:false},{public:false}])await expect(preparePanel({...g,...invalid},()=>true)).rejects.toThrow();
 await expect(preparePanel(g,()=>false)).rejects.toThrow();
 expect(calls.steam).not.toHaveBeenCalled();
 calls.steam.mockResolvedValueOnce({steam_appid:51,type:'game'});
 await expect(preparePanel(g,()=>true)).rejects.toThrow('wrong app');
 expect(calls.steam).toHaveBeenCalledExactlyOnceWith(50,true);
});
it('public reads reject missing, cross-app, changed slug, stale and foreign news without network fallback',async()=>{
 calls.steam.mockReset().mockResolvedValue({steam_appid:50,type:'game'});
 const {payload}=await preparePanel(g,n=>n===4);
 const at=payload.at;
 for(const v of [{app:52},{id:'other'},{slug:'other'},{at:at-48*3600000},{at:at+1},{fields:{...payload.fields,news:[{appid:51}]}}]){
  expect(()=>validateSnapshot({...payload,...v},g.id,g.slug,g.app,at)).toThrow();
 }
 calls.steam.mockClear();
 calls.read.mockResolvedValueOnce({data:null}).mockResolvedValueOnce({data:{payload}});
 await expect(panelSnapshot(g.id,g.slug,g.app)).rejects.toThrow();
 for(let i=0;i<2;i++)expect((await panelSnapshot(g.id,g.slug,g.app)).requirements).toEqual({pc:{minimum:'test'}});
 expect(calls.read).toHaveBeenCalledTimes(2);
 expect(calls.steam).not.toHaveBeenCalled();
});
it('missing schema does not discard news or requirements or replace verified achievements',async()=>{
 calls.steam.mockResolvedValue({steam_appid:50,type:'game'});
 const known=await preparePanel(g,()=>true);
 const absent=()=>{throw new calls.Missing()};
 calls.schema.mockImplementationOnce(absent);
 const {payload}=await preparePanel(g,()=>true);
 expect(payload.fields.achievements).toBeNull();
 expect(payload.fields.news).toEqual([]);
 expect(payload.fields.requirements).toEqual({pc:{minimum:'test'}});
 expect(()=>validateSnapshot({...payload,achievementStatus:undefined},g.id,g.slug,g.app,payload.at)).toThrow();
 calls.schema.mockImplementationOnce(absent);
 await expect(preparePanel(g,()=>true,undefined,known.payload)).rejects.toThrow('preserve last good');
 calls.schema.mockImplementationOnce(()=>{throw Error('network')});
 await expect(preparePanel(g,()=>true)).rejects.toThrow('network');
});

it('revalidates persisted Steam news and exposes the original observation time on cache hits',async()=>{
 const id='observed-game',at=Date.now()-3600000;
 const item={appid:50,gid:'9',title:'Announcement',contents:'Body',date:1700000000,url:'https://example.org/news'};
 const payload={id,at,app:50,version:1,slug:g.slug,source:'steam',
  fields:{news:[item],requirements:null,achievements:{total:0,achievements:[]}}};
 for(const news of [[item,item],[{...item,url:'javascript:noop'}],[{...item,date:0}]]){
  expect(()=>validateSnapshot({...payload,fields:{...payload.fields,news}},id,g.slug,50,Date.now())).toThrow();
 }
 calls.read.mockResolvedValueOnce({data:{payload}});
 for(let i=0;i<2;i++)expect(await panelSnapshot(id,g.slug,50)).toMatchObject({
  source:'steam',observedAt:new Date(at).toISOString(),news:[item]
 });
});
