import { igdbRoleNames, editionKey } from './catalogue-credits.mjs';
import { isPublicContentAllowed } from '../utils/public-safety.mjs';
import { reviewedHeroArtwork, selectLandscapeArtwork } from '../utils/artwork-policy.mjs';
// Essential metadata only. Provider ratings/hypes are never relabeled as RAWG
// interest, Steam reviews or a computed Verdict Score.
const genres={'Role-playing (RPG)':'RPG',Platform:'Platformer',Simulator:'Simulation',Sport:'Sports',
  'Real Time Strategy (RTS)':'Strategy','Turn-based strategy (TBS)':'Strategy',"Hack and slash/Beat 'em up":'Action'};
// Keep older hardware distinct. A historical platform never implies a
// current-generation port, backwards compatibility or store availability.
const historical=['PlayStation','PlayStation 2','PlayStation 3','PlayStation Portable','PlayStation Vita',
  'Xbox','Xbox 360','Nintendo 64','Nintendo GameCube','Wii','Wii U','Nintendo DS','Nintendo 3DS',
  'Nintendo Entertainment System','Super Nintendo Entertainment System','Game Boy','Game Boy Color',
  'Game Boy Advance','Sega Saturn','Dreamcast','Sega Mega Drive/Genesis'];
const platforms={...Object.fromEntries(historical.map(name=>[name,name])),'PC (Microsoft Windows)':'PC',PC:'PC','PlayStation 5':'PlayStation 5','PlayStation 4':'PlayStation 4',
  'Xbox Series X|S':'Xbox Series X|S','Xbox One':'Xbox One','Nintendo Switch':'Nintendo Switch',
  'Nintendo Switch 2':'Nintendo Switch 2',Android:'Android',iOS:'iOS',Mac:'macOS',Linux:'Linux'};
// Only direct port relationships on this verified base game count. A
// similarly named standalone entry, remake or remaster is never a port.
export function igdbPlatforms(game) {
  const hardware = Array.isArray(game?.platforms) ? [...game.platforms] : [];
  if (Array.isArray(game?.ports)) {
    for (const port of game.ports) {
      if (!Number.isSafeInteger(port?.id) || port.id <= 0 || port.id === game.id ||
          port.game_type !== 11 || !Array.isArray(port.platforms) ||
          !editionKey(port.name) || editionKey(port.name) !== editionKey(game.name)) continue;
      hardware.push(...port.platforms);
    }
  }
  return [...new Set(hardware.map(item=>Object.hasOwn(platforms,item?.name)?platforms[item.name]:null).filter(Boolean))];
}

