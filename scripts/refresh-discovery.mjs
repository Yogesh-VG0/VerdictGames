import {createHash} from 'node:crypto';
import {isWithdrawn,catalogueIdentityPath} from '../src/lib/catalogue-identity.mjs';
import postgres from 'postgres';
import {setTimeout as pause} from 'node:timers/promises';
import {compact, showcases} from './lib/discovery.mjs';

async function refresh(){
  const {TWITCH_CLIENT_ID:client_id,TWITCH_CLIENT_SECRET:client_secret,SUPABASE_DB_URL:url}=process.env;
  if(!client_id||!client_secret||!url||process.env.GITHUB_REF!=='refs/heads/main') throw Error();
  const auth=await fetch('https://id.twitch.tv/oauth2/token',{method:'POST',body:new URLSearchParams({client_id,client_secret,grant_type:'client_credentials'}),signal:AbortSignal.timeout(10000)});
  if(!auth.ok) throw Error();
  const {access_token}=await auth.json();
  if(!access_token) throw Error();
  async function igdb(endpoint,body){
    await pause(350);
    const r=await fetch('https://api.igdb.com/v4/'+endpoint,{method:'POST',headers:{'Client-ID':client_id,Authorization:'Bearer '+access_token},body,signal:AbortSignal.timeout(14000)});
    if(!r.ok) throw Error();
    const rows=await r.json();
    if(!Array.isArray(rows)) throw Error();
    return rows;
  }
  const sql=postgres(url,{ssl:'require',prepare:false,max:1,connect_timeout:8,connection:{statement_timeout:4000,lock_timeout:1000}});
  try {
    const [budget]=await sql`select pg_database_size(current_database()) as bytes`;
    if(Number(budget.bytes)>296000000) throw Error();
    const now=Math.floor(Date.now()/1000);
    const events=[];
    for(const [op,order] of [['>=','asc'],['<','desc']]){
      events.push(...await igdb('events',`fields name,start_time,end_time,live_stream_url,games.name; where start_time ${op} ${now}; sort start_time ${order}; limit 20;`));
    }
    const items=showcases(events);
    if(!items.length) throw Error();
    await sql`insert into public.discovery_snapshots(kind,source_id,payload) values('events',0,${sql.json({items})})
      on conflict(kind,source_id) do update set payload=excluded.payload,saved_at=now()`;
    const games=await sql`select g.id,g.title,g.slug,g.igdb_id,g.steam_app_id from public.games g
      left join public.discovery_snapshots s on s.game_id=g.id
      where g.igdb_id>0 and g.is_adult is false and not coalesce(g.is_provisional,false)
        and (s.game_id is null or s.source_id=g.igdb_id)
      order by case when s.saved_at<now()-interval '6 days' then 0
                    when s.saved_at is null then 1 else 2 end,
               s.saved_at,md5(g.id::text||current_date::text) limit 1500`;
    // Include the oldest verified records after all new candidates. A day
    // with only ambiguous new identities must still prove provider freshness.
    let matched=0;
    for(let i=0;i<games.length;i+=40){
      const batch=games.slice(i,i+40).filter(g=>{
        const path=catalogueIdentityPath('/game/'+g.slug);
        return typeof path==='string' && !isWithdrawn(createHash('sha256').update(path).digest('hex'));
      });
      if(!batch.length) continue;
      const rows=await igdb('games',`fields name,game_type.type,themes.name,game_modes.name,player_perspectives.name,websites.url,franchises.name,collections.name,dlcs.name,expansions.name,remakes.name,standalone_expansions.name,bundles.name,similar_games,external_games.uid,external_games.external_game_source,hypes; where id=(${batch.map(g=>Number(g.igdb_id)).join(',')}); limit 40;`);
      const updates=[];
      for(const g of batch){
        const payload=compact(g,rows.find(x=>x.id===g.igdb_id));
        if(payload) updates.push({id:g.id,source:g.igdb_id,title:g.title,steam:g.steam_app_id,payload});
      }
      if(!updates.length) continue;
      const saved=await sql`insert into public.discovery_snapshots as s(kind,source_id,game_id,payload)
        select 'game',x.source,x.id,x.payload from jsonb_to_recordset(${sql.json(updates)}) as x(id uuid, source integer,title text,steam bigint,payload jsonb)
        join public.games g on g.id=x.id and g.igdb_id=x.source and g.title=x.title and g.steam_app_id is not distinct from x.steam
        where g.is_adult is false and not coalesce(g.is_provisional,false)
        on conflict(kind,source_id) do update set payload=excluded.payload,saved_at=now() where s.game_id=excluded.game_id`;
      matched+=saved.count;
    }
    const [coverage]=await sql`select count(*) as saved,pg_total_relation_size('public.discovery_snapshots') as bytes from public.discovery_snapshots where kind='game'`;
    console.log({events:items.length,checked:games.length,matched,held:games.length-matched,...coverage});
    if(games.length&&!matched) throw Error();
  } finally {await sql.end({timeout:3});}
}
refresh().catch(()=>{console.error('Discovery refresh incomplete. Check identity coverage, credentials and database capacity.');process.exitCode=1;});
