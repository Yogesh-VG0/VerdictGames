import { withdrawnCatalogueFallback } from '@/lib/catalogue-withdrawal-fallback';
import { compactPublicCache } from './compact-public-cache';
import { REVIEWED_CARD_COLUMNS_WITH_DESC } from "@/lib/db/columns";
import { mapGameRowAt } from "@/lib/db/mappers";
import { normalizePlatforms } from "@/lib/utils/platform";
import { getPublicSupabase, hasPublicSupabaseEnv } from "@/lib/supabase/public";
import type { GameRow } from "@/lib/supabase/types";
import type { Game } from "@/lib/types";
import { hasUsableCardImage } from "@/lib/utils/mediaReadiness";
import { dedupePublicCanonicalRows } from "@/lib/utils/publicCanonical";
import { isPublicSafeGame } from "@/lib/utils/publicSafety";
import { hasUnreleasedStatus } from "@/lib/utils/release-status";
import { confidenceWeightedScore, isQualityGame } from "@/lib/utils/quality";
import { normalizeTitle } from "@/lib/utils/slugify";
import { createBudgetedPublicRead, currentHomepageSignal, homepageSignal } from "@/lib/services/homepage-budget";
import {bonus,relatedSignals,type Signal} from './discovery-snapshots';
import type { RelatedGameTarget } from "@/lib/services/game-detail";
import { RelatedDependencyError, relatedDatabaseError, type RelatedCandidateSource } from "@/lib/services/related-errors";
import { isRelatedGameplayTag, relatedDeveloperFor } from "@/lib/utils/related-gameplay";

export const RELATED_GAMES_REVALIDATE_SECONDS = 300;
export const RELATED_GAMES_API_CACHE_CONTROL = `s-maxage=${RELATED_GAMES_REVALIDATE_SECONDS}, stale-while-revalidate=300`;

const SELECT_COLUMNS = `${REVIEWED_CARD_COLUMNS_WITH_DESC},franchise`;
const LOW_SIGNAL_TAGS = new Set([
  "singleplayer",
  "multiplayer",
  "steamachievements",
  "steamcloud",
  "fullcontrollersupport",
  "onlinemultiplayer",
  "localmultiplayer",
  "splitscreen",
  "onlinecoop",
  "localcoop",
  "coop",
  "cooperative",
  "pvp",
  "mmo",
  "massivelymultiplayer",
  "earlyaccess",
  "partialcontrollersupport",
  "steamtradingcards",
  "steamworkshop",
]);
const COOPERATIVE_TAGS = new Set(['coop', 'cooperative', 'onlinecoop', 'localcoop', 'splitscreencoop']);


type RelatedCandidateBucket = {
  row: GameRow;
  sources: Set<RelatedCandidateSource>;
};

const MAX_RELATED_RESULTS = 12;

function clampLimit(limit: number): number {
  if (!Number.isFinite(limit)) return 4;
  return Math.min(Math.max(Math.trunc(limit), 1), MAX_RELATED_RESULTS);
}

function normalizeSignal(value: string | null | undefined): string {
  return normalizeTitle(value ?? "");
}

function uniqueStrings(values: Array<string | null | undefined>): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  for (const value of values) {
    const trimmed = value?.trim();
    if (!trimmed) continue;
    const key = normalizeSignal(trimmed);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
  }

  return result;
}

function pickSignalTags(tags: string[], genres: string[]): string[] {
  const genreKeys = new Set(genres.map((genre) => normalizeSignal(genre)));

  const matching = uniqueStrings(tags).filter((tag) => {
    const key = normalizeSignal(tag);
    return key.length > 0 && !LOW_SIGNAL_TAGS.has(key) && !genreKeys.has(key);
  });
  return matching.sort((a, b) => Number(isRelatedGameplayTag(b)) - Number(isRelatedGameplayTag(a)));
}

function signalKeys(values: string[]) {
  const keys = new Set<string>();
  for (const value of values) {
    const key = normalizeSignal(value);
    if (key) keys.add(key);
  }
  return keys;
}

