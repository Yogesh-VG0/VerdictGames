import {isPublicContentAllowed} from '../../src/lib/utils/public-safety.mjs';
import {editionKey} from '../../src/lib/external/catalogue-credits.mjs';

export const scheduleKey='discovery:calendar:week:v1';
export async function weekSchedule(now, query) {
  const monday = new Date(now);
  monday.setUTCHours(0,0,0,0);
  monday.setUTCDate(monday.getUTCDate() - (monday.getUTCDay()+6)%7);
  const start=monday.getTime()/1000, end=start+28*86400;
  const rows=await query('games', 'fields name, slug, themes, summary, game_type.id, first_release_date, release_dates.date_format, release_dates.date, release_dates.status, platforms.name, cover.image_id, hypes; where first_release_date >= '+start+' & first_release_date < '+end+' & game_type = 0 & cover != null; sort first_release_date asc; limit 500;');
  const seen=new Set();
  const eligible=[];
  for (const row of rows) {
    if (!row.slug || !row.name || row.game_type?.id!==0 || !row.platforms?.length || row.themes?.includes(42)
      || !isPublicContentAllowed({title:row.name,description:row.summary}) || !/^[a-z0-9]+$/i.test(row.cover?.image_id??'')) continue;
    const date=row.first_release_date;
    if(!(date>=start && date<end) || !row.release_dates?.some(x=>x.date_format===0 && x.date===date && (x.status==null || x.status===6))) continue;
    const day=new Date(date*1000).toISOString().slice(0,10);
    const key=editionKey(row.name);
    if(!key || day.endsWith('-12-31') || seen.has(key))continue;
    seen.add(key);
    eligible.push({igdb:row.id,name:row.name,slug:row.slug,day,platforms:row.platforms.map(p=>p.name).filter(Boolean),cover:row.cover.image_id,interest:row.hypes??0});
  }
  return eligible.sort((a,b)=>a.day.localeCompare(b.day)||b.interest-a.interest).slice(0,100);
}
