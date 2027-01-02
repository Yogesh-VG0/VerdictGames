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
  return {direct:[...direct],series};
}
const ref = x=>Number(x?.id??x);
const childType = /season|pack|expansion|update|DLC|add.on/i;
const cardFields='name,cover.image_id,first_release_date,game_type.type,themes.name,summary';
// A cold 1,500-game replay used 169 group calls. Allow 30% variance,
// with a separate seven-minute wall budget inside the 18-minute workflow.
// Bound optional group work across the whole run, including retries.
// Never publish a partial page set when this budget runs out.
// Recheck reverse-only relationships weekly even when IGDB did not touch
// the parent. A source change or a missing successful receipt is always due.
export function groupDue(game,provider) {
  const stamp=game.completedSource;
  return !game.recentGroup || !Number.isSafeInteger(provider?.updated_at) ||
    stamp!==String(provider.id)+':'+provider.updated_at;
}

export function groupBudget(clock=Date.now) {
  let spent=0, requests=0;
  function check(start) {
    if (requests>=220 || spent+clock()-start>=420000) throw Error('Optional group budget exhausted');
  }
  return {
    usage:()=>({requests,milliseconds:spent}),
    async run(igdb, work) {
      const start=clock();
      check(start);
      try {
        return await work((...args)=>{check(start);requests++;return igdb(...args);});
      } finally { spent+=clock()-start; }
    }
  };
}
export async function reverseItems(igdb, roots, maxPages=12) {
  const result=new Map();
  const ordered=ids(roots);
  if (!ordered.length) return result;
  let after=0;
  for(let page=0;page<maxPages;page++){
    const list=ordered.join(',');
    const items=await igdb('games',`fields parent_game,version_parent,${cardFields}; where id > ${after} & (parent_game = (${list}) | version_parent = (${list})); sort id asc; limit 500;`);
    if(!Array.isArray(items)||items.length>500)throw Error('Incomplete relationship batch');
    for (const game of items){
      if(!Number.isSafeInteger(game.id)||game.id<=after) throw Error('Invalid relationship cursor');
      after=game.id;
      for (const root of new Set([ref(game.parent_game),ref(game.version_parent)])) {
        if (!ordered.includes(root) || root===game.id) continue;
        if (!result.has(root)) result.set(root,[]);
        result.get(root).push(game);
      }
    }
    if(items.length<500)return result;
  }
  throw Error('Relationship budget reached. Keep previous data.');
}
export function member(g) {
  if(/mod|companion/i.test(g.game_type?.type||'') || !g.name?.trim() || !Number.isSafeInteger(g.id) || !isPublicContentAllowed({name:g.name,tags:g.themes,description:g.summary}))return;
  const kind=g.version_parent && g.game_type?.type==='Main Game'?'Edition':g.game_type?.type||'Standalone';
  const date=g.first_release_date>0 && !Number.isNaN(new Date(g.first_release_date*1000).valueOf())?
    new Date(g.first_release_date*1000).toISOString().slice(0,10):undefined;
  return {id:g.id,name:g.name.slice(0,180),kind,
    ...(date && {date}),
    ...(childType.test(kind) && g.summary?.trim() && {summary:g.summary.trim().slice(0,240)}),
    year:g.first_release_date>0?new Date(g.first_release_date*1000).getUTCFullYear():null,
    cover:/^[a-z0-9]{2,24}$/i.test(g.cover?.image_id??'')?g.cover.image_id:null};
}
// A comma is part of many legal studio names. Try the complete directory
// credit before splitting multi-studio credits. Never use a partial name if
// IGDB actually credited the complete studio.
export function studioLogosForCredit(g,credit) {
  if (typeof credit !== 'string' || !credit.trim()) return [];
  const whole=credit.trim();
  const exact=(g.involved_companies??[]).some(c=>c.developer && c.company?.name &&
    studioDisplayName(c.company.name.trim()).toLowerCase()===studioDisplayName(whole).toLowerCase());
  const names=exact?[whole]:whole.split(/[,;|]/).map(x=>x.trim()).filter(Boolean);
  return names.flatMap(name=>{
    const logo=companyLogo(g,name);
    return logo&&name.length<120?[{name:studioDisplayName(name),logo}]:[];
  });
}
export function companyLogo(g,name) {
  const companies=(g.involved_companies??[]).filter(c=>c.developer&&c.company?.name && name && studioDisplayName(c.company.name.trim()).toLowerCase()===studioDisplayName(name.trim()).toLowerCase());
  const logo=companies.length===1&&companies[0].company?.logo?.image_id;
  return typeof logo==='string'&&/^[a-z0-9]{2,24}$/i.test(logo)?logo:null;
}
export function boundedFamily(payload,changes) {
  if (Buffer.byteLength(JSON.stringify(payload))<=29000) return payload;
  const date=id=>changes.get('member:'+id)?.date??'';
  const direct=payload.direct.slice().sort(([a],[b])=>date(b).localeCompare(date(a))||b-a).slice(0,150);
  return {...payload,direct,series:payload.series.slice(0,150)};
}
export async function saveGroups(sql,igdb,batch,rows,known) {
  const changes=new Map(), wanted=new Set();
  const [reserve]=await sql`select pg_database_size(current_database()) as bytes`;
  // At capacity only invalidate unsafe saved artwork. Never advance the queue.
  const full=Number(reserve.bytes)>=295000000;
  for(const item of batch)if(item.signal)changes.set('signal:'+item.id,item.signal);
  const bundles=rows.filter(g=>g.game_type?.type==='Bundle'&&batch.some(item=>item.source===g.id)).map(g=>g.id);
  const parts=bundles.length?await igdb('games','fields name,bundles,collections.games,franchises.games; where bundles=('+bundles.join(',')+'); limit 200;'):[];
  const roots=new Map();
  for(const item of batch.filter(x=>!x.seriesOnly)){
    const g=rows.find(x=>x.id===item.source);
    const members=parts.filter(x=>ids(x.bundles).includes(g.id));
    const same=members.filter(x=>x.name?.trim().toLowerCase()===g.name?.trim().toLowerCase());
    // Only the identified base game. Do not import unrelated franchise siblings.
    roots.set(g.id,ids([g.id,g.version_parent,...(same.length===1?[same[0].id]:[])]));
  }
  const children=await reverseItems(igdb,[...roots.values()].flat());
  for(const item of batch){
    const g=rows.find(x=>x.id===item.source);
    const {direct,series}=family(g);
    if(item.seriesOnly)direct.length=0;
    if(!item.seriesOnly)for(const part of parts.filter(p=>ids(p.bundles).includes(g.id))){
      if(part.id!==g.id && !direct.some(([id])=>id===part.id))direct.push([part.id,'']);
      for(const [key,members] of family(part).series)series.set(key,members);
    }
    const directMap=new Map(direct);
    for (const parent of roots.get(g.id)??[]) for(const child of children.get(parent)??[]){
      if(child.id===g.id) continue;
      const value=member(child);
      const key='member:'+child.id;
      changes.set(key,value??{blocked:true});
      if(value) directMap.set(child.id,value.kind);
      else directMap.delete(child.id);
    }
    direct.splice(0,direct.length,...directMap);
    for(const [key,members] of series) {
      if(!known.has(key)) changes.set(key,{members});
      for(const id of members) wanted.add(id);
    }
    for(const [id] of direct)wanted.add(id);
    changes.set('family:'+item.id,{source:g.id,direct,series:[...series.keys()]});
    if(item.seriesOnly)continue;
    for(const {name,logo} of studioLogosForCredit(g,item.developer)){
      changes.set('studio:'+name.toLowerCase(),{logo});
    }
  }
  const pending=[...wanted].filter(id=>!known.has('member:'+id)&&!changes.has('member:'+id));
  for(let i=0;i<pending.length;i+=200){
    const games=await igdb('games','fields name,cover.image_id,first_release_date,game_type.type,themes.name,summary; where id=('+pending.slice(i,i+200).join(',')+'); limit 200;');
    for(const g of games) {
      const card=member(g);
      // Explicit rejections replace old artwork. Missing responses remain retryable.
      if (Number.isSafeInteger(g.id) && wanted.has(g.id)) changes.set('member:'+g.id,card??{blocked:true});
    }
  }
  const completed=[];
  for (const item of batch) {
    const key='family:'+item.id;
    const value=boundedFamily(changes.get(key),changes);
    changes.set(key,value);
    const resolved=id=>changes.has('member:'+id)||known.has('member:'+id);
    if (!item.seriesOnly && value.direct.every(([id])=>resolved(id)) &&
        value.series.every(k=>known.has(k)||changes.get(k)?.members.every(resolved))) completed.push(item.id);
  }
  const entries=[...changes].map(([key,payload])=>({key,payload}));
  const [capacity]=await sql`select pg_database_size(current_database()) as bytes`;
  if(full || Number(capacity.bytes)+Buffer.byteLength(JSON.stringify(entries))*4>295000000){
    const removed=entries.filter(e=>e.payload.blocked).map(e=>e.key);
    if(removed.length)await sql`delete from public.discovery_groups where key=any(${removed})`;
    console.warn('::warning::Discovery groups deferred at storage reserve');
    return;
  }
  await sql`insert into public.discovery_groups as s(key,payload)
    select key,payload from jsonb_to_recordset(${sql.json(entries)}) as x(key text,payload jsonb)
    on conflict(key) do update set payload=excluded.payload,saved_at=now() where s.payload is distinct from excluded.payload`;
  for(const [key] of changes)known.add(key);
  return completed;
}
