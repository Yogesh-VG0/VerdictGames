import { protectIgdbMilestones } from '../../src/lib/external/catalogue-observation.mjs';
import { igdbEssentialRecord } from '../../src/lib/external/igdb-record.mjs';
import { preferExistingCover, reviewedHeroArtwork, selectLandscapeArtwork } from '../../src/lib/utils/artwork-policy.mjs';
import { runCatalogueWrite } from './guarded-catalogue-write.mjs';
const fields='id,name,slug,summary,storyline,first_release_date,release_dates.date,release_dates.date_format.format,release_dates.status.name,updated_at,url,game_type,game_status.status,cover.image_id,screenshots.image_id,screenshots.width,screenshots.height,artworks.image_id,artworks.width,artworks.height,artworks.alpha_channel,artworks.animated,artworks.image_type.name,genres.name,themes.name,platforms.name,websites.url,involved_companies.company.name,involved_companies.developer,involved_companies.publisher,aggregated_rating';
const nintendoPlatformIds = { switch: 130, switch2: 508 };
const discoveryFields = () => fields + (process.env.VERDICT_CALENDAR_EVENTS === 'igdb-v1'
  ? ',release_dates.platform.name,release_dates.release_region.region' : '');
export async function readIgdbDiscovery(query) {
  const start=Math.floor(Date.now()/1000),end=start+3*366*86400;
  const games=await query('games','fields '+fields+'; where game_type = 0 & cover != null & first_release_date > '+start+' & first_release_date < '+end+'; sort hypes desc; limit 40;');
  if(!Array.isArray(games)||!games.length) throw new Error('Independent IGDB discovery unavailable; no successful progress claimed');
  return games;
}

// Two scheduled storefront opportunities a day. Use one bounded query per
// opportunity and alternate the direction on each sweep of the UTC windows.
const windows = [[-6,-1],[1,8],[-13,-6],[8,22],[-21,-13],[22,46],[-29,-21]];
// Recover a missed release only on an upcoming-only sweep. Read identifiers
// from completed runs, never re-use their metadata or publication authority.
export async function missedStorefrontRelease(sql,turn) {
  const day=Math.floor(turn/4);
  if (!Number.isSafeInteger(turn) || turn<0 || turn%4!==3 || windows[day%windows.length][0]<=0) return null;
  const rows=await sql.begin('read only',async tx=>{
    await tx`SET LOCAL statement_timeout='1200ms'`;
    await tx`SET LOCAL lock_timeout='200ms'`;
    return tx`WITH recent AS MATERIALIZED (
      SELECT metadata#>'{qualified_identity,record}' AS item
      FROM public.scheduler_runs
      WHERE job_name='refresh-upcoming-snapshot' AND status='success'
        AND finished_at BETWEEN now()-interval '30 days' AND now()
        AND metadata#>>'{identity_attempt,lane}'='igdb-storefront'
        AND metadata#>>'{qualified_identity,state}'='qualified-private-proposal'
        AND NOT (metadata ? 'storefront_reservation')
      ORDER BY started_at DESC LIMIT 32
    )
    SELECT DISTINCT item->>'igdb_id' AS igdb, item->>'steam_app_id' AS steam, item->>'slug' AS slug
    FROM recent WHERE item->>'release_status'='released'
      AND NOT EXISTS (SELECT FROM public.games g WHERE g.slug=item->>'slug')
      AND NOT EXISTS (SELECT FROM catalogue_mutation.slug_owner o WHERE o.slug=item->>'slug')
      AND NOT EXISTS (SELECT FROM public.game_sources s WHERE
        (s.source_name='igdb' AND s.source_game_id=item->>'igdb_id') OR
        (s.source_name='steam' AND s.source_game_id=item->>'steam_app_id'))
    ORDER BY igdb,steam,slug`;
  });
  const valid=rows.filter(r=>[r.igdb,r.steam].every(id=>/^[1-9]\d{0,9}$/.test(id) && Number(id)<=2147483647)
    && /^[a-z0-9-]{1,100}$/.test(r.slug) && !rows.some(x=>x!==r && (x.igdb===r.igdb || x.steam===r.steam || x.slug===r.slug)));
  // Advance once per eligible sweep. Indexing by calendar day alone would
  // starve four out of seven candidates in a stable seven-item backlog.
  const cycle=Math.floor(day/windows.length);
  const index=cycle*windows.filter(([from])=>from>0).length+
    windows.slice(0,day%windows.length).filter(([from])=>from>0).length;
  return valid.length ? valid[index%valid.length] : null;
}