const image=id=>typeof id==='string'&&/^[a-zA-Z0-9_]{1,128}$/.test(id)?'https://images.igdb.com/igdb/image/upload/t_cover_big_2x/'+id+'.jpg':'';
// Reuse explicit provider lifecycle evidence in both ingestion paths. Unknown
// status must not erase a reviewed catalogue correction or become "released"
// merely because an estimated date has passed.
export function igdbVerifiedReleaseFields(game, now=new Date(), currentStatus) {
  const record=igdbEssentialRecord(game,now);
  if(!record || !['released','early_access','cancelled','delisted'].includes(record.release_status))return {};
  const current=String(currentStatus||'').toLowerCase().replace(/[-_]/g,' ');
  if(['cancelled','canceled'].includes(current) || ['released','full release'].includes(current) && record.release_status!=='released')return {};
  return {release_status:record.release_status,
    ...(typeof record.release_date==='string'?{release_date:record.release_date}:{})};
}
export function igdbEssentialRecord(game,now=new Date()) {
  if(!Number.isSafeInteger(game?.id)||game.id<=0||typeof game.name!=='string'||!game.name.trim()
    ||typeof game.slug!=='string'||game.slug.length>200||!/^[a-z0-9]+(?:-+[a-z0-9]+)*$/.test(game.slug)) return null;
  if(['themes','platforms','genres','websites','screenshots','artworks','release_dates','involved_companies'].some(key=>game[key]!=null&&(
      !Array.isArray(game[key])||game[key].some(item=>!item||typeof item!=='object'||Array.isArray(item))))
    ||['summary','storyline'].some(key=>game[key]!=null&&typeof game[key]!=='string')) return null;
  if(game.game_type!=null&&game.game_type!==0&&game.game_type?.id!==0) return null;
  const description=(game.storyline||game.summary||'').slice(0,8000);
  const tags=(game.themes||[]).map(item=>item.name).filter(value=>typeof value==='string');
  if(!isPublicContentAllowed({ title: game.name, tags, description })
    ||/\b(season pass|expansion pass|soundtrack|artbook|starter pack|bonus content|cosmetic pack)\b/i.test(game.name)) return null;
  const cover=image(game.cover?.image_id);
  const release=Number.isFinite(game.first_release_date)?new Date(game.first_release_date*1000):null;
  const rawReleaseDate=release&&Number.isFinite(release.getTime())?release.toISOString().slice(0,10):null;
  // IGDB first_release_date can encode a year/quarter/month placeholder.
  // Store a day only when a matching release has day-level precision.
  const normalized=value=>String(value||'').toLowerCase().replace(/[-_]/g,' ').trim();
  const day=now.toISOString().slice(0,10);
  const exactDates=(game.release_dates||[]).flatMap(item=>{
    if(!Number.isFinite(item?.date)||item?.date_format?.format!=='YYYYMMDD')return [];
    const date=new Date(item.date*1000);if(!Number.isFinite(date.getTime()))return [];
    return [{epoch:item.date,date:date.toISOString().slice(0,10),status:normalized(item.status?.name)}];
  });
  const fullDates=exactDates.filter(item=>item.status==='full release').sort((a,b)=>a.date.localeCompare(b.date));
  const pastFull=fullDates.find(item=>item.date<=day);
  const firstExact=exactDates.find(item=>item.epoch===game.first_release_date);
  const status=normalized(game.game_status?.status);
  // A game can omit current game_status while providing explicit platform
  // Full Release records. First-playable/Early Access dates alone prove neither.
  const releaseStatus=status==='early access'?'early_access':status==='cancelled'||status==='canceled'?'cancelled'
    :status==='delisted'?'delisted':status==='released'||!status&&pastFull?'released'
    :(fullDates[0]?.date||rawReleaseDate||'')>day?'upcoming':null;
  // Preserve a known full-release date when refreshing an already released
  // title whose only newly supplied date describes Early Access or a future port.
  const releaseDate=releaseStatus==='released'
    ?pastFull?.date||(firstExact&&firstExact.status!=='early access'&&firstExact.date<=day?firstExact.date:null)
    :releaseStatus==='early_access'
    ?exactDates.filter(item=>item.status==='early access'&&item.epoch>0&&item.epoch*1000<=now.getTime())
      .sort((a,b)=>a.epoch-b.epoch)[0]?.date||null
    :fullDates[0]?.date||(firstExact&&(firstExact.status!=='early access'||firstExact.date>day||status==='early access')?rawReleaseDate:null);
  let steamId=null;
  for(const site of game.websites||[]) {
    try {const url=new URL(site.url);const match=url.pathname.match(/^\/app\/([0-9]+)(?:\/|$)/);
      if(url.protocol==='https:'&&url.hostname==='store.steampowered.com'&&match) {
        const id=Number(match[1]);
        if(!Number.isSafeInteger(id)||id<1||id>2147483647||(steamId && steamId!==id)) return null;
        steamId=id;
      }
    } catch { /* Identity is never guessed from names or arbitrary hosts. */ }
  }
  const screenshots=(game.screenshots||[]).map(item=>image(item.image_id).replace('t_cover_big_2x','t_screenshot_big')).filter(Boolean).slice(0,8);
  const header = selectLandscapeArtwork({ igdb: game, cover, reviewed: reviewedHeroArtwork({ slug: game.slug, igdbId: game.id }) });
  return {slug:game.slug,title:game.name.trim().slice(0,300),cover_image:cover,header_image:header,screenshots,
    platforms:igdbPlatforms(game),
    genres:[...new Set((game.genres||[]).map(item=>Object.hasOwn(genres,item.name)?genres[item.name]:item.name).filter(value=>typeof value==='string'&&value.trim()))],
    tags,developer:[...igdbRoleNames(game,'developer').values()].join(', '),
    publisher:[...igdbRoleNames(game,'publisher').values()].join(', '),
    release_date:releaseDate,release_status:releaseStatus,description,
    igdb_id:game.id,igdb_url:'https://www.igdb.com/games/'+game.slug,igdb_summary:description,
    igdb_rating:Number.isFinite(game.aggregated_rating)?Math.round(game.aggregated_rating):null,
    steam_app_id:steamId,steam_url:steamId?'https://store.steampowered.com/app/'+steamId:null,
    last_enriched_at:now.toISOString(),enrichment_sources:['igdb'],media_source:cover?'igdb':null};
}
