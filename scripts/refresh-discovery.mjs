import {catalogueAgreement} from './lib/catalogue-agreement.mjs';
import {createHash} from 'node:crypto';
import {isWithdrawn,catalogueIdentityPath} from '../src/lib/catalogue-identity.mjs';
import postgres from 'postgres';
import {setTimeout as pause} from 'node:timers/promises';
import {weekSchedule,scheduleKey} from './lib/week-schedule.mjs';
import {readQualifiedSteamPortrait} from './lib/steam-portrait-artwork.mjs';
import {collectCovers,coverKey,refreshUpcomingPosters} from './lib/upcoming-covers.mjs';
import {combineEvents} from './lib/calendar-events.mjs';
import {publishSimilar} from './lib/publish-similar.mjs';
import {groupDue, groupBudget, relationFields, saveGroups, verifiedBundle, editionSignal} from './lib/discovery-groups.mjs';
import {compact, showcases} from './lib/discovery.mjs';

let phase = 'credentials';
let selected;
const knownGroups=new Set();
const groups=groupBudget();
const holds=new Map();
let completed = 0;
let matched = 0;
async function refresh(){
  phase = 'credentials';
  const {TWITCH_CLIENT_ID:client_id,TWITCH_CLIENT_SECRET:client_secret,SUPABASE_DB_URL:url}=process.env;
  if(!client_id||!client_secret||!url||process.env.GITHUB_REF!=='refs/heads/main') throw Error();
  phase = 'authentication';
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
    phase = 'database capacity';
    const [budget]=await sql`select pg_database_size(current_database()) as bytes`;
    if(Number(budget.bytes)>296000000) throw Error();
    const day=new Date().toISOString().slice(0,10);
    const fallback=process.env.FALLBACK_DAY;
    if(fallback && fallback!==day)throw Error('expired discovery slot');
    if(fallback || process.env.GITHUB_EVENT_NAME==='schedule'){
      const [prior]=await sql`select 1 from public.discovery_groups where key='daily' and payload->>'day'=${day}`;
      if(prior){ console.log('Daily discovery already published');return; }
    }
    phase = 'events';
    const now=Math.floor(Date.now()/1000);
    const events=[];
    for(const [op,order] of [['>=','asc'],['<','desc']]){
      events.push(...await igdb('events',`fields name,start_time,end_time,live_stream_url,description,event_logo.image_id,event_networks.url,games.name,games.cover.image_id; where start_time ${op} ${now}; sort start_time ${order}; limit 20;`));
    }
    let items=showcases(events);
    if(!items.length) throw Error();
    const ids = events.flatMap(event=>(event.games??[]).map(game=>game.id)).filter(Number.isSafeInteger);
    phase = 'event matching';
    const featured = ids.length ? await sql`select id,slug,title,igdb_id,cover_image from public.games g
      where g.igdb_id in ${sql(ids)} and not g.is_adult and not g.is_provisional
        and not exists(select from catalogue_mutation.scoped_withdrawal d where d.game_id=g.id)` : [];
    for(const item of items){
      const games=events.find(event=>event.id===item.id)?.games??[];
      item.links=games.filter(g=>g.name?.trim()).slice(0,12).flatMap(game=>{
        const image=/^[a-z0-9]{2,24}$/i.test(game.cover?.image_id??'') ? 'https://images.igdb.com/igdb/image/upload/t_cover_big/'+game.cover.image_id+'.jpg' : null;
        const matches=featured.filter(row=>row.igdb_id===game.id && row.title.trim().toLowerCase()===game.name?.trim().toLowerCase());
        const row=matches.length===1?matches[0]:null;
        if (!row) return image && !matches.length ? [{name:game.name,slug:null,image}] : [];
        const path=row && catalogueIdentityPath('/game/'+row.slug);
        return path && !isWithdrawn(createHash('sha256').update(path).digest('hex'))
          ? [{name:game.name,slug:row.slug,image:image || row.cover_image}]:[];
      });
    }
    phase = 'calendar event matching';
    const calendar=await sql`select entry from public.gx_calendar_month_snapshots s
      cross join lateral jsonb_array_elements(s.payload) entry
      where upper(entry->>'tagLabel')='EVENT' order by s.month_key desc limit 120`;
    const combined=combineEvents(items,calendar.map(row=>row.entry));
    items=combined.events;
    if(!items.length) throw Error();
    console.log({gxEvents:combined.accepted,duplicatesMerged:combined.merged});
    phase = 'detail selection';
    // Reserve one provider batch for previously proven matches. Revalidate them as usual.
    const games=selected ??= await sql`with anchors as (
      select game_id from public.discovery_snapshots
      where kind='game' and game_id is not null order by saved_at asc,game_id limit 40
    )
    select g.id,g.title,g.slug,g.igdb_id,g.steam_app_id,g.developer,g.release_date,
      a.saved_at>now()-interval '6 days' as "recentGroup",a.payload->>'stamp' as "completedSource"
      from public.games g
      left join public.discovery_snapshots s on s.game_id=g.id
      left join public.discovery_groups a on a.key='attempt:'||g.id::text and a.payload->>'complete'='true'
      where g.igdb_id>0 and g.is_adult is false and not coalesce(g.is_provisional,false)
        and (s.game_id is null or s.source_id=g.igdb_id)
      order by case when g.id in (select game_id from anchors) then -2
               when g.id in (select id from public.games where not is_adult and not is_provisional order by review_count desc nulls last,id limit 500)
                 and (a.saved_at is null or a.saved_at<now()-interval '6 days') then -1
               -- Give each shard a day ahead of repeatedly held high-review titles.
               when mod(abs(hashtext(g.id::text)::bigint),10)=mod((current_date-date '2027-01-01')::bigint,10) then 0
               when a.saved_at is null then 1 when a.saved_at<now()-interval '6 days' then 2 else 3 end,
               date_trunc('day',a.saved_at) nulls first,coalesce(g.review_count,0) desc,
               coalesce(g.current_players,0) desc,g.id limit 1500`;
    // Include the oldest verified records before new candidates. A day
    // with only ambiguous new identities must still prove provider freshness.
    for(let i=0;i<games.length;i+=40){
      if (i < completed) continue;
      const batch=games.slice(i,i+40).filter(g=>{
        const path=catalogueIdentityPath('/game/'+g.slug);
        return typeof path==='string' && !isWithdrawn(createHash('sha256').update(path).digest('hex'));
      });
      if(!batch.length) continue;
      phase = 'detail fetch';
      const rows=await igdb('games',`fields name,updated_at,language_supports.language.name,language_supports.language_support_type.name,game_status.status,alternative_names.name,first_release_date,version_parent,involved_companies.developer,involved_companies.company.name,game_type.type,themes.name,game_modes.name,player_perspectives.name,websites.url,franchises.name,collections.name,${relationFields},similar_games,external_games.uid,external_games.external_game_source,hypes; where id=(${batch.map(g=>Number(g.igdb_id)).join(',')}); limit 40;`);
      const updates=[];
      for(const g of batch){
        const provider=rows.find(x=>x.id===g.igdb_id);
        const conflict=catalogueAgreement(g,provider);
        if(conflict){holds.set(g.id,conflict);console.warn('Discovery identity held',g.slug,conflict);continue;}
        const payload=compact(g,provider);
        if(!payload) {
          const key=s=>s?.normalize('NFKC').trim().toLowerCase();
          holds.set(g.id, key(provider?.name)===key(g.title)?'compact Steam or payload check':'compact title or payload check');
        }
        if(payload) updates.push({id:g.id,source:g.igdb_id,title:g.title,steam:g.steam_app_id,developer:g.developer,payload});
      }
      const extra=batch.flatMap(g=>{
        if(updates.some(u=>u.id===g.id))return [];
        const provider=rows.find(x=>x.id===g.igdb_id);
        const signal=editionSignal(g,provider);
        return signal?[{id:g.id,source:g.igdb_id,signal,developer:g.developer,seriesOnly:!verifiedBundle(g,provider)}]:[];
      });
      phase = 'series and studio artwork';
      const sources=new Map(rows.map(row=>[row.id,row]));
      const pending=[...updates,...extra].filter(item=>groupDue(batch.find(g=>g.id===item.id),sources.get(item.source)));
      if(pending.length){
        try {
          const saved=await groups.run(igdb,read=>saveGroups(sql,read,pending,rows,knownGroups));
          const markers=(saved??[]).map(id=>{
            const source=pending.find(item=>item.id===id).source;
            const updated=sources.get(source)?.updated_at;
            return {id,stamp:Number.isSafeInteger(updated)?source+':'+updated:null};
          });
          if(markers.length && Number(budget.bytes)<294000000) await sql`insert into public.discovery_groups(key,payload)
            select 'attempt:'||id,jsonb_build_object('complete',true,'stamp',stamp)
            from jsonb_to_recordset(${sql.json(markers)}::jsonb) as t(id text,stamp text)
            on conflict(key) do update set payload=excluded.payload,saved_at=now()`;
        }
        catch {console.warn('::warning::Optional series and logo batch unavailable');}
      }
      if(!updates.length) continue;
      phase = 'detail save';
      const saved=await sql`insert into public.discovery_snapshots as s(kind,source_id,game_id,payload)
        select 'game',x.source,x.id,x.payload from jsonb_to_recordset(${sql.json(updates)}) as x(id uuid, source integer,title text,steam bigint,payload jsonb)
        join public.games g on g.id=x.id and g.igdb_id=x.source and g.title=x.title and g.steam_app_id is not distinct from x.steam
        where g.is_adult is false and not coalesce(g.is_provisional,false)
        on conflict(kind,source_id) do update set payload=excluded.payload,saved_at=now() where s.game_id=excluded.game_id`;
      matched+=saved.count;
      if (matched) completed=i+40;
    }
    phase = 'detail matching';
    if (!matched) throw Error();
    phase = 'weekly schedule';
    const weekly=await weekSchedule(Date.now(),igdb);
    if (!weekly.length) throw Error();
    phase = 'upcoming snapshot';
    const [snapshot]=await sql`select payload from public.gx_cache where feed_key='discovery:rawg:upcoming:v1'`;
    const upcoming=snapshot?.payload?.results??[];
    if(!snapshot?.payload?.complete || !upcoming.length || upcoming.length>1000) throw Error();
    const locals=await sql`select title,rawg_id,developer,steam_app_id from public.games where rawg_id in ${sql(upcoming.map(row=>row.id))} and not is_adult`;
    phase = 'upcoming art';
    const covers=await collectCovers(upcoming,locals,igdb);
    const [previous] = await sql`select payload,fetched_at from public.gx_cache where feed_key=${coverKey}`;
    for(const [id,item] of Object.entries(covers)){
      const old=previous?.payload?.[id];
      if(old?.igdb===item.igdb && Number.isFinite(old.interest) && Number.isFinite(item.interest)
         && Date.now()-Date.parse(previous.fetched_at)<7*86400000) item.gain=Math.max(0,item.interest-old.interest);
    }
    const probes=await refreshUpcomingPosters(covers,previous?.payload,async id=>{
      await pause(500);
      return readQualifiedSteamPortrait(id);
    });
    console.log({upcomingPosterProbes:probes});
    // Publish the three feeds together only after every provider call
    // finished. A failed daily fetch keeps the prior complete set.
    phase = 'snapshot commit';
    await sql.begin(async tx => {
      await tx`insert into public.discovery_groups(key,payload) values('daily',${tx.json({day})})
        on conflict(key) do update set payload=excluded.payload,saved_at=now()`;
      await tx`insert into public.discovery_snapshots(kind,source_id,payload) values('events',0,${tx.json({items})})
        on conflict(kind,source_id) do update set payload=excluded.payload,saved_at=now()`;
      await tx`insert into public.gx_cache(feed_key,payload) values(${scheduleKey},${tx.json(weekly)})
        on conflict(feed_key) do update set payload=excluded.payload,fetched_at=now(),updated_at=now()`;
      await tx`insert into public.gx_cache(feed_key,payload) values(${coverKey},${tx.json(covers)})
        on conflict(feed_key) do update set payload=excluded.payload,fetched_at=now(),updated_at=now()`;
    });
    console.log({upcoming:upcoming.length,matchedCovers:Object.keys(covers).length,weekly:weekly.length});
    phase = 'weekly recommendations';
    try {await publishSimilar(sql,day,!fallback&&process.env.GITHUB_EVENT_NAME==='workflow_dispatch');}
    catch {console.warn('::warning::Weekly recommendations unavailable. Previous publication retained.');}
    phase = 'coverage readback';
    const [coverage]=await sql`select count(*) as saved,pg_total_relation_size('public.discovery_snapshots') as bytes from public.discovery_snapshots where kind='game'`;
    const [related]=await sql`select count(*)::int as eligible,count(d.key)::int as processed
      from public.games g left join public.discovery_groups d on d.key='family:'||g.id::text
      and d.payload->>'source'=g.igdb_id::text where not g.is_adult and not coalesce(g.is_provisional,false) and g.igdb_id>0
      and not exists(select 1 from catalogue_mutation.scoped_withdrawal w where w.game_id=g.id)`;
    const reasons={};
    for (const reason of holds.values()) reasons[reason]=(reasons[reason]??0)+1;
    console.log({related,groups:groups.usage(),reasons,unclassified:games.length-matched-holds.size});
    console.log({events:items.length,gxAccepted:combined.accepted,duplicates:combined.merged,checked:games.length,matched,held:games.length-matched,...coverage});
  } finally {await sql.end({timeout:3});}
}
// Only idempotent upserts. Never print provider bodies, SQL or credentials.
for (let attempt=1;attempt<=2;attempt++) {
  try { await refresh(); break; }
  catch {
    console.error('Discovery failed during '+phase+' (attempt '+attempt+' of 2)');
    if (attempt===2) process.exitCode=1;
    else await pause(5000);
  }
}