function targetSignals(target: RelatedGameTarget) {
  const genres = [...signalKeys(target.genres)];
  const tags = pickSignalTags(target.tags, target.genres).slice(0, 4).map(normalizeSignal);
  return {
    genres, tags, gameplay: tags.filter(isRelatedGameplayTag),
    platforms: [...signalKeys(target.platforms)],
    coop: isCoopFocused(signalKeys(target.tags)),
  };
}

function sharedKeys(left: string[], right: Set<string>) {
  let count = 0;
  for (const key of left) if (right.has(key)) count++;
  return count;
}

function isCoopFocused(keys: Set<string>) {
  if (keys.has('singleplayer')) return false;
  for (const tag of COOPERATIVE_TAGS) if (keys.has(tag)) return true;
  return false;
}

function getReleaseAffinityScore(targetReleaseDate: string | undefined, candidateReleaseDate: string | null | undefined): number {
  if (!targetReleaseDate || !candidateReleaseDate) return 0;

  const targetMs = new Date(targetReleaseDate).getTime();
  const candidateMs = new Date(candidateReleaseDate).getTime();
  if (!Number.isFinite(targetMs) || !Number.isFinite(candidateMs)) return 0;

  const diffDays = Math.abs(targetMs - candidateMs) / 86400000;
  if (diffDays <= 365) return 12;
  if (diffDays <= 365 * 3) return 8;
  if (diffDays <= 365 * 7) return 4;
  return 0;
}

function isSameValue(left: string | null | undefined, right: string | null | undefined): boolean {
  const a = normalizeSignal(left);
  const b = normalizeSignal(right);
  return Boolean(a && b && a === b);
}

function isEligibleCandidate(target: RelatedGameTarget, row: GameRow, today: string): boolean {
  if (row.id === target.id) return false;
  if (normalizeSignal(row.title) === normalizeSignal(target.title)) return false;
  if (!isPublicSafeGame(row) || !hasUsableCardImage(row)) return false;
  if (row.is_provisional || row.verdict_label === "COMING SOON" || hasUnreleasedStatus(row)) return false;
  if (row.release_date && row.release_date > today) return false;
  return true;
}

function candidateSignals(row: GameRow) {
  const genres = signalKeys(row.genres ?? []);
  const tags = signalKeys(row.tags ?? []);
  const coop = isCoopFocused(tags);
  // Exclude all genre duplicates before reuse. No target-specific mutations.
  for (const key of tags) {
    if (genres.has(key) || LOW_SIGNAL_TAGS.has(key)) tags.delete(key);
  }
  return { genres, tags, coop, platforms: signalKeys((row.platforms ?? []).map(String)) };
}

function scoreCandidate(target: RelatedGameTarget, candidate: RelatedCandidateBucket, signals: ReturnType<typeof targetSignals>,
  { genres: candidateGenres, tags: candidateTags, coop, platforms: candidatePlatforms }: ReturnType<typeof candidateSignals>): number {
  const row = candidate.row;
  const sharedTags = sharedKeys(signals.tags, candidateTags);

  let score = 0;

  if (candidate.sources.has("franchise") || isSameValue(target.franchise, row.franchise)) {
    score += 130;
  }

  if (candidate.sources.has("developer") || isSameValue(target.developer, row.developer)) {
    score += sharedKeys(signals.genres, candidateGenres) || sharedTags ? 64 : 28;
  }

  if (isSameValue(target.publisher, row.publisher)) {
    score += 20;
  }

  if (candidate.sources.has("genre")) {
    score += 24;
  }

  if (candidate.sources.has("tag")) {
    score += 12;
  }

  // Distinguish third-person open worlds from unrelated broad Action titles.
  if (signals.tags.includes('openworld') && signals.tags.includes('thirdperson') &&
      candidateTags.has('openworld') && candidateTags.has('thirdperson')) score += 55;
  const genreScore = (candidateGenres.has(signals.genres[0]) ? 40 : 0)
    + (candidateGenres.has(signals.genres[1]) ? 24 : 0)
    + (candidateGenres.has(signals.genres[2]) ? 14 : 0);
  score += genreScore;
  if (genreScore && signals.coop && coop) score += 36;
  score += Math.min(sharedTags, 4) * 18;
  score += Math.min(sharedKeys(signals.gameplay, candidateTags), 3) * 26;
  score += Math.min(sharedKeys(signals.platforms, candidatePlatforms), 2) * 6;
  score += getReleaseAffinityScore(target.releaseDate, row.release_date);
  score += Math.min((row.confidence ?? 0) * 24, 24);
  score += Math.min(confidenceWeightedScore(row) / 4, 28);
  score += Math.min(Math.log10((row.review_count ?? 0) + 1) * 6, 16);
  score += Math.min(Math.log10((row.current_players ?? 0) + 1) * 4, 10);

  return score;
}

