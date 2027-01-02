import { compactPublicCache } from './compact-public-cache';
import { isLegacySharedSteamListing } from '../utils/steam-identity.mjs';
import { confidenceWeightedScore } from '../utils/quality';
import { eligibleGenreRow } from './genre-ranks';
import type { CataloguePage } from './explore-query';
import { REVIEWED_CARD_COLUMNS_WITH_DESC } from '../db/columns';
import { mapGameRowAt } from '../db/mappers';
import { getPublicSupabase } from '../supabase/public';
import type { GameRow } from '../supabase/types';
import { EXPLORE_GENRES, EXPLORE_MAX_PAGE, EXPLORE_PLATFORMS } from '../utils/explore-filters';
import { isPublicSafeGame } from '../utils/publicSafety';
import { hasUnavailableStatus } from '../utils/release-status';
import { SEARCH_GENRE_OPTIONS } from '../utils/search-genres.mjs';
import { savedBrowseIndex } from './public-discovery';

// Browse has its own order and cursor size. Use only the verified identity
// list and its postings, then apply Explore pagination and exact platform.
export async function savedGenrePage(genre: string, platform: string, page: number, size: number) {
  if (process.env.VERDICT_SUPABASE_DISCOVERY !== '1' || !Object.values(EXPLORE_GENRES).includes(genre) ||
      (platform && !EXPLORE_PLATFORMS.has(platform)) || !Number.isInteger(page) || page < 1 ||
      page > EXPLORE_MAX_PAGE || size !== 24) return null;

  const index = await savedBrowseIndex();
  const platforms = platform === 'Xbox Series X|S' ? [platform, 'Xbox Series S/X'] : [platform];
  const aliases = platforms.map(value => value.toLowerCase());
  const key = genre.toLowerCase();
  const allowTag = SEARCH_GENRE_OPTIONS.some(value => value === genre);
  const start = (page - 1) * size;
  const selected: { id: string; slug: string }[] = [];
  let total = 0;
  for (const offset of index.browse) {
    const row = index.rows[offset];
    const posts: (string | number)[][] = row.postings;
    if (!posts.some(([kind,value]) => kind === 'genre' && value === key)) continue;
    if (platform && !posts.some(([kind,value]) => kind === 'platform' && aliases.includes(String(value)))) continue;
    if (total >= start && selected.length < size) selected.push({ id: row.id, slug: row.slug });
    total++;
  }
  if (!selected.length || new Set(selected.map(row => row.id)).size !== selected.length) return null;

  // One RLS-protected read, no second ranking. Never return a partial or
  // changed page, or cache this alternate order as successful ranked data.
  const { data, error } = await getPublicSupabase().from('games')
    .select(REVIEWED_CARD_COLUMNS_WITH_DESC + ',is_adult,explore_primary_safe')
    .in('id', selected.map(row => row.id)).limit(size).abortSignal(AbortSignal.timeout(1500));
  if (error || !data || data.length !== selected.length) return null;
  const rows = new Map((data as unknown as (GameRow & { explore_primary_safe: boolean | null })[]).map(row => [row.id, row]));
  const items = [];
  const now = Date.now();
  for (const identity of selected) {
    const row = rows.get(identity.id);
    if (!row || row.slug !== identity.slug || row.explore_primary_safe !== true ||
        !isPublicSafeGame(row) || hasUnavailableStatus(row) ||
        (!row.genres?.includes(genre) && !(allowTag && row.tags?.includes(genre))) ||
        (platform && !platforms.some(name => row.platforms?.includes(name)))) return null;
    items.push(mapGameRowAt(row, now));
  }
  return { items, total, pageSize: size, hasMore: start + size < total };
}

type RankedGame=GameRow & {explore_primary_safe:boolean};
export type ActionProof={total:number; fresh?:RankedGame[]; selected:{id:string;slug:string;reviews:number}[]};

type Member = ActionProof['selected'][number];
type Count = Pick<GameRow,'id'|'slug'|'steam_app_id'|'review_count'>;

// The 97th identity is a fence. Never borrow from the tail, admit an
// unknown identity or accept a partial RLS result to fill a gap.
export function verifyHead(members:Member[], rows:Count[]) {
  const identities=new Map(members.map(row=>[row.id,row.slug]));
  if (!members.length || members.length>97 || identities.size!==members.length || rows.length!==members.length)
    throw Error('Incomplete Action population');
  const updated=rows.map(row=>{
    const reviews=isLegacySharedSteamListing(row.slug,row.steam_app_id)?0:(row.review_count??0);
    if(!row.id || !row.slug || identities.get(row.id)!==row.slug || !identities.delete(row.id) ||
        !Number.isSafeInteger(reviews) || reviews<0) throw Error('Invalid Action identity');
    return {id:row.id,slug:row.slug,reviews};
  });
  const order=new Intl.Collator('en-US');
  updated.sort((a,b)=>b.reviews-a.reviews || order.compare(a.slug,b.slug));
  if (members.length===97 && updated[96].id!==members[96].id)
    throw Error('Action population crossed the saved boundary');
  return updated;
}