export async function readIgdbStorefrontCohort(query, now, turn = Math.floor(now / 21600000), ids = null, retry = null) {
  if (!Number.isSafeInteger(now) || now <= 0 || !Number.isSafeInteger(turn) || turn < 0)
    throw new Error('Invalid IGDB discovery time');
  if (ids !== null) {
    if (!Array.isArray(ids) || ids.length !== 8 || new Set(ids).size !== 8 || ids.some(id => !Number.isSafeInteger(id) || id < 1))
      throw new Error('Invalid Calendar review cohort');
    const games = await query('games', `fields ${discoveryFields()},external_games.uid,external_games.external_game_source.name;
      where game_type = 0 & cover != null & websites != null & id = (${ids.join(',')}); limit 8;`);
    if (!Array.isArray(games) || new Set(games.map(g => g?.id)).size !== games.length || games.some(g => !ids.includes(g?.id)))
      throw new Error('Invalid Calendar review response');
    return games;
  }
  const sweep = Math.floor(turn / 4);
  const recent = turn % 4 === 1;
  const [from,to] = recent ? [-1,1] : windows[sweep % windows.length];
  const day = Math.floor(now / 86400000);
  const direction = retry || recent || Math.floor(sweep / windows.length) % 2 ? 'asc' : 'desc';
  if (retry && (from<=0 || turn%4!==3 || !/^[1-9]\d{0,9}$/.test(retry.igdb) || Number(retry.igdb)>2147483647))
    throw Error('Invalid storefront retry');
  const range = `first_release_date >= ${(day+from)*86400} & first_release_date < ${(day+to)*86400}`;
  const games = await query('games', `fields ${discoveryFields()},external_games.uid,external_games.external_game_source.name;
    where game_type = 0 & cover != null & ${retry ? `((${range}) | id = ${retry.igdb})` : range} & websites != null;
    sort first_release_date ${direction}; limit 40;`);
  if (!Array.isArray(games) || games.length > 40) throw new Error('Independent storefront discovery returned invalid evidence');
  return games;
}

export async function readNintendoDiscoveryCohort(query, now, rotation) {
  const second = Math.floor(now / 1000);
  if (!Number.isSafeInteger(second) || second <= 0 || !Number.isSafeInteger(rotation) || rotation < 0) {
    throw new Error('Invalid Nintendo discovery window');
  }
  const first = second - 14 * 86400;
  const last = second + 90 * 86400;
  const scope = rotation % 2 === 0 ? 'slug = "metroid-ravenous"' :
    `platforms = (${nintendoPlatformIds.switch},${nintendoPlatformIds.switch2}) & websites != null & first_release_date > ${first} & first_release_date < ${last}`;
  const offset = rotation % 2 === 0 ? 0 : Math.floor(rotation / 2) % 4 * 40;
  const result = await query('games', `fields ${discoveryFields()}; where game_type = 0 & cover != null & ${scope};
    sort first_release_date asc; limit 40; offset ${offset};`);
  if (!Array.isArray(result) || result.length > 40) throw new Error('Invalid Nintendo discovery cohort');
  return result;
}

