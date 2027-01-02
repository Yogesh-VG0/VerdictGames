import { playtimeBatch } from './playtime-observations.mjs';
import {ratingObservation} from './rating-observations.mjs';
import {storefrontAdmissionConfig,storefrontSlotLimit} from './storefront-admission-config.mjs';
import {isHeld} from './steam-intake-policy.mjs';
import {igdbEssentialRecord} from '../../src/lib/external/igdb-record.mjs';
import {isPublicContentAllowed} from '../../src/lib/utils/public-safety.mjs';
import {slugify} from '../../src/lib/utils/slug-format.mjs';
import {discoveryFields} from './igdb-fallback.mjs';
import {prepareIgdbStorefrontIdentity,pickNintendoCandidate,prepareNintendoDiscoveryIdentity} from './qualified-discovery-identity.mjs';
import {hasOptionalMaintenanceFetchCapacity as room} from './maintenance-provider-budget.mjs';
import {isInfrastructureDbError} from './scheduler-logger.mjs';

// Only classify a conflict after the same Steam app is established.
// This is a hold reason, never evidence for a merge or accepting a match.
export function appConflictReason(name, existingTitles) {
  const roman=['','i','ii','iii','iv','v','vi','vii','viii','ix','x','xi','xii'];
  const key=value=>value.normalize('NFKC').toLowerCase()
    .replace(/\s*\((?:19|20)\d{2}\)\s*$/, '')
    .replace(/[^\p{L}\p{N}]+/gu,' ').trim().split(' ')
    .map(token=>roman.indexOf(token)>0?roman.indexOf(token):token).join(' ');
  if (!name || !existingTitles?.length) return;
  const incoming=key(name);
  for (const current of existingTitles) {
    if (!current) continue;
    const saved=key(current);
    if (incoming && saved && (incoming===saved || incoming.startsWith(saved+' ') || saved.startsWith(incoming+' ')))
      return 'steam-title-variant-review';
  }
  return 'duplicate-or-claimed';
}

export const intakeLimit = storefrontSlotLimit;

function steamId(game) {
  return Number(game.websites?.map(w=>w.url?.match(/^https:\/\/store\.steampowered\.com\/app\/(\d+)(?:\/|$)/)?.[1]).find(Boolean)) || null;
}

export function rankIntake(games,rawg,ranks,now) {
  const added = new Map(rawg.map(g=>[slugify(g.name??''),Number(g.added)||0]));
  const chart = new Map(ranks.map((g,i)=>[g.appid,100-i]));
  const unique = new Map(games.map(g=>[g.id,g]));
  return [...unique.values()].filter(g=>g.id>0 && !g.parent_game && !g.version_parent && g.name && g.first_release_date>now-90*86400 &&
      isPublicContentAllowed({title:g.name,description:g.summary??'',tags:(g.themes??[]).map(t=>t.name)}))
    .map(game=>{
      const slug=slugify(game.name),app=steamId(game);
      const score=Math.log1p(game.total_rating_count||0)+Math.log1p(game.hypes||0)+
        Math.log1p(added.get(slug)||0)+Math.log1p(chart.get(app)||0);
      return {game,slug,app,score,released:game.first_release_date<=now};
    }).sort((a,b)=>b.score-a.score || a.game.id-b.game.id);
}

