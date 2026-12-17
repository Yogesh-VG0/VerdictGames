import { GAME_CARD_COLUMNS_WITH_DESC } from '../db/columns';
import { afterEach, expect, it, vi } from 'vitest';
import { exactOwnerRows, prepareOwnerCards } from '../../../ops/catalogue/publication/prepare-owner-cards.mjs';
import { preparedOwner } from '../../../ops/catalogue/edge/owner-prepared.mjs';

afterEach(()=>vi.unstubAllGlobals());

it('verifies the live row on each read and delegates changed, stale or ambiguous cards',async()=>{
  const id='00000000-0000-4000-8000-000000000001', second=id.slice(0,-1)+'2';
  const generation='a'.repeat(64), pin='b'.repeat(64), issued=Date.now();
  const game={id,slug:'unique',title:'Unique',description:'Example adventure game with a complete description.',
    cover_image:'https://images.igdb.com/igdb/image/upload/t_cover_big/co0000.jpg',genres:['Adventure'],
    release_date:'2022-01-02',score:80,review_count:150};
  const variant={...game,id:second,slug:'another'};
  const pack=await prepareOwnerCards({generation,issued,expires:issued+280000,certificateExpires:issued+300000,
    rows:[game,variant].map(row=>({...row,publicEligible:true}))});
  let rows=[game];
  vi.stubGlobal('fetch', async(input:string)=>{
    const path=new URL(input).pathname;
    if(path==='/auth/v1/user')return Response.json({id});
    if(path==='/rest/v1/rpc/auth_profile_id')return Response.json(id);
    return Response.json([{id,owner_id:id,slug:'sample',title:'Private',membership:[{count:rows.length}],
      entries:rows.map((game,position)=>({game,position,id:game.id,game_id:game.id}))}]);
  });
  const env={NEXT_PUBLIC_SUPABASE_URL:'https://fixturetestonlyabcde.supabase.co',
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:'sb_publishable_test',OWNER_READ_ENABLED:'1',
    PUBLIC_CATALOGUE_GENERATION:generation,OWNER_CARD_PIN:pin,
    APP:{fetch:()=>new Response(null,{status:418})}};
  const handler=preparedOwner(pack,pin);
  const cookie='sb-fixturetestonlyabcde-auth-token=base64-'+Buffer.from(JSON.stringify({
    access_token:'x.test.y',expires_at:9999999999})).toString('base64url');
  const get=()=>handler.fetch(new Request('https://www.verdict.games/api/lists/sample?scope=mine',{headers:{cookie}}),env);
  expect(await (await get()).json()).toMatchObject({success:true,data:{games:[{id}]}});
  rows=[{...game,score:40}];
  expect((await get()).status).toBe(418);
  rows=[game,variant];
  expect((await get()).status).toBe(418);
  rows=[];
  expect(await (await get()).json()).toMatchObject({data:{games:[]}});
  env.PUBLIC_CATALOGUE_GENERATION=pin;
  expect((await get()).status).toBe(418);
});

it('reconciles export precision only inside one frozen snapshot and retains exact live confidence',async()=>{
  const fields=(GAME_CARD_COLUMNS_WITH_DESC+',hltb_main,rawg_id,igdb_id,franchise').split(',');
  const row={...Object.fromEntries(fields.map(key=>[key,null])),id:'example',confidence:0.658365,
    publicEligible:true,current_players:30};
  let readonly=true,players=30;
  const snapshot={async unsafe(query:string){
    if(query.includes('current_setting'))return [{ro:readonly?'on':'off',isolation:'repeatable read'}];
    if(query.includes('confidence::text'))return [{id:row.id,value:'0.658365'}];
    if(query.includes('row_to_json'))return [{payload:JSON.stringify({...row,current_players:players,confidence:0.6583649})}];
    return [];
  }};
  expect(await exactOwnerRows(snapshot,[row])).toMatchObject([{confidence:0.6583649}]);
  players++;
  expect(await exactOwnerRows(snapshot,[row])).toEqual([]);
  players--;
  expect(await exactOwnerRows(snapshot,[{...row,confidence:0.658366}])).toEqual([]);
  readonly=false;
  await expect(exactOwnerRows(snapshot,[row])).rejects.toThrow('Frozen transaction');
});

it('keeps fresh private summaries and ownership HEAD independent of card expiry', async()=>{
  const id='00000000-0000-4000-8000-000000000001', pin='b'.repeat(64), generation='a'.repeat(64);
  const now=Date.now();
  const handler=preparedOwner({generation,issued:now-60000,expires:now-1},pin);
  const env={NEXT_PUBLIC_SUPABASE_URL:'https://fixturetestonlyabcde.supabase.co',
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:'sb_publishable_test',OWNER_READ_ENABLED:'1',
    OWNER_STATS_ENABLED:'1',OWNER_AGGREGATE_ENABLED:'1',PUBLIC_CATALOGUE_GENERATION:generation,
    OWNER_CARD_PIN:pin,APP:{fetch:()=>new Response(null,{status:418})}};
  let owner=id,authReads=0;
  vi.stubGlobal('fetch',async(input:string)=>{
    const path=new URL(input).pathname;
    if(path==='/auth/v1/user'){authReads++;return Response.json({id});}
    if(path==='/rest/v1/rpc/auth_profile_id')return Response.json(owner);
    if(path==='/rest/v1/lists')return Response.json([{id,owner_id:id,slug:'sample'}]);
    return Response.json({owner:id,total:1,playing:1,completed:0,wishlist:0,paused:0,dropped:0,
      totalHours:1,averageRating:90,genreBreakdown:{Action:1}});
  });
  const cookie='sb-fixturetestonlyabcde-auth-token=base64-'+Buffer.from(JSON.stringify({
    access_token:'x.test.y',expires_at:9999999999})).toString('base64url');
  const send=(path:string,method='GET')=>handler.fetch(new Request('https://www.verdict.games/api/'+path,
    {headers:{cookie},method}),env);
  const stats=await send('library/stats');
  expect(stats.headers.get('cache-control')).toContain('no-store');
  expect(await stats.json()).toMatchObject({data:{total:1}});
  const list='lists/sample?scope=mine';
  expect((await send(list,'HEAD')).status).toBe(204);
  expect((await send(list)).status).toBe(418);
  owner=id.slice(0,-1)+'2';
  expect((await send('library/stats')).status).toBe(503);
  expect((await send(list,'HEAD')).status).toBe(503);
  env.PUBLIC_CATALOGUE_GENERATION=pin;
  expect((await send('library/stats')).status).toBe(418);
  expect(authReads).toBe(4);
});
