import {computeProviderVerdict,validSteamReviewCounts} from '../../src/lib/utils/scoring.ts';
import {isLegacySharedSteamListing} from '../../src/lib/utils/steam-identity.mjs';

export function observationIssues(g,at) {
  const issues=[];
  const now=Date.parse(at);
  if (!Number.isFinite(now)) throw Error('Missing audit time');
  const day=at.slice(0,10);
  const status=String(g.release_status || '').toLowerCase().replace(/[_-]/g,' ');
  const released=['released','full release'].includes(status);
  const past=g.release_date && g.release_date<day;
  if (released && g.release_date>day) issues.push('future-released');
  if (past && ['announced','upcoming','tba'].includes(status)) issues.push('elapsed-target');
  if (released && (g.tags||[]).some(x=>/^early[ _-]access$/i.test(x))) issues.push('historical-ea-tag');
  if (g.is_provisional && g.verdict_score>0) issues.push('provisional-score');
  if (!g.developer || /^unknown$/i.test(g.developer)) issues.push('missing-developer');
  if (!g.publisher) issues.push('missing-publisher');
  if (g.developer && g.developer===g.publisher) issues.push('same-company-review');
  for (const key of ['platforms','genres','cover_image','header_image','tags']) if (!g[key]?.length) issues.push('missing-'+key);
  if (g.current_players>0 && !(Date.parse(g.players_updated_at)<=now && Date.parse(g.players_updated_at)>=now-86400000)) issues.push('stale-player-observation');
  if (g.score_source==='steam') {
    if (!g.steam_app_id || isLegacySharedSteamListing(g.slug,g.steam_app_id)) issues.push('steam-identity-review');
    else if (!validSteamReviewCounts(g.steam_positive_count,g.steam_total_count)) issues.push('invalid-steam-evidence');
    else if (g.review_count!==g.steam_total_count) issues.push('steam-denominator-conflict');
    else if (g.manual_score==null && !g.is_provisional) {
      const expected=computeProviderVerdict({steamPositiveCount:g.steam_positive_count,steamTotalCount:g.steam_total_count,
        rawgRating:null,rawgCount:null,igdbRating:g.igdb_rating,metacritic:g.rawg_metacritic});
      if (expected.verdictScore!==g.verdict_score) issues.push('score-replay-review');
      if (g.confidence==null || Math.abs(expected.confidence-g.confidence)>0.00001) issues.push('confidence-replay-review');
    }
  }
  return issues;
}

export function catalogueIssues(games,at) {
  const ids=new Set(), claims=new Map(), buckets=new Map();
  const add=(key,id)=>{if(!buckets.has(key)) buckets.set(key,new Set()); buckets.get(key).add(id)};
  for(const g of games){
    if(!g.id || ids.has(g.id) || g.is_adult) throw Error('Invalid public snapshot');
    ids.add(g.id);
    for(const issue of observationIssues(g,at)) add(issue,g.id);
    for(const provider of ['steam_app_id','rawg_id','igdb_id']){
      if (!(g[provider]>0)) { add('unmapped-'+provider,g.id);continue; }
      const key=provider+':'+g[provider];
      if (claims.has(key)) {
        add('shared-'+provider,claims.get(key));
        add('shared-'+provider,g.id);
      } else claims.set(key,g.id);
    }
  }
  return Object.fromEntries([...buckets].map(([key,set])=>[key,[...set].sort()]));
}