type CandidateSelection = {
  source: RelatedCandidateSource;
  exact?: { column: "franchise" | "developer"; value: string };
  contains?: { column: "genres" | "tags"; value: string };
  limit: number;
  providerIds?: number[];
  requiredTags?: string[];
  releasedBy?: string;
};

async function fetchCandidateSelection(args: CandidateSelection): Promise<GameRow[]> {
  if (!hasPublicSupabaseEnv()) {
    throw new RelatedDependencyError("database-unavailable");
  }

  let query = getPublicSupabase()
    .from("games")
    .select(SELECT_COLUMNS)
    .not("cover_image", "is", null)
    .neq("cover_image", "");
  if (args.requiredTags) query=query.order('review_count',{ascending:false,nullsFirst:false});
  query=query
    .order("verdict_score", { ascending: false, nullsFirst: false })
    .order("confidence", { ascending: false, nullsFirst: false })
    .order("score", { ascending: false })
    .order("updated_at", { ascending: false })
    .order("id", { ascending: true });

  if (args.requiredTags) query=query.contains('tags',args.requiredTags);
  if (args.providerIds) query = query.in('igdb_id',args.providerIds);
  if (args.exact) query = query.eq(args.exact.column, args.exact.value);
  if (args.contains) query = query.contains(args.contains.column, [args.contains.value]);
  if (args.releasedBy) query = query.lte("release_date", args.releasedBy);

  const overall = currentHomepageSignal();
  // A cold tag containment read can outlast the short exact-match budget.
  // The caller still bounds the entire queue. Do not retry or drop a tag.
  const transport = AbortSignal.timeout(args.source === "tag" ? 3500 : 2200);
  const { data, error } = await Promise.resolve(query.limit(args.limit + 1).abortSignal(homepageSignal(transport)))
    .catch(error => { throw relatedDatabaseError(error, transport, overall); }) as unknown as { data: GameRow[] | null; error: unknown };
  if (error) throw relatedDatabaseError(error, transport, overall);
  if (!Array.isArray(data)) throw new RelatedDependencyError("database-unavailable");
  return data;
}

const coalesceCandidateSelection = createBudgetedPublicRead<GameRow[]>();

function candidateSelections(game: RelatedGameTarget, today: string) {
  const targetGenres = uniqueStrings(game.genres).slice(0, 3);
  const targetTags = pickSignalTags(game.tags, game.genres).slice(0, 3);
  const queries: CandidateSelection[] = [];

  if (game.franchise?.trim()) {
    queries.push({
      source: "franchise",
      exact: { column: "franchise", value: game.franchise.trim() },
      limit: 16,
    });
  }

  if (game.developer?.trim()) {
    queries.push({
      source: "developer",
      exact: { column: "developer", value: game.developer.trim() },
      limit: 16,
    });
  }

  targetGenres.slice(0, 2).forEach((genre) => {
    queries.push({
      source: "genre",
      contains: { column: "genres", value: genre },
      limit: 24,
    });
  });

  targetTags.forEach((tag) => {
    // Player capacity alone links unrelated genres and can force a long scan.
    // Keep it in scoring and preserve tag discovery for games without genres.
    if (targetGenres.length && /^\d+players?$/.test(normalizeSignal(tag))) return;
    queries.push({
      source: "tag",
      contains: { column: "tags", value: tag },
      limit: 18,
    });
  });

  if (targetGenres[0]) {
    queries.push({
      source: "fallback",
      contains: { column: "genres", value: targetGenres[0] },
      limit: 40,
      releasedBy: today,
    });
  }

  return queries;
}

