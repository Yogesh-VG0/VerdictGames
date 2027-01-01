import totals from './reviewed-ranking-counts.mjs';
import pending from './ranking-holds.mjs';
// The displayed Verdict score is immutable. Only the position is estimated.
const count = v => Number.isSafeInteger(v) && v>0 ? v : 0;
export function ratingEvidence(g) {
  if (g.steam_app_id) return count(g.steam_total_count);
  const saved=totals.get(g.slug);
  const match=saved && saved[0]===g.igdb_id && !g.steam_app_id;
  const users = Math.max(count(g.igdb_rating_count ?? (match ? saved[1] : null)),count(g.rawg_ratings_count),count(g.review_count));
  const critics = Math.max(count(g.critic_source_count),count(g.igdb_critic_count ?? (match ? saved[2] : null)));
  return users + 25 * Math.min(critics,100);
}
export function evidenceRank(g) {
  const n=ratingEvidence(g);
  if(!n || !(g.verdict_score>0 && g.verdict_score<=100))return 0;
  return 75 + (g.verdict_score-75)*n/(n+(g.steam_app_id ? 20000 : 2000));
}
export function byEvidence(a,b){
  return evidenceRank(b)-evidenceRank(a)||ratingEvidence(b)-ratingEvidence(a)||a.id.localeCompare(b.id);
}
export function ancillary(g) {
  return Boolean(g.version_parent || /^(?:mod|bundle|dlc|expansion|pack|standalone mod|companion app|software|tool)$/i.test(g.game_type?.type??'') ||
    (g.tags??[]).some(t=>/^(?:utilities|software training|video production|design & illustration|wallpaper)$/i.test(t)));
}

// Calibrate different score distributions in the complete eligible cohort.
// Ties share the midpoint percentile. Small samples stay near the prior.
export function rankCohortScores(games) {
 const result=new Map();
 for(const steam of [true,false]){
  const group=games.filter(g=>Boolean(g.steam_app_id)===steam).sort((a,b)=>evidenceRank(a)-evidenceRank(b));
  for(let i=0,j;i<group.length;i=j){
    j=i+1;
    while(j<group.length && evidenceRank(group[j])===evidenceRank(group[i])) j++;
    const percentile=(i+j)/(2*group.length);
    for(let k=i;k<j;k++){
      const g=group[k];
      result.set(g.id,100*percentile);
    }
  }
 }
 return result;
}

export function editionKey(title){
  return title.replace(/[™®]/g,'').normalize('NFKD').toLowerCase()
    .replace(/\s*[:–-]?\s*\b(?:(?:digital |game of the year |ultimate |gold |special |deluxe |complete |definitive |enhanced |standard |anniversary |legendary )+edition|remastered|remaster|goty)\s*$/i,'')
    .replace(/[^\p{L}\p{N}]/gu,'');
}
export function uniqueEditions(rows){
 const editions=new Map();
 for(const game of rows){
   const key=editionKey(game.title);
   const current=editions.get(key);
   if(!current || ratingEvidence(game)>ratingEvidence(current)) editions.set(key,game);
 }
 return [...editions.values()];
}

// Rank a complete, visibility-checked population before filtering or paging.
export function rankedEvidenceRows(games) {
  const eligible = uniqueEditions(games.filter(g =>
    !ancillary(g) && ratingEvidence(g)>0 && evidenceRank(g)>0 &&
    !(pending.has(g.slug) && pending.get(g.slug)===(g.igdb_id ?? null))));
  const pools = new Map();
  for(const g of eligible.sort(byEvidence)) {
    const pool=g.steam_app_id?'s'+g.steam_app_id:g.igdb_id?'i'+g.igdb_id:g.id;
    if(!pools.has(pool)) pools.set(pool,g);
  }
  const rows=[...pools.values()];
  const percentile=rankCohortScores(rows);
  return rows.sort((a,b)=>percentile.get(b.id)-percentile.get(a.id)||byEvidence(a,b));
}
