const names = list => [...new Set((list ?? []).map(x=>x.name?.trim()).filter(Boolean))].slice(0,12);
const key = name => name.normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
export function link(url, stream=false) {
  try {
    const u = new URL(url);
    const hosts = stream ? ['www.youtube.com','youtube.com','youtu.be','www.twitch.tv','twitch.tv'] :
      ['store.steampowered.com','store.epicgames.com','www.gog.com','www.nintendo.com','store.playstation.com','www.xbox.com','play.google.com','apps.apple.com'];
    if (u.protocol==='https:' && !u.port && !u.username && !u.password && hosts.includes(u.hostname) && u.pathname.length>1) return u.origin+u.pathname+(stream||u.hostname==='play.google.com'?u.search:'');
  } catch {}
  return null;
}
export function languageMatrix(game) {
  const map=new Map();
  for (const entry of game.language_supports??[]) {
    const name=entry.language?.name?.trim();
    const bit=({Interface:1,Subtitles:2,Audio:4})[entry.language_support_type?.name];
    if(name && name.length<=60 && Number.isInteger(bit))map.set(name,(map.get(name)??0)|bit);
  }
  return [...map].sort(([a],[b])=>a.localeCompare(b,'en'));
}
export function compact(row,g) {
  if(!g || row.igdb_id!==g.id || !key(g.name) || key(row.title)!==key(g.name)) return;
  if(row.steam_app_id && !g.external_games?.some(e=>e.external_game_source===1 && e.uid===String(row.steam_app_id))) return;
  const related = [];
  for (const [field,kind] of Object.entries({dlcs:'DLC',expansions:'Expansion',remakes:'Remake',standalone_expansions:'Standalone expansion',bundles:'Bundle'})){
    for(const item of g[field]??[]) if(item.name && item.id!==g.id && !related.some(x=>x.name===item.name)) related.push({name:item.name,kind});
  }
  const languages=languageMatrix(g);
  const status=g.game_status?.status;
  const closed=g.game_status?.id===5 || /^(?:offline|servers? closed)$/i.test(status)?'Servers closed':/^cancel+ed$/i.test(status)?'Cancelled':undefined;
  const data = {...(closed && {closed}),...(languages.length && {languages}),type:g.game_type?.type, themes:names(g.themes), modes:names(g.game_modes), perspectives:names(g.player_perspectives),
    stores:[...new Set((g.websites??[]).map(w=>link(w.url)).filter(Boolean))].filter(u=>!u.includes('store.steampowered.com') || u.startsWith('https://store.steampowered.com/app/'+row.steam_app_id+'/')).slice(0,8),
    series:names([...(g.franchises??[]),...(g.collections??[])]), related:related.slice(0,15),
    similar:(g.similar_games??[]).filter(Number.isSafeInteger).slice(0,15), interest:g.hypes??0};
  if(Buffer.byteLength(JSON.stringify(data))>=7000) delete data.languages;
  if(Buffer.byteLength(JSON.stringify(data))<7000) return data;
}
export function showcases(events){
  return events.filter(e=>e.name && Number.isSafeInteger(e.start_time)).map(e=>({id:e.id,name:e.name,start:e.start_time*1000,end:e.end_time*1000||null,url:link(e.live_stream_url,true) || (e.event_networks??[]).map(n=>link(n.url,true)).find(Boolean) || null,
    ...(e.description?.trim() ? {description:e.description.trim().slice(0,360)} : {}),
    ...(/^[a-z0-9]{2,24}$/i.test(e.event_logo?.image_id??'') ? {logo:'https://images.igdb.com/igdb/image/upload/t_720p/'+e.event_logo.image_id+'.webp'} : {}),
    games:names(e.games)}));
}