async function fetchCandidateRows(game: RelatedGameTarget, today: string, source?:Signal, strict=false): Promise<RelatedCandidateBucket[]> {
  if (!hasPublicSupabaseEnv()) throw new RelatedDependencyError("database-unavailable");
  const queries = candidateSelections(game, today);
  if(strict){
    const tags=mechanics(game.tags,game.title);
    const required: string[][]=[];
    if(tags.has('fps')&&tags.has('multiplayer')&&tags.has('pvp'))required.push(['Multiplayer','FPS','Free to Play'],['Multiplayer','FPS','PvP']);
    else if(tags.has('openworld')&&(tags.has('thirdperson')||tags.has('sandbox')))required.push(['Open World','Third Person','FPS'],['Open World','Third Person','Sandbox'],['Open World','Third-Person Shooter']);
    else if(tags.has('2d'))required.push(['2D','Difficult','Exploration'],['2D','Hack and Slash']);
    else if(tags.has('hackandslash'))required.push(['Hack and Slash','Difficult','2D'],['Hack and Slash','Roguelike']);
    else if(tags.has('offroad'))required.push(['Offroad'],['Open World','Driving']);
    // Replace broad tag reads rather than expanding the request fan-out.
    for(const q of queries)if(q.source==='tag'&&required.length){
      q.requiredTags=required.shift();
      q.limit=26;
      delete q.contains;
    }
  }
  const providerIds=[...new Set(source?.similar.filter(x=>Number.isSafeInteger(x)&&x>0)??[])];
  if(providerIds.length)queries.unshift({source:'igdb',providerIds,limit:providerIds.length});
  const groups: Array<{ source: RelatedCandidateSource; rows: GameRow[] }> = [];
  const firstGenre = queries.find(q => q.source === "genre");
  const fallback = queries.find(q => q.source === "fallback");
  // Start the first tag as soon as a slot opens after the initial pair.
  // Keep the original indices for deterministic source precedence.
  const order = queries.map((_, i) => i);
  const tag = queries.findIndex(q => q.source === "tag");
  if (tag > 2) order.splice(2, 0, ...order.splice(tag, 1));
  let cursor = 0;
  let stopped = false;

  // Keep two reads in flight without making a fast selection wait for the
  // slowest member of its pair. Merge in selection order, never arrival order.
  async function worker() {
    while (!stopped && cursor < queries.length) {
      const index = order[cursor++];
      const selection = queries[index];
      if (selection === fallback) continue;
      const read = (query: CandidateSelection) =>
        coalesceCandidateSelection(JSON.stringify(query), async () => {
          const started = performance.now();
          try {
            return await fetchCandidateSelection(query);
          } catch (error) {
            // Record only the predicate family, never tag values or provider text.
            if (!(error instanceof RelatedDependencyError)) throw error;
            throw new RelatedDependencyError(error.reason, query.source, Math.round(performance.now() - started));
          }
        });
      const take = (rows: GameRow[], limit: number) =>
        (game.isPreview ? rows : rows.filter(row => row.id !== game.id)).slice(0, limit);
      try {
        // Observe same-turn peer failures before opening another transport.
        if (index >= 2) {
          await Promise.resolve();
          if (stopped) return;
        }
        currentHomepageSignal()?.throwIfAborted();
        if (selection === firstGenre && fallback) {
          // Same predicate and order except for the release cutoff. A short
          // read is exhaustive. For a full window, prove the released prefix
          // is complete after self exclusion or ask Postgres for it exactly.
          const rows = await read({ ...selection, limit: fallback.limit });
          groups[index] = { source: selection.source, rows: take(rows, selection.limit) };
          let released = take(rows.filter(row => row.release_date && row.release_date <= today), fallback.limit);
          if (rows.length > fallback.limit && released.length < fallback.limit) {
            if (stopped) return;
            currentHomepageSignal()?.throwIfAborted();
            released = take(await read(fallback), fallback.limit);
          }
          groups[queries.indexOf(fallback)] = { source: fallback.source, rows: released };
        } else {
          groups[index] = { source: selection.source, rows: take(await read(selection), selection.limit) };
        }
      } catch (error) {
        stopped = true;
        throw error;
      }
    }
  }
  await Promise.all([worker(), worker()]);
  return mergeCandidateGroups(groups);
}

