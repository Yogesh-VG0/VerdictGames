import {createRequire} from 'node:module';
import {expect,it,vi} from 'vitest';
import type {Sql} from 'postgres';
import {publishPanel} from '../../../scripts/expansion/panel-writer';
const fetches=vi.hoisted(()=>({app:vi.fn(),news:vi.fn(),achievements:vi.fn()}));
vi.mock('@/lib/external/steam',()=>({
 getSteamAppDetails:fetches.app, extractSystemRequirements:()=>null,
 getSteamNews:fetches.news,MissingAchievementSchema:class extends Error{},getSteamAchievementPage:fetches.achievements,
}));
const id='01000000-0000-4000-8000-000000000001';
const grant=()=>({slot:'scheduled',game:id,app:620,until:Date.now()+60000,maxRequests:4 as const});
const game={id,slug:'portal-2',title:'Portal 2',steam_app_id:620,is_adult:false,revision:'test'};
it('checks public eligibility and quota before requests, then rejects revocation or stale revisions',async()=>{
 const owner=vi.fn();
 const write=vi.fn();
 let previous:unknown;
 const tx=async(parts:TemplateStringsArray)=>{
   const q=parts.join('?').trim();
   if(q.startsWith('SELECT id,'))return [game];
   if(q.startsWith('SELECT pg_database_size'))return owner();
   if(q.startsWith('SELECT saved_at'))return previous?[previous]:[];
   if(q.startsWith('INSERT')||q.startsWith('UPDATE'))return write();
   return [];
 };
 const sql={begin:async(_:string,fn:(tx:unknown)=>Promise<unknown>)=>fn(tx)} as unknown as Sql;
 const reserve=vi.fn(async()=>grant());
 owner.mockResolvedValueOnce([]).mockResolvedValueOnce([{bytes:294990000}]).mockResolvedValue([{bytes:243000000}]);
 for(let i=0;i<2;i++)await expect(publishPanel(sql,id,reserve)).rejects.toThrow('ownership or storage');
 expect(reserve).not.toHaveBeenCalled();
 await expect(publishPanel(sql,id,async()=>null)).rejects.toThrow('reservation');
 expect(fetches.app).not.toHaveBeenCalled();
 fetches.app.mockResolvedValueOnce({type:'game',name:'Portal 2 Deluxe Edition',steam_appid:620})
   .mockResolvedValueOnce({type:'game',name:'Portal 2',steam_appid:620,content_descriptors:{ids:[3]}})
   .mockResolvedValue({type:'game',name:'Portal 2',steam_appid:620});
 for(let i=0;i<2;i++)await expect(publishPanel(sql,id,reserve)).rejects.toThrow('wrong app');
 expect(fetches.news).not.toHaveBeenCalled();
 fetches.news.mockResolvedValue([]);
 fetches.achievements.mockResolvedValue({total:0,achievements:[]});
 owner.mockResolvedValueOnce([{bytes:243000000}]).mockResolvedValueOnce([]);
 await expect(publishPanel(sql,id,reserve)).rejects.toThrow('ownership or storage');
 fetches.news.mockImplementationOnce(async()=>{previous={token:'new',payload:{at:0}};return [];});
 await expect(publishPanel(sql,id,reserve)).rejects.toThrow('changed panel authority');
 expect(write).not.toHaveBeenCalled();
});
it('inserts and refreshes under real SQL and refuses a withdrawn or shared owner',async context=>{
 let PGlite;
 try{({PGlite}=createRequire(import.meta.url)('@electric-sql/pglite'));}
 catch(error){
  if((error as {code:string}).code!=='MODULE_NOT_FOUND')throw error;
  context.skip('Optional local PostgreSQL fixture unavailable');return;
 }
 const db=new PGlite();
 try{
  await db.exec(`
   CREATE ROLE anon;
   CREATE TABLE games(id uuid PRIMARY KEY,slug text,title text,steam_app_id int,updated_at timestamptz DEFAULT now(),
     is_adult boolean DEFAULT false,is_provisional boolean DEFAULT false,explore_primary_safe boolean DEFAULT true,
     tags text[],genres text[],description text);
   GRANT SELECT ON games TO anon;
   CREATE TABLE game_sources(game_id uuid,source_name text,source_game_id text);
   CREATE SCHEMA catalogue_mutation;
   CREATE TABLE catalogue_mutation.scoped_withdrawal(game_id uuid);
   CREATE TABLE discovery_groups(key text PRIMARY KEY,payload jsonb,saved_at timestamptz DEFAULT now());
   INSERT INTO games(id,slug,title,steam_app_id) VALUES ('${id}','portal-2','Portal 2',620);
   INSERT INTO game_sources VALUES ('${id}','steam','620');
  `);
  const tx=async(parts:TemplateStringsArray,...args:unknown[])=>
   (await db.query(parts.reduce((q,s,i)=>q+(i?'$'+i:'')+s,''),args)).rows;
  const sql={begin:async(mode:string,fn:(tx:unknown)=>Promise<unknown>)=>{
   await db.exec('BEGIN '+mode);
   try{const out=await fn(tx);await db.exec('COMMIT');return out;}
   catch(e){await db.exec('ROLLBACK');throw e;}
  }} as unknown as Sql;
  fetches.app.mockResolvedValue({type:'game',name:'Portal 2',steam_appid:620});
  fetches.news.mockResolvedValue([]);
  fetches.achievements.mockResolvedValue({total:0,achievements:[]});
  const reserve=vi.fn(async()=>grant());
  expect(await publishPanel(sql,id,reserve)).toMatchObject({status:'saved'});
  expect(await publishPanel(sql,id,reserve)).toMatchObject({status:'recent'});
  expect(reserve).toHaveBeenCalledTimes(1);
  await db.exec("UPDATE discovery_groups SET payload=jsonb_set(payload,'{at}','1')");
  expect(await publishPanel(sql,id,reserve)).toMatchObject({status:'saved'});
  await db.exec(`INSERT INTO catalogue_mutation.scoped_withdrawal VALUES ('${id}')`);
  await expect(publishPanel(sql,id,reserve)).rejects.toThrow('ownership or storage');
  await db.exec("TRUNCATE catalogue_mutation.scoped_withdrawal; INSERT INTO games(id,steam_app_id) VALUES (gen_random_uuid(),620)");
  await expect(publishPanel(sql,id,reserve)).rejects.toThrow('ownership or storage');
 }finally{await db.close();}
},20000);
