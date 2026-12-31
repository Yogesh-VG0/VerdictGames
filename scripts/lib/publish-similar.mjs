import {rankCatalogue} from './catalogue-similarity.mjs';
import {isWithdrawn,catalogueIdentityPath} from '../../src/lib/catalogue-identity.mjs';
import {isPublicContentAllowed} from '../../src/lib/utils/public-safety.mjs';
import {createHash} from 'node:crypto';

export function validateLists(rows,ranked) {
  const {lists,all,top}=ranked;
  if(!all.total || top.total!==Math.min(all.total,500)||all.empty*100>=3*all.total||top.empty*100>=top.total)throw Error('coverage');
  const keys=new Set(rows.map(g=>g.id));
  if(keys.size!==rows.length||lists.size!==keys.size)throw Error('partial input');
  for(const [id,ids] of lists)if(!keys.has(id)||ids.length>12||new Set(ids).size!==ids.length||ids.some(x=>!keys.has(x)||x===id))throw Error('invalid list');
}
export async function publishSimilar(sql,day,manual) {
  const [status]=await sql`select pg_database_size(current_database()) bytes,
    exists(select from public.discovery_groups where key='similar-week' and saved_at>now()-interval '7 days') fresh`;
  if(status.fresh&&!manual)return;
  if(Number(status.bytes)>282000000){console.warn('::warning::Similar refresh deferred at storage reserve');return;}
  const rows=await sql`select g.id,g.title,g.slug,g.igdb_id,g.developer,g.genres,g.tags,g.review_count,
      g.release_date::text as release_date,g.release_status, nullif(g.cover_image,'') is not null as has_cover,
      jsonb_build_object('themes',coalesce(d.payload->'themes',a.payload->'themes'),
       'similar',coalesce(d.payload->'similar',a.payload->'similar'),
       'series',coalesce(d.payload->'series',a.payload->'series'),
       'perspectives',d.payload->'perspectives') as signal
    from public.games g
    left join public.discovery_snapshots d on d.game_id=g.id and d.source_id=g.igdb_id and d.kind='game'
    left join public.discovery_groups a on a.key='signal:'||g.id::text and a.payload->>'source'=g.igdb_id::text and a.payload->>'title'=g.title
    where not g.is_adult and not coalesce(g.is_provisional,false)
    and not exists(select from catalogue_mutation.scoped_withdrawal w where w.game_id=g.id)
    order by g.id`;
  const safe=rows.filter(g=>{
    const path=catalogueIdentityPath('/game/'+g.slug);
    return typeof path==='string'&&!isWithdrawn(createHash('sha256').update(path).digest('hex'))&&isPublicContentAllowed(g);
  });
  const result=rankCatalogue(safe,day);
  validateLists(safe,result);
  const entries=[...result.lists].map(([id,ids])=>({key:'similar:'+id,payload:{ids}}));
  await sql.begin(async tx=>{
    const [check]=await tx`select pg_database_size(current_database()) bytes,
      (select count(*) from public.discovery_groups where key like 'similar:%') previous`;
    if(Number(check.previous)>entries.length*1.05||Number(check.bytes)+Buffer.byteLength(JSON.stringify(entries))*3>295000000)throw Error('reserve or incomplete input');
    for(let i=0;i<entries.length;i+=500){
      await tx`insert into public.discovery_groups as s(key,payload)
        select key,payload from jsonb_to_recordset(${tx.json(entries.slice(i,i+500))}) as x(key text,payload jsonb)
        on conflict(key) do update set payload=excluded.payload,saved_at=now() where s.payload is distinct from excluded.payload`;
    }
    const [saved]=await tx`select count(*) as n from public.discovery_groups where key like 'similar:%'`;
    if(Number(saved.n)<entries.length)throw Error('partial save');
    await tx`insert into public.discovery_groups(key,payload) values('similar-week',${tx.json({day,all:result.all,top:result.top})})
      on conflict(key) do update set payload=excluded.payload,saved_at=now()`;
  });
  console.log({similar:entries.length,all:result.all,top:result.top});
}