function mergeCandidateGroups(groups: Array<{ source: RelatedCandidateSource; rows: GameRow[] }>) {
  const byId = new Map<string, RelatedCandidateBucket>();

  for (const group of groups) {
    for (const row of group.rows) {
      const existing = byId.get(row.id);
      if (existing) {
        existing.sources.add(group.source);
        continue;
      }

      byId.set(row.id, {
        row,
        sources: new Set<RelatedCandidateSource>([group.source]),
      });
    }
  }

  const mergedRows = Array.from(byId.values()).map((candidate) => candidate.row);
  const dedupedRows = dedupePublicCanonicalRows(mergedRows);
  const dedupedIds = new Set(dedupedRows.map((row) => row.id));

  return Array.from(byId.values()).filter((candidate) => dedupedIds.has(candidate.row.id));
}

type RelatedRankings = { all: Game[]; quality: Game[] };

// A snapshot has a single observation clock. Reuse row projections only inside
// that build, never between requests, snapshots or rows with the same ID.
function memoizeRow<T>(project: (row: GameRow) => T) {
  const cache = new Map<GameRow, T>();
  return (row: GameRow): T => {
    const hit = cache.get(row);
    if (hit !== undefined) return hit;
    const value = project(row);
    cache.set(row, value);
    return value;
  };
}

function rankCandidates(game: RelatedGameTarget, buckets: RelatedCandidateBucket[], now: number, today: string,
  projectSignals = candidateSignals, projectCard = mapGameRowAt, bonuses = new Map<string,number>(), poolSize = MAX_RELATED_RESULTS): RelatedRankings {
  const signals = targetSignals(game);
  const eligible = buckets.filter(candidate => isEligibleCandidate(game, candidate.row, today))
    .map(candidate => ({ row: candidate.row, score: scoreCandidate(game, candidate, signals, projectSignals(candidate.row)) + (bonuses.get(candidate.row.id) ?? 0) }))
    .sort((left, right) => {
      const scoreDiff = right.score - left.score;
      if (scoreDiff !== 0) return scoreDiff;

      const rightVerdict = right.row.verdict_score ?? right.row.score ?? 0;
      const leftVerdict = left.row.verdict_score ?? left.row.score ?? 0;
      if (rightVerdict !== leftVerdict) return rightVerdict - leftVerdict;

      const rightReviews = right.row.review_count ?? 0;
      const leftReviews = left.row.review_count ?? 0;
      if (rightReviews !== leftReviews) return rightReviews - leftReviews;

      return (right.row.current_players ?? 0) - (left.row.current_players ?? 0) || left.row.id.localeCompare(right.row.id);
    });
  // Avoid mapping overlapping pools twice and stop testing quality once
  // both the maximum API limit and the offline recommendation pool are met.
  const all: Game[] = [], quality: Game[] = [];
  for (const { row } of eligible) {
    const qualifies = isQualityGame(row, "generic");
    if (!qualifies && all.length >= poolSize) continue;
    const card = projectCard(row, now);
    if (all.length < poolSize) all.push(card);
    if (qualifies) quality.push(card);
    if (quality.length === poolSize) break;
  }
  return { all, quality };
}