// No catalogue write here. Only official cross-checked storefront identities
// may subsequently pass the same origin, withdrawal, reservation and readback gates.
export async function popularIntake(sql,slot,query,steamJson,rawg,attempts) {
  const now=Math.floor(Date.now()/1000);
  const fields=discoveryFields()+',version_parent,parent_game,total_rating_count,hypes,external_games.uid,external_games.external_game_source.name';
  const read=(where,sort,limit)=>query('games',`fields ${fields}; where game_type = 0 & ${where}; sort ${sort} desc; limit ${limit};`);
  if(!room('https://api.igdb.com',4)) throw Error('No intake allowance');
  const recent=await read(`first_release_date > ${now-90*86400} & first_release_date <= ${now}`,'total_rating_count',150);
  const fresh=await read(`first_release_date > ${now-3*86400} & first_release_date <= ${now}`,'hypes',50);
  const next=await read(`first_release_date > ${now} & first_release_date < ${now+180*86400} & hypes >= 10`,'hypes',50);
  let chart=[];
  if(room('https://api.steampowered.com',2)) {
    try { chart=(await steamJson(new URL('https://api.steampowered.com/ISteamChartsService/GetMostPlayedGames/v1/'))).response.ranks.slice(0,100); }
    catch { attempts.push({reason:'charts-unavailable'}); }
  }
  // Calendar IDs are leads only. Reload provider evidence and submit them
  // through the same admission checks, quotas and retry rules as all candidates.
  const pool=[...recent,...fresh,...next];
  let expansion,additionalStoreCheck;
  const extra=[],pending=[];
  if(room('https://api.igdb.com',2)){
    try {
      const [feed]=await sql`select payload from public.gx_cache where feed_key='discovery:calendar:week:v1'
        and fetched_at between now()-interval '48 hours' and now()`;
      const calendar=calendarCandidates(feed?.payload,pool);
      let window,methods;
      if(storefrontAdmissionConfig(process.env.VERDICT_STOREFRONT_ADMISSION)?.expansion){
        try{
          methods=await import('./expansion-intake.mjs');
          window=await methods.readIntakeWindow(sql,slot);
          if(!window)attempts.push({reason:'expansion-capacity'});
        }catch(error){
          if(isInfrastructureDbError(error))throw error;
          attempts.push({reason:'expansion-pin-or-window'});
        }
      }
      const hints=window?.hints.filter(h=>!calendar.includes(h.game)&&!pool.some(g=>g.id===h.game))??[];
      const ids=[...calendar,...hints.map(h=>h.game)];
      if(ids.length){
        // One shared provider batch. Keep the existing calendar reservation.
        const rows=hints.length?await query('games',`fields ${fields},cover.width,cover.height;
          where game_type = 0 & id = (${ids.join(',')}); sort hypes desc; limit ${ids.length};`):
          await read('id = ('+ids.join(',')+')','hypes',ids.length);
        pool.push(...rows.filter(g=>calendar.includes(g.id)));
        if(hints.length){
          extra.push(...rows.filter(g=>hints.some(h=>h.game===g.id)));
          const leads=methods.prepareLeads({hints},extra,pool,new Date(now*1000));
          attempts.push(...leads.held);
          pending.push(...leads.pending);
          additionalStoreCheck=methods.steamEvidenceAllowed;
        }
      }
      if(window)expansion={generation:window.generation,next:window.next,total:window.total,capacity:window.capacity};
    } catch(error){
      if(isInfrastructureDbError(error))throw error;
      attempts.push({reason:'calendar-candidates-unavailable'});
    }
  }
  const ranked=rankIntake(pool,rawg,chart,now);
  const released=ranked.filter(({game,released})=>{
    if(!released) return false;
    const record=igdbEssentialRecord(game,new Date(now*1000));
    return record?.release_status==='released' && record.release_date &&
      Date.parse(record.release_date)>=(now-90*86400)*1000;
  });
  const candidates=[...ranked,...pending].map(({game,slug,app})=>({id:game.id,slug,app}));
  const rows=await sql.begin('read only',async tx=>{
    await tx.unsafe("SET LOCAL lock_timeout='250ms'; SET LOCAL statement_timeout='1400ms'").simple();
    return tx`WITH pool AS (SELECT * FROM jsonb_to_recordset(${tx.json(candidates)}::jsonb) AS t(id int,slug text,app int))
      SELECT p.id, ARRAY(SELECT g.title FROM public.games g WHERE g.steam_app_id=p.app AND p.app>0 LIMIT 10) AS app_titles,
        EXISTS(SELECT FROM public.games g WHERE g.igdb_id=p.id AND g.is_adult IS FALSE AND
        NOT EXISTS(SELECT FROM catalogue_mutation.scoped_withdrawal w WHERE w.game_id=g.id)
        AND public.explore_public_content_allowed(g.tags,g.genres,g.description,g.title)) AS present,
        EXISTS(SELECT FROM public.games g WHERE g.slug=p.slug OR g.steam_app_id=p.app OR g.igdb_id=p.id)
        OR EXISTS(SELECT FROM catalogue_mutation.slug_owner o WHERE o.slug=p.slug) AS claimed
      FROM pool p`;
  });
  const [history]=await sql`SELECT array_agg(DISTINCT (a->>'providerId')::int) AS recent
    FROM public.scheduler_runs r CROSS JOIN LATERAL jsonb_array_elements(r.metadata->'identity_attempts') a
    WHERE r.job_name='refresh-upcoming-snapshot' AND r.started_at>now()-interval '23 hours'
    AND a->>'reason' IN ('steam-identity','steam-early-access','company-evidence','release-date-conflict',
      'source-identity-or-ownership','official-store-or-identity-unverified') AND a->>'providerId' ~ '^[0-9]{1,9}$'`;
  const retry=new Set(history?.recent??[]);
  const status=new Map(rows.map(r=>[r.id,r]));
  const top=released.filter(({slug,app})=>ranked.filter(r=>r.slug===slug || (app&&r.app===app)).length===1).slice(0,50);
  const missing=top.filter(r=>!status.get(r.game.id)?.present);
  const coverage={sample:top.length,present:top.length-missing.length,
    games:top.map(({game,slug})=>({id:game.id,slug,present:status.get(game.id)?.present===true}))};
  const qualified=[];
  const all=[...pool,...extra];
  const limit = expansion?.capacity ?? storefrontSlotLimit(slot);
  // Give the screened queue a chance before other leads consume every Steam
  // lookup. Preserve room for two ordinary discoveries when both lanes qualify.
  const initial = Math.max(0, limit - storefrontSlotLimit(slot));
  const queue=new Set([...pending.slice(0,initial),...missing,...pending.slice(initial),
    ...ranked.filter(r=>!r.released || released.includes(r))]);
  const deferExpansion = entry => {
    if (entry.expansion && !expansion.full) {
      expansion.next=entry.index;
      expansion.full=true;
    }
  };
  for(const entry of queue) {
    const {game,slug,app}=entry;
    if(qualified.length>=limit) {
      deferExpansion(entry);
      if(missing.some(r=>r.game.id===game.id)) attempts.push({slug,providerId:game.id,reason:'slot-filled'});
      continue;
    }
    if(status.get(game.id)?.present) continue;
    const attempt={slug,providerId:game.id,lane:app?'igdb-storefront':'igdb-nintendo'};
    if(entry.expansion)attempt.queue=expansion.generation;
    attempts.push(attempt);
    if(isHeld(game.id,app)){attempt.reason='owner-hold';continue;}
    const conflict=app && appConflictReason(game.name,status.get(game.id)?.app_titles);
    if(conflict){attempt.reason=conflict;continue;}
    if(retry.has(game.id)){attempt.reason='retry-after-23h';continue;}
    if(status.get(game.id)?.claimed!==false || [...ranked,...pending].filter(r=>r.slug===slug || (app && r.app===app)).length!==1){
      attempt.reason='duplicate-or-claimed';continue;
    }
    try {
      let proof;
      if(!app && !game.websites?.some(w=>w.url?.startsWith('https://www.nintendo.com/us/store/products/'))) {
        attempt.reason='no-supported-official-store';continue;
      }
      if(!app && !igdbEssentialRecord(game)?.developer){attempt.reason='no-credited-developer';continue;}
      if(app) proof=await prepareIgdbStorefrontIdentity(sql,game,{pool:all,additionalStoreCheck:entry.expansion?additionalStoreCheck:undefined,onEvidence:receipt=>{attempt.storefront=receipt;},onDeferred:why=>{attempt.reason=why;}});
      else if(process.env.CATALOGUE_HOSTED_DISCOVERY_CONSOLE_STOREFRONT==='true' && room('https://www.nintendo.com')) {
        const match=await pickNintendoCandidate(sql,[game],0);
        if(match) proof=await prepareNintendoDiscoveryIdentity(sql,game,match.url);
      }
      if(proof) qualified.push({proof,attempt});
      else {
        attempt.reason??='official-store-or-identity-unverified';
        if(attempt.reason==='provider-budget')deferExpansion(entry);
      }
    } catch(error) {
      if(isInfrastructureDbError(error)) throw error;
      attempt.reason='provider-unavailable';
    }
  }
  const times=await playtimeBatch(qualified.map(x=>x.proof.record.igdb_id),query);
  for (const item of qualified) {
    const id=item.proof.record.igdb_id;
    item.ratings=ratingObservation(all.find(g=>g.id===id),id,times);
  }
  return {coverage,qualified,...(expansion&&{expansion})};
}
export function calendarCandidates(rows,pool){
  if(!Array.isArray(rows))return [];
  const seen=new Set(pool.map(g=>g.id));
  return [...new Set(rows.map(r=>r?.igdb).filter(id=>Number.isSafeInteger(id)&&id>0&&!seen.has(id)))].slice(0,100);
}
