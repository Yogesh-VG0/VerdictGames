import { hasUnavailableStatus, hasUnreleasedStatus } from '../utils/release-status';
import { hasDisputedSteamEdition } from '../utils/steam-identity.mjs';
import { visibleCatalogueGame } from '../catalogue-withdrawal-fallback';
import { dedupePublicCanonicalRows } from '../utils/publicCanonical';

type Candidate = {
  id:string; slug:string; title?:string; release_date?:string|null; release_status?:string|null;
  developer:string|null; publisher:string|null; genres?:string[]|null; review_count?:number|null;
  explore_primary_safe?:boolean|null; steam_app_id?:number|null; confidence?:number|null;
  verdict_score?:number|null; score?:number|null;
};

export function eligibleGenreRow(row:Candidate,day:string) {
  return row.explore_primary_safe === true && row.title && row.release_date && row.release_date<=day &&
    !hasUnavailableStatus(row) && !hasUnreleasedStatus(row) && visibleCatalogueGame(row) &&
    !hasDisputedSteamEdition(row.slug,row.steam_app_id,row.id) &&
    !/(?:^|[^a-z0-9_])(?:demo(?: version)?\s*|collector['?]s bundle)$/i.test(row.title);
}

// Store offsets, never another copy of cards. Use only exact catalogue genres.
// Browse postings also include tags, so their order cannot certify a genre page.
export function genreRanks(games:Candidate[],rows:{id:string}[],day:string) {
  const offsets=new Map(rows.map((row,i)=>[row.id,i]));
  const eligible=games.filter(row=>row.genres?.includes('Action') && offsets.has(row.id) && eligibleGenreRow(row,day)).map(row=>({
    id:row.id,slug:row.slug,developer:row.developer??'',publisher:row.publisher??'',
    title:row.title!,release_date:row.release_date!,steam_app_id:row.steam_app_id??null,
    score:row.score??0,verdict_score:row.verdict_score??null,confidence:row.confidence??0,
    review_count:row.review_count??0,franchise:null,current_players:null,
  }));
  const order = new Intl.Collator('en-US');
  const ranked=dedupePublicCanonicalRows(eligible,{observedNow:Date.parse(day)})
    .sort((a,b)=>b.review_count-a.review_count || order.compare(a.slug,b.slug));
  // Only the broad default query has been qualified. Keep one order for
  // all pages so switching to page four never changes the population.
  return {day,total:ranked.length,top:ranked.map(row=>({
    offset:offsets.get(row.id)!,reviews:row.review_count
  }))};
}