async function fetchRelatedRankings(game: RelatedGameTarget): Promise<RelatedRankings> {
  const now = Date.now();
  const today = new Date(now).toISOString().slice(0, 10);
  const candidates = await fetchCandidateRows(game,today);
  const signals = await relatedSignals([game.id,...candidates.map(x=>x.row.id)]);
  const scores=new Map<string,number>();
  const target=signals.get(game.id);
  if(target)for(const [key,value] of signals)if(value.source_id)scores.set(key,bonus(target,value,value.source_id));
  const rankings = rankCandidates(game, candidates, now, today, candidateSignals, mapGameRowAt, scores, 24);
  // Every supported limit selects quality when it is full. Keep the same
  // cache shape and key so existing entries and rollback readers still work.
  // Offline consumers of rankCandidates retain both pools.
  return rankings.quality.length >= MAX_RELATED_RESULTS
    ? { all: [], quality: rankings.quality }
    : rankings;
}

/** Build live-equivalent pools from a certified snapshot. Treat cards as read-only
 * because overlapping pools in this result share mapped card objects. */
export function precomputeRelatedRankings(rows: GameRow[], now: number, requested?: ReadonlySet<string>, scores?: (target:GameRow, candidates: GameRow[])=>Map<string,number>) {
  const today = new Date(now).toISOString().slice(0, 10);
  const desc = (a: number | null, b: number | null, missing: number) => (b ?? missing) - (a ?? missing);
  const ranked = rows.filter(row => row.cover_image).sort((a, b) =>
    desc(a.verdict_score, b.verdict_score, -Infinity) || desc(a.confidence, b.confidence, -Infinity) ||
    desc(a.score, b.score, Infinity) || (b.updated_at ?? "\uffff").localeCompare(a.updated_at ?? "\uffff") ||
    a.id.localeCompare(b.id));
  const buckets = new Map<string, GameRow[]>();
  function append(key: string, row: GameRow, limit: number) {
    const bucket = buckets.get(key) ?? [];
    if (bucket.length < limit + 1) bucket.push(row);
    buckets.set(key, bucket);
  }
  for (const row of ranked) {
    if (row.franchise) append("franchise:" + row.franchise, row, 16);
    if (row.developer) append("developer:" + row.developer, row, 16);
    for (const genre of new Set(row.genres ?? [])) {
      append("genre:" + genre, row, 24);
      if (row.release_date && row.release_date <= today) append("fallback:" + genre, row, 40);
    }
    for (const tag of new Set(row.tags ?? [])) append("tag:" + tag, row, 18);
  }
  const targets = requested ? rows.filter(row => requested.has(row.id)) : rows;
  const projectSignals = memoizeRow(candidateSignals);
  const projectCard = memoizeRow(row => mapGameRowAt(row, now));
  return targets.map(row => {
    const game: RelatedGameTarget = {
      id: row.id, slug: row.slug, title: row.title, genres: row.genres, tags: row.tags,
      platforms: normalizePlatforms(row.platforms as string[]), developer: relatedDeveloperFor(row), publisher: row.publisher,
      franchise: row.franchise ?? undefined, releaseDate: row.release_date ?? "",
    };
    const groups = candidateSelections(game, today).map(selection => ({
      source: selection.source,
      rows: (buckets.get(selection.source + ":" + (selection.exact?.value ?? selection.contains?.value)) ?? [])
        .filter(candidate => candidate.id !== game.id).slice(0, selection.limit),
    }));
    const pool = mergeCandidateGroups(groups);
    return [row.id, rankCandidates(game, pool, now, today, projectSignals, projectCard,
      scores?.(row,pool.map(x=>x.row)))] as const;
  });
}

export function precomputeRelatedGames(rows: GameRow[], now: number) {
  return precomputeRelatedRankings(rows, now).map(([id, rankings]) =>
    [id, (rankings.quality.length >= 4 ? rankings.quality : rankings.all).slice(0, 4).map(game => game.id)] as const);
}