export async function upsertIgdbEssential(sql,game,{allowCreate=false}={}) {
  const record=igdbEssentialRecord(game);if(!record) return {created:0,updated:0,skipped:1};
  return runCatalogueWrite(sql,'igdb-essential',async (tx, register)=>{
    const matches=await tx`SELECT g.*,g.updated_at::text AS write_revision FROM public.games g WHERE g.igdb_id=${record.igdb_id}
      OR g.id IN (SELECT game_id FROM public.game_sources WHERE source_name='igdb' AND source_game_id=${String(record.igdb_id)})
      OR (${record.steam_app_id}::bigint IS NOT NULL AND g.steam_app_id=${record.steam_app_id}) LIMIT 3 FOR UPDATE OF g`;
    if(matches.length>1) throw new Error('Ambiguous provider identity; manual catalogue review required');
    let gameId;let created=0;
    if(matches.length) {
      const existing=matches[0];
      if(existing.igdb_id&&existing.igdb_id!==record.igdb_id) throw new Error('Conflicting IGDB identity; existing mapping preserved');
      const cover=preferExistingCover(existing.cover_image,record.cover_image)?existing.cover_image:record.cover_image||existing.cover_image;
      if(existing.steam_app_id && record.steam_app_id && existing.steam_app_id!==record.steam_app_id)
        return {created:0,updated:0,skipped:1};
      const lifecycle=protectIgdbMilestones(existing,record,game);
      const update={igdb_id:record.igdb_id,igdb_url:record.igdb_url,igdb_summary:record.igdb_summary||existing.igdb_summary,
        igdb_rating:record.igdb_rating??existing.igdb_rating,
        steam_app_id:existing.steam_app_id||record.steam_app_id,steam_url:existing.steam_url||record.steam_url,
        platforms:[...new Set([...(existing.platforms||[]),...record.platforms])],
        genres:existing.genres?.length?existing.genres:record.genres,
        developer:existing.developer||record.developer,publisher:existing.publisher||record.publisher,
        description:!existing.description||existing.description===existing.igdb_summary?record.description||existing.description:existing.description,
        ...lifecycle,
        cover_image:cover,media_source:cover===existing.cover_image?existing.media_source:record.media_source,
        header_image:selectLandscapeArtwork({
          igdb:game, cover:existing.cover_image, existing:existing.header_image, steamAppId:existing.steam_app_id,
          reviewed:reviewedHeroArtwork({ slug:existing.slug, igdbId:game.id, rawgId:existing.rawg_id, steamAppId:existing.steam_app_id }),
        }) || existing.header_image,
        screenshots:existing.screenshots?.length?existing.screenshots:record.screenshots,
        last_enriched_at:record.last_enriched_at,enrichment_sources:[...new Set([...(existing.enrichment_sources||[]),'igdb'])]};
      // Preserve identifiers, scores/reviews/interest, editorials and manual choices.
      register([existing.id],[existing.write_revision, update, game]);
      await tx`UPDATE public.games SET ${tx(update)} WHERE id=${existing.id}`;
      gameId=existing.id;
    } else {
      if(!allowCreate||record.release_status!=='upcoming'||!record.cover_image||record.description.length<20
        ||!record.platforms.length||!record.genres.length) return {created:0,updated:0,skipped:1};
      const inserted=await tx`INSERT INTO public.games ${tx({...record,rawg_id:null,monetization:"Unknown",is_free:null,score:0,verdict_score:0,confidence:0,
        review_count:0,verdict_label:'COMING SOON',is_provisional:true,pros:[],cons:[],featured:false,trending:false,score_source:'pending'})}
        ON CONFLICT(slug) DO NOTHING RETURNING id`;
      if(!inserted.length) return {created:0,updated:0,skipped:1};
      gameId=inserted[0].id;created=1;
    }
    const mapping=await tx`INSERT INTO public.game_sources(game_id,source_name,source_game_id,source_url,raw_data)
      VALUES(${gameId},'igdb',${String(record.igdb_id)},${record.igdb_url},${tx.json(game)})
      ON CONFLICT(source_name,source_game_id) DO UPDATE SET source_url=excluded.source_url,raw_data=excluded.raw_data
      WHERE public.game_sources.game_id=excluded.game_id RETURNING game_id`;
    if(mapping.length!==1) throw new Error('Concurrent provider identity conflict; transaction rolled back');
    return {created,updated:created?0:1,skipped:0};
  });
}

export async function refreshIgdbCatalogue(sql,query,{limit=80}={}) {
  const upcoming=await readIgdbDiscovery(query);
  const known=await sql`SELECT igdb_id FROM public.games WHERE igdb_id IS NOT NULL AND
    (last_enriched_at IS NULL OR last_enriched_at<now()-interval '24 hours') ORDER BY last_enriched_at NULLS FIRST,id LIMIT 40`;
  let refreshed=[];
  if(known.length) {
    await new Promise(resolve=>setTimeout(resolve,300));
    refreshed=await query('games','fields '+fields+'; where id = ('+known.map(row=>row.igdb_id).filter(Number.isSafeInteger).join(',')+'); limit 40;');
    if(!Array.isArray(refreshed)) throw new Error('IGDB essential metadata refresh failed');
  }
  const unique=new Map([...upcoming,...refreshed].map(game=>[game.id,game]));
  const totals={created:0,updated:0,skipped:0,scanned:unique.size,provider:'igdb',rawgAvailable:false};
  for(const game of [...unique.values()].slice(0,limit)) {
    const result=await upsertIgdbEssential(sql,game,{allowCreate:true});
    for(const key of ['created','updated','skipped']) totals[key]+=result[key];
  }
  return totals;
}
