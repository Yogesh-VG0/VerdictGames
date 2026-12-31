import {isPublicContentAllowed} from '../../src/lib/utils/public-safety.mjs';

import {studioDisplayName} from '../../src/lib/utils/studio-display.mjs';

const relations = {
  dlcs:'DLC', expansions:'Expansion', standalone_expansions:'Standalone',
  remakes:'Remake', remasters:'Remaster', ports:'Port', expanded_games:'Expanded edition',
  bundles:'Bundle', parent_game:'Original', version_parent:'Original edition'
};
const ids = values => [...new Set([values].flat().map(v=>v?.id??v).filter(n=>Number.isSafeInteger(n)&&n>0))];
export const relationFields = [...Object.keys(relations),'collections.games','franchises.games',
  'involved_companies.developer','involved_companies.company.name','involved_companies.company.logo.image_id'].join(',');
// Edition-specific Steam IDs may differ on a bundle. Only use a verified
// bundle for membership, never for metadata, scores, stores or ownership.
export function verifiedBundle(row,g) {
  const key=s=>s?.normalize('NFKC').trim().toLowerCase();
  return g?.game_type?.type==='Bundle' && row.igdb_id===g.id &&
    !!key(row.title) && key(row.title)===key(g.name) && !!key(row.developer) &&
    g.involved_companies?.some(c=>c.developer && key(c.company?.name)===key(row.developer)) &&
    !!member(g);
}
// Do not return a store, a rating or any entitlement from this match.
export function editionSignal(row,g) {
  const name=s=>s?.normalize('NFKC').trim().toLowerCase();
  if(!g||!Number.isSafeInteger(row.igdb_id)||row.igdb_id!==g.id||!name(row.title)||name(row.title)!==name(g.name)||!member(g))return;
  const names=items=>[...new Set(items.map(i=>i.name).filter(Boolean))].slice(0,12);
  return {source:g.id,title:row.title,similar:(g.similar_games??[]).filter(Number.isSafeInteger).slice(0,15),
    series:names([...(g.collections??[]),...(g.franchises??[])]),themes:names(g.themes??[])};
}
export function family(g) {
  const direct=new Map(), series=new Map();
  for (const [field,kind] of Object.entries(relations)) {
    for (const id of ids(g[field])) if (id!==g.id && !direct.has(id)) direct.set(id,kind);
  }
  for (const field of ['collections','franchises']) for(const group of g[field]??[]){
    const members=ids(group.games);
    if(Number.isSafeInteger(group.id)&&members.includes(g.id)) series.set(field+':'+group.id,members.slice(0,160));
  }
  return {direct:[...direct].slice(0,100),series};
}
export function member(g) {
  if(!g.name?.trim() || !Number.isSafeInteger(g.id) || !isPublicContentAllowed({name:g.name,tags:g.themes,description:g.summary}))return;
  return {id:g.id,name:g.name.slice(0,180),kind:g.game_type?.type||'Standalone',
    year:g.first_release_date>0?new Date(g.first_release_date*1000).getUTCFullYear():null,
    cover:/^[a-z0-9]{2,24}$/i.test(g.cover?.image_id??'')?g.cover.image_id:null};
}
export function companyLogo(g,name) {
  const companies=(g.involved_companies??[]).filter(c=>c.developer&&c.company?.name?.trim().toLowerCase()===name?.trim().toLowerCase());
  const logo=companies.length===1&&companies[0].company?.logo?.image_id;
  return typeof logo==='string'&&/^[a-z0-9]{2,24}$/i.test(logo)?logo:null;
}
export async function saveGroups(sql,igdb,batch,rows,known) {
  const changes=new Map(), wanted=new Set();
  for(const item of batch)if(item.signal)changes.set('signal:'+item.id,item.signal);
  const bundles=rows.filter(g=>g.game_type?.type==='Bundle'&&batch.some(item=>item.source===g.id)).map(g=>g.id);
  const parts=bundles.length?await igdb('games','fields bundles,collections.games,franchises.games; where bundles=('+bundles.join(',')+'); limit 200;'):[];
  for(const item of batch){
    const g=rows.find(x=>x.id===item.source);
    const {direct,series}=family(g);
    if(item.seriesOnly)direct.length=0;
    if(!item.seriesOnly)for(const part of parts.filter(p=>ids(p.bundles).includes(g.id))){
      if(part.id!==g.id && !direct.some(([id])=>id===part.id))direct.push([part.id,'']);
      for(const [key,members] of family(part).series)series.set(key,members);
    }
    for(const [key,members] of series) {
      if(!known.has(key)) changes.set(key,{members});
      for(const id of members) wanted.add(id);
    }
    for(const [id] of direct)wanted.add(id);
    changes.set('family:'+item.id,{source:g.id,direct,series:[...series.keys()]});
    if(item.seriesOnly)continue;
    for(const name of (item.developer||'').split(/[,;|]/).map(x=>x.trim()).filter(Boolean)){
      const logo=companyLogo(g,name);
      if(logo&&name.length<120)changes.set('studio:'+studioDisplayName(name).toLowerCase(),{logo});
    }
  }
  const pending=[...wanted].filter(id=>!known.has('member:'+id));
  for(let i=0;i<pending.length;i+=200){
    const games=await igdb('games','fields name,cover.image_id,first_release_date,game_type.type,themes.name,summary; where id=('+pending.slice(i,i+200).join(',')+'); limit 200;');
    for(const g of games) {
      const card=member(g);
      // Explicit rejections replace old artwork. Missing responses remain retryable.
      if (Number.isSafeInteger(g.id) && wanted.has(g.id)) changes.set('member:'+g.id,card??{blocked:true});
    }
  }
  const entries=[...changes].map(([key,payload])=>({key,payload}));
  const [capacity]=await sql`select pg_database_size(current_database()) as bytes`;
  if(Number(capacity.bytes)+Buffer.byteLength(JSON.stringify(entries))*4>295000000){
    const removed=entries.filter(e=>e.payload.blocked).map(e=>e.key);
    if(removed.length)await sql`delete from public.discovery_groups where key=any(${removed})`;
    console.warn('::warning::Discovery groups deferred at storage reserve');
    return;
  }
  await sql`insert into public.discovery_groups as s(key,payload)
    select key,payload from jsonb_to_recordset(${sql.json(entries)}) as x(key text,payload jsonb)
    on conflict(key) do update set payload=excluded.payload,saved_at=now() where s.payload is distinct from excluded.payload`;
  for(const [key] of changes)known.add(key);
}