// Similar Games requires evidence beyond genre, shared publisher or popularity.
// Scores below 32 are deliberately left empty. Never pad with the broad pool.
const gameplayWeights: Record<string,number> = {
  roguelike:54, rogue:54, metroidvania:54, offroad:52, heroshooter:52,
  racing:34, driving:30, fps:20, competitive:16, tactical:14, hackandslash:25,
  difficult:8, '2d':10, thirdperson:14, openworld:18, sandbox:13, stealth:15,
  teambased:20, pvp:12, multiplayer:4, exploration:8, sideview:10, simulation:12,
  deckbuilding:48, basebuilding:42, survival:21, citybuilder:48, crafting:15,
  soulslike:49, towerdefense:48, visualnovel:44, rhythm:45, turnbasedcombat:36,
};
function mechanics(tags:string[],title:string) {
  const result=signalKeys(tags);
  if(result.has('roguelite')||result.has('actionroguelike'))result.add('roguelike');
  if(result.has('thirdpersonshooter'))result.add('thirdperson');
  if(result.has('firstpersonshooter'))result.add('fps');
  if(/\boff[ -]?road\b/i.test(title))result.add('offroad');
  return result;
}
export function similarityScore(game:RelatedGameTarget,row:GameRow,a?:Signal,b?:Signal) {
  const x=mechanics([...game.tags,...game.genres],game.title);
  const y=mechanics([...(row.tags??[]),...(row.genres??[])],row.title);
  const shared=(k:string)=>x.has(k)&&y.has(k);
  let matching=0;
  for(const tag of x)if(y.has(tag))matching+=gameplayWeights[tag]??0;
  if(shared('openworld')&&shared('thirdperson'))matching+=38;
  if(shared('fps')&&shared('multiplayer')&&shared('freetoplay'))matching+=48;
  if(shared('fps')&&shared('pvp'))matching+=32;
  if(shared('fps')&&shared('multiplayer')&&shared('shooter'))matching+=19;
  if(shared('platformer')&&shared('2d'))matching+=24;
  if(shared('racing')&&shared('openworld'))matching+=20;
  const id=row.igdb_id??0;
  const own=a??{themes:[],modes:[],similar:[],interest:0,source_id:game.providerId??undefined};
  const peer=b??{themes:[],modes:[],similar:[],interest:0};
  const metadata=bonus(own,peer,id);
  if(!matching && metadata<90)return 0;
  if(shared('fps')&&shared('multiplayer')&&shared('freetoplay')&&shared('firstperson'))matching+=70;
  if(x.has('2d')&&x.has('platformer')&&metadata<90&&!shared('platformer'))return 0;
  if(x.has('hackandslash')&&x.has('difficult')&&shared('hackandslash')&&shared('difficult')&&
    (y.has('roguelike')||y.has('2d')))matching+=74;
  if(x.has('multiplayer')&&x.has('fps')&&x.has('pvp')){
    if(!y.has('fps')||!y.has('shooter')||!(y.has('multiplayer')||b?.modes.includes('Multiplayer')))return 0;
    if(metadata<90&&!shared('pvp')&&!shared('freetoplay')&&!shared('competitive'))return 0;
  }
  if(x.has('openworld')&&(x.has('thirdperson')||x.has('sandbox'))){
    if(!y.has('openworld')&&!b?.themes.includes('Open world'))return 0;
    if(!y.has('action')&&!y.has('shooter'))return 0;
    if(x.has('thirdperson')&&(!y.has('thirdperson')||y.has('strategy')||y.has('survival')||y.has('sports')))return 0;
    if(x.has('firstperson')&&y.has('storyrich')&&y.has('singleplayer'))matching+=29;
    if(x.has('thirdperson')&&!(y.has('sandbox')||y.has('thirdpersonshooter')||y.has('firstperson')||y.has('driving')))return 0;
    if(metadata<90&&b?.themes.length&&!b.themes.includes('Open world')&&!y.has('sandbox'))return 0;
    if(shared('firstperson')&&shared('thirdperson'))matching+=24;
    if(!y.has('sandbox')&&!y.has('thirdpersonshooter')&&!y.has('fps')&&!y.has('driving')&&metadata<90)return 0;
    if(y.has('sandbox')||y.has('thirdpersonshooter'))matching+=32;
    if(y.has('thirdperson')&&y.has('fps'))matching+=36;
  }
  if(metadata<90){
    if(x.has('hackandslash')&&!x.has('openworld')&&(!shared('hackandslash')||!shared('difficult')))return 0;
    if(x.has('platformer')&&x.has('2d')&&(!y.has('platformer')||!shared('difficult')))return 0;
    if(x.has('offroad')&&!y.has('offroad')&&!y.has('driving')&&!y.has('openworld'))return 0;
    if(x.has('2d')&&x.has('platformer')&&!y.has('2d')&&!y.has('metroidvania'))return 0;
    if(x.has('fps')&&x.has('pvp')&&!shared('multiplayer'))return 0;
    if(x.has('openworld')&&x.has('thirdperson')&&!shared('openworld'))return 0;
    if(x.has('racing')&&!y.has('racing')&&!y.has('offroad'))return 0;
  }
  const score=matching+metadata;
  if(score<32)return 0;
  if(metadata<90&&x.has('2d')&&x.has('platformer')&&score<45)return 0;
  if(metadata<90&&x.has('hackandslash')&&x.has('difficult')&&score<60)return 0;
  const genres=game.genres.filter(g=>row.genres?.includes(g)).length;
  return score+Math.min(5,genres)/10+Math.min(8,Math.log10(1+Math.max(0,row.review_count??0)))/100;
}

