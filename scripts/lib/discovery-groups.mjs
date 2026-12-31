import {isPublicContentAllowed} from '../../src/lib/utils/public-safety.mjs';

const relations = {
  dlcs:'DLC', expansions:'Expansion', standalone_expansions:'Standalone',
  remakes:'Remake', remasters:'Remaster', ports:'Port', expanded_games:'Expanded edition',
  bundles:'Bundle', parent_game:'Original', version_parent:'Original edition'
};
const ids = values => [...new Set([values].flat().map(v=>v?.id??v).filter(n=>Number.isSafeInteger(n)&&n>0))];
export const relationFields = [...Object.keys(relations),'collections.games','franchises.games',
  'involved_companies.developer','involved_companies.company.name','involved_companies.company.logo.image_id'].join(',');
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
  for(const item of batch){
    const g=rows.find(x=>x.id===item.source);
    const {direct,series}=family(g);
    for(const [key,members] of series) {
      if(!known.has(key)) changes.set(key,{members});
      for(const id of members) wanted.add(id);
    }
    for(const [id] of direct)wanted.add(id);
    changes.set('family:'+item.id,{source:g.id,direct,series:[...series.keys()]});
    for(const name of (item.developer||'').split(/[,;|]/).map(x=>x.trim()).filter(Boolean)){
      const logo=companyLogo(g,name);
      if(logo&&name.length<120)changes.set('studio:'+name.toLowerCase(),{logo});
    }
  }
  const pending=[...wanted].filter(id=>!known.has('member:'+id));
  for(let i=0;i<pending.length;i+=200){
    const games=await igdb('games','fields name,cover.image_id,first_release_date,game_type.type,themes.name,summary; where id=('+pending.slice(i,i+200).join(',')+'); limit 200;');
    for(const g of games) {
      const card=member(g);
      if(card)changes.set('member:'+g.id,card);
    }
  }
  const entries=[...changes].map(([key,payload])=>({key,payload}));
  const [capacity]=await sql`select pg_database_size(current_database()) as bytes`;
  if(Number(capacity.bytes)+Buffer.byteLength(JSON.stringify(entries))*4>295000000)throw Error('discovery storage reserve');
  await sql`insert into public.discovery_groups as s(key,payload)
    select key,payload from jsonb_to_recordset(${sql.json(entries)}) as x(key text,payload jsonb)
    on conflict(key) do update set payload=excluded.payload,saved_at=now() where s.payload is distinct from excluded.payload`;
  for(const [key] of changes)known.add(key);
}