const refreshHead=compactPublicCache((async (day:string,revision:string,slot:number,members:Member[])=>{
  if (!/^[a-f0-9]{64}$/.test(revision) || day!==new Date().toISOString().slice(0,10) ||
      slot!==Math.floor(Date.now()/1_800_000)) throw Error('Invalid Action generation');
  const {data,error}=await getPublicSupabase().from('games')
    .select('id,slug,steam_app_id,review_count').in('id',members.map(row=>row.id))
    .limit(97).abortSignal(AbortSignal.timeout(1200));
  if(error || !data)throw Error('Action review evidence unavailable');
  return verifyHead(members,data);
}).bind(null),['action-head-v1'],{revalidate:1800,tags:['public-explore','discovery-index']});

export async function savedActionProof(day:string,page:number):Promise<ActionProof|null> {
  if (!Number.isInteger(page) || page<1 || page>EXPLORE_MAX_PAGE || day!==new Date().toISOString().slice(0,10)) return null;
  const index=await savedBrowseIndex(true,'action');
  const ranks=index.genreRanks;
  if(!ranks || ranks.day!==day || !Number.isSafeInteger(ranks.total) ||
      ranks.total<1 || ranks.total>index.rows.length ||
      !Array.isArray(ranks.top) || ranks.top.length!==ranks.total) return null;
  const prefix=page<=4;
  const members=ranks.top.slice(prefix ? 0 : (page-1)*24,prefix ? 97 : page*24).map(({offset,reviews})=>{
    const row=index.rows[offset];
    return {id:row?.id,slug:row?.slug,reviews};
  });

  const start=prefix ? (page-1)*24 : 0;
  const selected=members.slice(start,start+24);
  if(members.some(r=>!r.id || !r.slug || !Number.isSafeInteger(r.reviews)) ||
      new Set(members.map(r=>r.id)).size!==members.length)return null;
  const proof={total:ranks.total,selected};
  const cards=index.actionCards;
  const age=cards && Date.now()-cards.startedAt;
  // Cap reuse at the existing 30-minute page lifetime. No stale fallback.
  if(prefix && selected.length && cards && typeof age==='number' && age>=0 && age<1_800_000 &&
     Array.isArray(cards.cards) && cards.cards.length===Math.min(96,ranks.total)){
    const wanted=new Set(selected.map(row=>row.id));
    const fresh=cards.cards.filter(row=>wanted.has(row.id));
    if(fresh.length!==selected.length)return null;
    return {...proof,fresh:fresh as unknown as RankedGame[]};
  }
  // The complete order lasts six hours, but cards expire after thirty minutes.
  // Recheck the leading cohort together so review updates cannot invalidate
  // every subsequent read, or move a card between two independently sorted pages.
  if(prefix && selected.length && index.revision && (!cards || (typeof age==='number' && age>=1_800_000))){
    const current=await refreshHead(day,index.revision,Math.floor(Date.now()/1_800_000),members);
    return {...proof,selected:current.slice(start,start+24)};
  }
  return proof;
}

export async function hydrateActionRanking(day:string,{selected,total,fresh}:ActionProof,signal:AbortSignal):Promise<CataloguePage|null>{
  if(!selected.length)return {rows:[],count:total,fetchedAt:new Date().toISOString()};
  const ids=selected.map(row=>row.id);
  const {data,error}=fresh ? {data:fresh,error:null} : await getPublicSupabase().from('games')
    .select(REVIEWED_CARD_COLUMNS_WITH_DESC+',is_adult,explore_primary_safe')
    .in('id',ids).limit(24).abortSignal(signal);
  if(error || data?.length!==selected.length)return null;
  const byId=new Map((data as unknown as (GameRow & { explore_primary_safe:boolean })[]).map(g=>[g.id,g]));
  const rows:CataloguePage['rows']=[];
  for(const expected of selected){
    const {reviews}=expected;
    const game=byId.get(expected.id);
    if (!game || game.is_adult!==false || game.slug!==expected.slug || !eligibleGenreRow(game,day) || !isPublicSafeGame(game) ||
        !game.genres?.includes('Action') || (isLegacySharedSteamListing(game.slug,game.steam_app_id)?0:(game.review_count??0))!==reviews)return null;
    const previous=rows.at(-1);
    if(previous && ((previous.review_count??0)<reviews ||
        ((previous.review_count??0)===reviews && previous.slug.localeCompare(game.slug,'en-US')>=0)))return null;
    rows.push({...game,review_count:reviews,ranking_score:confidenceWeightedScore(game),rank:null});
  }
  return {rows,count:total,fetchedAt:new Date().toISOString()};
}
