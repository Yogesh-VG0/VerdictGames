import {reviewedUpcomingArtwork} from '../../src/lib/utils/reviewed-upcoming-artwork.ts';
import {developerEvidence} from './artwork-studios.mjs';
import {editionKey} from '../../src/lib/external/catalogue-credits.mjs';

export const coverKey = 'discovery:upcoming:art:v1';
export const coverFields = 'name,alternative_names.name,game_type.id,game_status.status,hypes,updated_at,first_release_date,release_dates.y,involved_companies.developer,involved_companies.company.name,cover.image_id,external_games.uid,external_games.external_game_source';
const withoutYear = name => name.replace(/\s+\((?:19|20)\d{2}\)\s*$/, '');
const titleKey = name => editionKey(withoutYear(name));
export function verifiedArt(row, candidates, local) {
  const key = titleKey(row.name);
  if (!key || !Number.isSafeInteger(row.id) || row.id <= 0) return;
  const year = Number(row.released?.slice(0,4));
  const studio = reviewedUpcomingArtwork(row.id,row.name)?.developer ?? (local?.rawg_id === row.id && titleKey(local.title) === key ? local.developer : null);
  const developers = (studio || '').split(/,\s+/).filter(Boolean).map(editionKey);
  const matches = candidates.filter(g => {
    if (![0,8,9,11].includes(g.game_type?.id) || ![g.name,...(g.alternative_names??[]).map(x=>x.name)].some(name=>name && titleKey(name) === key)) return false;
    const byYear = year >= 1970 && year < 2100 && (new Date(g.first_release_date*1000).getUTCFullYear() === year || g.release_dates?.some(x=>x.y === year));
    const byDeveloper = g.involved_companies?.some(c=>c.developer && c.company?.name && developers.includes(editionKey(c.company.name)));
    return byYear || byDeveloper;
  });
  if (matches.length !== 1) return;
  const g = matches[0];
  const cover = g.cover?.image_id;
  const apps = [...new Set((g.external_games??[]).filter(x=>x.external_game_source===1 && /^[1-9]\d{0,8}$/.test(x.uid)).map(x=>x.uid))];
  const app = apps.length===1 && (!local?.steam_app_id || String(local.steam_app_id)===apps[0]) ? apps[0] : null;
  if (!app && !cover) return;
  return {name:row.name, released:row.released, igdb:g.id, cover:/^[a-z0-9]{2,24}$/i.test(cover??'') ? cover : null, app};
}

export async function collectCovers(list, locals, query) {
  if (!Array.isArray(list) || !list.length || list.length>1000) throw Error('Unexpected upcoming list');
  const byId = new Map(locals.map(g=>[g.rawg_id,g]));
  const entries = {};

  for (const row of list) {
    const q = withoutYear(row.name).replace(/[^\p{L}\p{N} ]/gu,' ').replace(/\s+/g,' ').trim().slice(0,120);
    if (!q) continue;
    const result = await query('games','search "'+q+'"; fields '+coverFields+'; limit 15;');
    const local = byId.get(row.id);
    let info = verifiedArt(row,result,local);
    if (!info) {
      const source = await developerEvidence(row,result);
      if (source) info=verifiedArt(row,result,{...source,steam_app_id:local?.steam_app_id});
    }
    if (info) {
      const match=result.find(game=>game.id===info.igdb);
      entries[row.id]={...info,status:match.game_status?.status,interest:match.hypes,updated:match.updated_at};
    }
  }
  if(!Object.keys(entries).length) throw Error('No matching artwork');
  return entries;
}

// Never construct an asset path from an app ID. Older snapshots have only
// the ID. Reuse a validated URL for the same identity for one week.
export async function refreshUpcomingPosters(entries, prior, read, now=Date.now()) {
  const queue=[];
  for(const [key,item] of Object.entries(entries)){
    if(!/^[1-9]\d{0,8}$/.test(item.app??'')) continue;
    const old=prior?.[key];
    if(old?.igdb===item.igdb && old?.app===item.app && old.name===item.name && old.released===item.released){
      if(old.poster) item.poster=old.poster;
      item.checkedAt=old.checkedAt;
      if(old.checkedAt<=now && now-old.checkedAt<7*86400000)continue;
    }
    if(!item.cover)queue.push(item);
  }
  queue.sort((a,b)=>(a.checkedAt||0)-(b.checkedAt||0));
  for(const item of queue.slice(0,24)){
    const image=await read(Number(item.app));
    if(image)item.poster=image;
    item.checkedAt=now;
  }
  return Math.min(24,queue.length);
}