async function fetchSimilar(game:RelatedGameTarget) {
  const now=Date.now(),today=new Date(now).toISOString().slice(0,10);
  const saved=(await relatedSignals([game.id])).get(game.id);
  const source=saved?.source_id===game.providerId?saved:undefined;
  const candidates=await fetchCandidateRows(game,today,source,true);
  const signals=await relatedSignals(candidates.map(c=>c.row.id));
  return candidates.map(c=>c.row).filter(row=>isEligibleCandidate(game,row,today))
    .map(row=>{
      const saved=signals.get(row.id);
      const peer=saved?.source_id===row.igdb_id?saved:undefined;
      return {row,peer,score:similarityScore(game,row,source,peer)};
    })
    .filter(x=>x.score>0)
    .sort((a,b)=>b.score-a.score||a.row.id.localeCompare(b.row.id))
    .slice(0,24).map(({row,peer})=>{
      const card=mapGameRowAt(row,now);
      return {...card,franchise:card.franchise||peer?.series?.[0]};
    });
}
const readSimilar=compactPublicCache(fetchSimilar,['specific-similar-v1'],
  {revalidate:RELATED_GAMES_REVALIDATE_SECONDS},createBudgetedPublicRead<Game[]>(32));

const readCachedRelatedRankings = compactPublicCache(
  fetchRelatedRankings,
  ["related-games-v9"],
  { revalidate: RELATED_GAMES_REVALIDATE_SECONDS },
  createBudgetedPublicRead<RelatedRankings>(32),
);

export async function getRelatedGamesForGame(game: RelatedGameTarget, limit = 4, expandForSeries = false): Promise<Game[]> {
  if(expandForSeries)return (await readSimilar(game)).filter(item=>!withdrawnCatalogueFallback('/game/'+item.slug));
  const safeLimit = clampLimit(limit);
  // Ranking inputs invalidate previously scored lists for the same identity
  // after the shorter tracked target refresh has observed their update.
  const rankings = await readCachedRelatedRankings(game);
  const visible = (item: Game) => !withdrawnCatalogueFallback('/game/' + item.slug);
  const quality = rankings.quality.filter(visible);
  return (quality.length >= safeLimit ? quality : rankings.all.filter(visible)).slice(0, safeLimit);
}
