import { previewCredentials } from './preview-credentials';
import type { GameCardData } from '@/lib/types';
/**
 * VERDICT.GAMES — API Client
 *
 * Calls real API routes. No mock data — all data comes from Supabase.
 */

import {
  Game,
  Review,
  ReviewComment,
  User,
  UserGame,
  GameList,
  GameListSummary,
  LibraryStats,
  LibraryStatus,
  Platform,
  SearchFilters,
  PaginatedResponse,
  GXDeal,
  GXNewsItem,
  GXTopGame,
  GXFreeGame,
  GXMostLiked,
  GXCalendarMonthResponse,
  CalendarMonthResponse,
} from "./types";
import { buildCalendarApiPath, getCalendarMonthKey, resolveCalendarMonthKey } from "./utils/gx-calendar";
import { buildSearchApiPath } from "@/lib/search";

/* ═══════════════════════════════════════════════════
   INTERNAL HELPERS
   ═══════════════════════════════════════════════════ */

/** Base URL for API calls (works in both server and client). */
function getBaseUrl(): string {
  if (typeof window !== "undefined") return "";
  return process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";
}

function publicReadOptions(): RequestInit {
  return { credentials: previewCredentials(), redirect: "error" };
}

function boundedClientSignal(signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(11000);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

// Replay a transient public read once within the original deadline. Never
// replay access denials, throttling, invalid payloads or a cancelled request.
export async function readPanelResponse(url: string, options: RequestInit) {
  const first = await fetch(url, options);
  if (![502,503,504].includes(first.status) || first.headers.has('retry-after') ||
      first.headers.has('x-vercel-mitigated') || options.signal?.aborted) return first;
  await first.body?.cancel();
  await new Promise(resolve => setTimeout(resolve, 550));
  options.signal?.throwIfAborted();
  return fetch(url, options);
}

/** Typed fetch wrapper that returns parsed data or null on failure. */
async function apiFetch<T>(
  path: string,
  options?: RequestInit
): Promise<T | null> {
  try {
    const send = /^\/api\/games\/[a-z0-9-]+\/(news|achievements|system-requirements)(?:\?|$)/i.test(path)
      && !options?.method ? readPanelResponse : fetch;
    const res = await send(`${getBaseUrl()}${path}`, {
      credentials: "include",
      ...options,
      headers: {
        "Content-Type": "application/json",
        ...options?.headers,
      },
    });

    if (!res.ok) return null;

    const json = await res.json();
    if (json.success) return json.data as T;
    return null;
  } catch {
    return null;
  }
}

async function apiFetchOrThrow<T>(
  path: string,
  options?: RequestInit
): Promise<T> {
  const data = await apiFetch<T>(path, options);
  if (data === null) {
    throw new Error(`Failed to fetch ${path}`);
  }

  return data;
}

function checkedPanelItems<T>(items: T[], valid: (item: T) => boolean): T[] {
  if (!Array.isArray(items) || items.some(item => !item || !valid(item))) {
    throw new Error("Invalid game panel response");
  }
  return items;
}

const hasGameText = (value: unknown): value is string => typeof value === "string";
const isGameDetail = (game: Game) => hasGameText(game.id) && hasGameText(game.slug) && hasGameText(game.title)
  && Number.isFinite(game.score) && [game.genres, game.tags, game.platforms, game.screenshots, game.pros, game.cons]
    .every(items => Array.isArray(items) && items.every(hasGameText));

/* ═══════════════════════════════════════════════════
   GAME QUERIES
   ═══════════════════════════════════════════════════ */

/** Get the featured game for the hero banner. */
export async function getFeaturedGame(): Promise<Game | null> {
  const trending = await getTrendingGames();
  return trending.find((g) => g.featured) ?? trending[0] ?? null;
}

/** Get multiple featured games for the hero carousel. */
export async function getFeaturedGames(limit = 5): Promise<Game[]> {
  const trending = await getTrendingGames();
  // Featured games first, then fill with trending
  const featured = trending.filter((g) => g.featured);
  const nonFeatured = trending.filter((g) => !g.featured);
  return [...featured, ...nonFeatured].slice(0, limit);
}

/** Get trending games. */
export async function getTrendingGames(): Promise<Game[]> {
  return apiFetchOrThrow<Game[]>("/api/games/trending?limit=10");
}

/** Get newest releases (sorted by date desc). */
export async function getNewReleases(limit = 8): Promise<Game[]> {
  return apiFetchOrThrow<Game[]>(`/api/games/new-releases?limit=${limit}`);
}

/** Get top-rated games. */
export async function getTopRated(limit = 8): Promise<Game[]> {
  return apiFetchOrThrow<Game[]>(`/api/games/top-rated?limit=${limit}`);
}

/* ═══════════════════════════════════════════════════
   HOMEPAGE AGGREGATOR
   ═══════════════════════════════════════════════════ */

export interface HomepageData {
  hero: Game[];        // carousel candidates — distinct from trending rail
  trending: Game[];    // trending rail — pre-deduped against hero server-side
  topRated: Game[];
  newReleases: Game[];
  /** @deprecated Use getHomepageDeals for the independently loaded Deals tab. */
  deals: GXDeal[];
  recommendations: Game[];  // anonymous recommendations — bundled to avoid extra API call
}

/** Fetch all homepage sections in a single call. */
export async function getHomepageData(): Promise<HomepageData> {
  return apiFetchOrThrow<HomepageData>("/api/homepage");
}

/** Search games with filters and pagination. */
export async function searchGames(
  filters: SearchFilters,
  signal?: AbortSignal
): Promise<PaginatedResponse<Game>> {
  return apiFetchOrThrow<PaginatedResponse<Game>>(buildSearchApiPath(filters), { credentials: "omit", headers: { "X-Verdict-Public": "discovery" }, signal: boundedClientSignal(signal) });
}

/** Up to six matches for a search box. Lowercase keeps one CDN entry per term. */
export async function suggestGames(query: string, signal?: AbortSignal): Promise<Game[]> {
  return apiFetchOrThrow<Game[]>('/api/search/suggest?' + new URLSearchParams({ q: query.trim().toLowerCase() }),
    { credentials: "omit", headers: { "X-Verdict-Public": "discovery" }, signal: boundedClientSignal(signal) });
}

/** Get a single game by slug. Pass rawgId for RAWG-sourced links to avoid slug collisions. */
export async function getGameBySlug(slug: string, rawgId?: number): Promise<Game | null> {
  const params = rawgId ? `?rawgId=${rawgId}` : "";
  return apiFetch<Game>(`/api/games/${encodeURIComponent(slug)}${params}`);
}

/** A missing game is terminal. A transport or payload failure must retain the current document. */
export async function refreshGameDetail(game: Pick<Game, "id" | "slug">, rawgId?: number, signal?: AbortSignal): Promise<Game | null> {
  const params = rawgId ? `?rawgId=${rawgId}` : "";
  const response = await fetch(`${getBaseUrl()}/api/games/${encodeURIComponent(game.slug)}${params}`, {
    ...publicReadOptions(),
    signal: boundedClientSignal(signal),
  });
  if (response.status === 404 || response.status === 410) return null;
  if (!response.ok) throw new Error("Game details are temporarily unavailable");
  const body = await response.json();
  if (body?.success !== true || !body.data || !isGameDetail(body.data)
    || body.data.id !== game.id || body.data.slug !== game.slug) {
    throw new Error("Invalid game detail response");
  }
  return body.data;
}

/** Get related games for a given game slug. */
export async function getGamePanels(slug:string, signal?:AbortSignal) {
  const payload=await apiFetchOrThrow<import('@/lib/utils/game-families').Panels | Game[]>(
    '/api/games/'+encodeURIComponent(slug)+'/related?limit=12&include=family',
    {...publicReadOptions(),signal:boundedClientSignal(signal)});
  const data=Array.isArray(payload)?{similar:payload,family:[]}:payload;
  return {
    similar:checkedPanelItems(data.similar, game=>hasGameText(game.id)&&hasGameText(game.slug)&&hasGameText(game.title)
      &&Array.isArray(game.platforms)&&Array.isArray(game.genres)),
    lists:checkedPanelItems(data.lists??[], item=>hasGameText(item.slug)&&hasGameText(item.title)).slice(0,3),
    familyPending: data.familyPending === true,
    family:checkedPanelItems(data.family, item=>Number.isSafeInteger(item.id)&&hasGameText(item.name)&&hasGameText(item.kind)),
  };
}

export async function getRelatedGames(slug: string, limit = 4, signal?: AbortSignal): Promise<Game[]> {
  const params = new URLSearchParams();
  if (limit > 0) {
    params.set("limit", String(limit));
  }

  const suffix = params.toString();
  const data = await apiFetchOrThrow<Game[]>(`/api/games/${encodeURIComponent(slug)}/related${suffix ? `?${suffix}` : ""}`,
    { ...publicReadOptions(), signal: boundedClientSignal(signal) });
  return checkedPanelItems(data, game => hasGameText(game.id) && hasGameText(game.slug) && hasGameText(game.title)
    && Array.isArray(game.platforms) && Array.isArray(game.genres));
}

/** "You Might Enjoy" — recent high-quality genre-diverse picks (anonymous users). */
export async function getPersonalizedGames(limit = 12, trendingCache?: Game[]): Promise<Game[]> {
  // Use the recommendations endpoint which now has recency gates
  const recs = await getRecommendations(limit);
  if (recs.length > 0) {
    const trending = trendingCache ?? [];
    const trendingIds = new Set(trending.map((g) => g.id));
    return recs.filter((g) => !trendingIds.has(g.id)).slice(0, limit);
  }
  return recs;
}

/* ═══════════════════════════════════════════════════
   REVIEW QUERIES
   ═══════════════════════════════════════════════════ */

export type GameReviewsPage = PaginatedResponse<Review> & {
  noPublishedEditorial?: true;
  observation?: import('./services/game-detail-observations').PlayerObservation;
};

// Only an explicit absence from a successful public read suppresses editorial.
// The reviews request already has server and client deadlines. Racing it
// against a shorter timer creates an extra function call on slow connections.
export function editorialReadState(reviews: {
  isLoading: boolean;
  isError: boolean;
  data?: Pick<GameReviewsPage, "noPublishedEditorial">;
}) {
  if (reviews.isError) return "read";
  if (reviews.isLoading) return "wait";
  return reviews.data?.noPublishedEditorial === true ? "absent" : "read";
}

/** Get reviews for a specific game. */
export async function getGameReviews(
  slug: string,
  options?: { sort?: "newest" | "helpful"; page?: number; publicOnly?: boolean; signal?: AbortSignal }
): Promise<GameReviewsPage> {
  const params = new URLSearchParams();
  if (options?.sort) params.set("sort", options.sort);
  if (options?.page) params.set("page", String(options.page));

  if (options?.publicOnly) params.set("public", "1");
  const data = await apiFetchOrThrow<GameReviewsPage>(
    `/api/games/${encodeURIComponent(slug)}/reviews?${params.toString()}`,
    { signal: boundedClientSignal(options?.signal), ...(options?.publicOnly ? publicReadOptions() : {}) }
  );
  checkedPanelItems(data.items, review => hasGameText(review.id) && hasGameText(review.body)
    && hasGameText(review.username) && (!review.pros || Array.isArray(review.pros)) && (!review.cons || Array.isArray(review.cons)));
  return data;
}

/** Editorial review from site editors */
export interface EditorialReview {
  id: string;
  title: string | null;
  content: string;
  score: number | null;
  verdict_label: string | null;
  pros: string[];
  cons: string[];
  playtime_hours: number | null;
  platform_played: string | null;
  version_reviewed: string | null;
  is_featured: boolean;
  published_at: string | null;
  profiles: {
    id: string;
    username: string;
    display_name: string;
    avatar_url: string | null;
  };
}

/** Get editorial reviews for a game. */
export async function getEditorialReviews(slug: string, signal?: AbortSignal): Promise<EditorialReview[]> {
  const data = await apiFetchOrThrow<{ reviews: EditorialReview[] }>(
    `/api/games/${encodeURIComponent(slug)}/editorial`, { ...publicReadOptions(), signal: boundedClientSignal(signal) }
  );
  return checkedPanelItems(data.reviews, review => hasGameText(review.content)
    && Array.isArray(review.pros) && review.pros.every(hasGameText)
    && Array.isArray(review.cons) && review.cons.every(hasGameText));
}

/** Editorial review with game data for the reviews page. */
export interface EditorialReviewWithGame extends EditorialReview {
  games: {
    id: string;
    title: string;
    slug: string;
    cover_image: string;
    developer: string;
    release_date: string | null;
  };
}

/** Get all published editorial reviews. */
export async function getAllEditorialReviews(page: number = 1): Promise<{
  reviews: EditorialReviewWithGame[];
  total: number;
  page: number;
  pageSize: number;
}> {
  const data = await apiFetchOrThrow<{
    reviews: EditorialReviewWithGame[];
    total: number;
    page: number;
    pageSize: number;
  }>(`/api/editorial-reviews?page=${page}`);
  if (!Array.isArray(data?.reviews) || data.page !== page || !Number.isSafeInteger(data.total) || data.total < 0 ||
      !Number.isSafeInteger(data.pageSize) || data.pageSize < 1 ||
      data.reviews.length !== Math.min(data.pageSize, Math.max(0, data.total - (page - 1) * data.pageSize)) ||
      data.reviews.some(review => !review?.games?.slug || !review.profiles?.username)) {
    throw new Error("Incomplete editorial reviews");
  }
  return data;
}

/* ═══════════════════════════════════════════════════
   STEAM DATA — News & Achievements
   ═══════════════════════════════════════════════════ */

export interface SteamNewsArticle {
  id: string;
  title: string;
  url: string;
  author: string;
  contents: string;
  feedLabel: string;
  date: string;
  tags: string[];
}

export interface SteamNewsData {
  title: string;
  steamAppId?: number;
  news: SteamNewsArticle[];
  message?: string;
}

export interface SteamAchievementItem {
  name: string;
  description: string | null;
  icon: string;
  iconGray: string;
  globalUnlockPercent: number | null;
}

export interface SteamAchievementsData {
  title: string;
  steamAppId?: number;
  total: number | null;
  achievements: SteamAchievementItem[];
  message?: string;
}

/** Get latest Steam news for a game. */
export async function getGameNews(
  slug: string,
  count = 5,
  signal?: AbortSignal,
): Promise<SteamNewsData> {
  const data = await apiFetchOrThrow<SteamNewsData>(
    `/api/games/${encodeURIComponent(slug)}/news?count=${count}`, { ...publicReadOptions(), signal: boundedClientSignal(signal) }
  );
  checkedPanelItems(data.news, article => hasGameText(article.title) && hasGameText(article.contents) && hasGameText(article.url));
  return data;
}

/** Get Steam achievement stats for a game. */
export async function getGameAchievements(
  slug: string,
  limit = 20,
  signal?: AbortSignal,
): Promise<SteamAchievementsData> {
  const data = await apiFetchOrThrow<SteamAchievementsData>(
    `/api/games/${encodeURIComponent(slug)}/achievements?limit=${limit}`, { ...publicReadOptions(), signal: boundedClientSignal(signal) }
  );
  checkedPanelItems(data.achievements, achievement => hasGameText(achievement.name) && (achievement.globalUnlockPercent === null || (Number.isFinite(achievement.globalUnlockPercent) && achievement.globalUnlockPercent >= 0 && achievement.globalUnlockPercent <= 100))
    && (achievement.description === null || hasGameText(achievement.description)));
  return data;
}

/** Get system requirements from Steam for a game. */
export interface SystemRequirementsData {
  title?: string;
  steamAppId?: number;
  requirements: {
    pc?: { minimum?: Record<string, string>; recommended?: Record<string, string> };
    mac?: { minimum?: Record<string, string>; recommended?: Record<string, string> };
    linux?: { minimum?: Record<string, string>; recommended?: Record<string, string> };
  } | null;
  message?: string;
}

export async function getSystemRequirements(
  slug: string,
  signal?: AbortSignal,
): Promise<SystemRequirementsData> {
  const data = await apiFetchOrThrow<SystemRequirementsData>(
    `/api/games/${encodeURIComponent(slug)}/system-requirements`, { ...publicReadOptions(), signal: boundedClientSignal(signal) }
  );
  for (const platform of Object.values(data.requirements ?? {})) {
    for (const entries of [platform?.minimum, platform?.recommended]) {
      if (entries && (typeof entries !== "object" || Array.isArray(entries) || !Object.values(entries).every(hasGameText))) {
        throw new Error("Invalid system requirements response");
      }
    }
  }
  return data;
}

/** Get the global reviews feed. */
export async function getGlobalReviews(options?: {
  sort?: "newest" | "helpful";
  platform?: Platform | "All";
  page?: number;
}): Promise<PaginatedResponse<Review>> {
  const params = new URLSearchParams();
  if (options?.sort) params.set("sort", options.sort);
  if (options?.platform) params.set("platform", options.platform);
  if (options?.page) params.set("page", String(options.page));

  return apiFetchOrThrow<PaginatedResponse<Review>>(
    `/api/reviews?${params.toString()}`
  );
}

/* ═══════════════════════════════════════════════════
   STEAM PLAYER REVIEWS
   ═══════════════════════════════════════════════════ */

export interface SteamPlayerReview {
  id: string;
  recommendationId: string;
  votedUp: boolean;
  reviewText: string;
  playtimeAtReview: number;
  playtimeForever: number;
  authorSteamId: string | null;
  authoredAt: string | null;
  votesUp: number;
  votesFunny: number;
  weightedVoteScore: number;
  steamPurchase: boolean;
}

export interface SteamReviewsData {
  reviews: SteamPlayerReview[];
  total: number | null;
  steamAppId: number | null;
  gameTitle?: string | null;
  coverImage?: string | null;
  source?: string;
  message?: string;
  cache?: {
    fetchedAt: string | null;
    ageMs: number | null;
    ttlMs: number;
    isStale: boolean;
  };
}

/** Get top Steam player reviews for a game. */
export async function getSteamReviews(
  slug: string,
  limit = 3,
  signal?: AbortSignal
): Promise<SteamReviewsData> {
  const data = await apiFetchOrThrow<SteamReviewsData>(
    `/api/games/${encodeURIComponent(slug)}/steam-reviews?limit=${limit}`,
    { ...publicReadOptions(), signal: boundedClientSignal(signal) }
  );
  checkedPanelItems(data.reviews, review => hasGameText(review.recommendationId) && hasGameText(review.reviewText)
    && Number.isFinite(review.playtimeAtReview));
  return data;
}

/* ═══════════════════════════════════════════════════
   LIST QUERIES
   ═══════════════════════════════════════════════════ */

/** Get all curated lists. */
export async function getCuratedListSummaries(page = 1, scope: 'public' | 'mine' = 'public', owner?: string, kind = 'all'): Promise<{ items: GameListSummary[]; hasNext: boolean; page: number }> {
  const params = new URLSearchParams({ page: String(page), scope, kind, view: 'summary' });
  if (owner) params.set('owner', owner);
  return apiFetchOrThrow(`/api/lists?${params}`);
}
export async function getCuratedLists(owner?: string): Promise<GameListSummary[]> {
  return (await getCuratedListSummaries(1, 'public', owner)).items;
}

/** Get a single list by slug. */
export async function getListBySlug(slug: string): Promise<GameList | null> {
  return apiFetch<GameList>(`/api/lists/${encodeURIComponent(slug)}`);
}
export async function getOwnedListBySlug(slug: string): Promise<GameList> {
  return apiFetchOrThrow<GameList>(`/api/lists/${encodeURIComponent(slug)}?scope=mine`);
}

/* ═══════════════════════════════════════════════════
   USER QUERIES
   ═══════════════════════════════════════════════════ */

/** Get a user profile. */
export async function getUserProfile(username: string, signal?: AbortSignal): Promise<User | null> {
  const response = await fetch(`/api/profile/${encodeURIComponent(username)}`, {
    ...publicReadOptions(), signal: boundedClientSignal(signal),
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error("Profile unavailable");
  const body = await response.json();
  if (!body?.success || body.data?.username !== username || !Array.isArray(body.data.recentActivity)) {
    throw new Error("Invalid profile");
  }
  return body.data;
}

/** Get reviews by a specific user. */
export async function getUserReviews(username: string, signal?: AbortSignal): Promise<Review[]> {
  return apiFetchOrThrow<Review[]>(`/api/profile/${encodeURIComponent(username)}/reviews`, { signal: boundedClientSignal(signal) });
}

/* ═══════════════════════════════════════════════════
   LIBRARY QUERIES (Authenticated)
   ═══════════════════════════════════════════════════ */

function libraryRequest(accountId?: string, signal?: AbortSignal): RequestInit {
  return {
    headers: accountId ? { "x-verdict-account": accountId } : undefined,
    signal: boundedClientSignal(signal),
    cache: "no-store",
  };
}

export type LibraryEntry = UserGame & { updatedAt?: string };

/** Get user's game library. */
export async function getLibrary(status?: string, accountId?: string, signal?: AbortSignal): Promise<LibraryEntry[]> {
  const params = status ? `?status=${status}` : "";
  return apiFetchOrThrow<LibraryEntry[]>(`/api/library${params}`, libraryRequest(accountId, signal));
}

/** Add or update a game in library. */
export async function updateLibraryGame(data: {
  gameId: string;
  expectedUpdatedAt?: string;
  status?: LibraryStatus;
  personalRating?: number;
  hoursPlayed?: number;
  notes?: string;
  startedAt?: string;
  completedAt?: string;
}, accountId: string): Promise<UserGame> {
  // Older deployments require gameId and cannot check the account header or
  // revision. A guarded write must fail closed if an open tab crosses rollback.
  const { gameId, ...changes } = data;
  const saved = await apiFetchOrThrow<UserGame>("/api/library", {
    ...libraryRequest(accountId),
    method: "POST",
    body: JSON.stringify({ guardedGameId: gameId, ...changes }),
  });
  if (saved.gameId !== data.gameId || (data.status && saved.status !== data.status) ||
      (data.notes !== undefined && saved.notes !== data.notes)) throw new Error("Library change was not confirmed.");
  return saved;
}

/** Remove a game from library. */
export async function removeFromLibrary(gameId: string, accountId: string, expectedUpdatedAt?: string): Promise<boolean> {
  const result = await apiFetchOrThrow<{ removed: boolean }>("/api/library", {
    ...libraryRequest(accountId),
    method: "DELETE",
    body: JSON.stringify({ guardedGameId: gameId, expectedUpdatedAt }),
  });
  if (result.removed !== true) throw new Error("Library removal was not confirmed.");
  return true;
}

/** Get library stats. */
export async function getLibraryStats(accountId?: string, signal?: AbortSignal): Promise<LibraryStats | null> {
  return apiFetchOrThrow<LibraryStats>("/api/library/stats", libraryRequest(accountId, signal));
}

/* ═══════════════════════════════════════════════════
   REVIEW MUTATIONS (Authenticated)
   ═══════════════════════════════════════════════════ */

/** Submit a new review. */
export async function submitReview(data: {
  gameId: string;
  rating: number;
  title: string;
  bodyText: string;
  pros?: string[];
  cons?: string[];
  platform?: string;
}): Promise<{ id: string } | null> {
  return apiFetch<{ id: string }>("/api/reviews", {
    method: "POST",
    body: JSON.stringify(data),
  });
}

/** Delete the current user's review. */
export async function deleteReview(reviewId: string): Promise<boolean> {
  const result = await apiFetch<{ deleted: boolean }>(`/api/reviews/${encodeURIComponent(reviewId)}`, {
    method: "DELETE",
  });
  return result?.deleted === true;
}

/** Vote on a review (1 = helpful, -1 = unhelpful). Returns updated counts. */
export interface VoteResult {
  voted: boolean;
  userVote: number | null;
  helpful: number;
  notHelpful: number;
}

export async function voteOnReview(reviewId: string, value: 1 | -1): Promise<VoteResult | null> {
  return apiFetch<VoteResult>(`/api/reviews/${reviewId}/vote`, {
    method: "POST",
    body: JSON.stringify({ value }),
  });
}

/** Get comments for a review. */
export async function getReviewComments(reviewId: string, offset = 0) {
  return apiFetchOrThrow<{ items: ReviewComment[]; hasMore: boolean }>(`/api/reviews/${encodeURIComponent(reviewId)}/comments?offset=${offset}`);
}

/** Add a comment to a review. */
export async function addReviewComment(reviewId: string, body: string, parentId?: string): Promise<ReviewComment | null> {
  return apiFetch<ReviewComment>(`/api/reviews/${reviewId}/comments`, {
    method: "POST",
    body: JSON.stringify({ body, parentId }),
  });
}

/* ═══════════════════════════════════════════════════
   FOLLOW SYSTEM
   ═══════════════════════════════════════════════════ */

/** Follow or unfollow a user. */
export async function readFollow(profileId: string, viewer: string, signal: AbortSignal): Promise<boolean> {
  const result = await apiFetchOrThrow<{ following: boolean }>(`/api/follow?target=${encodeURIComponent(profileId)}`, {
    headers: { "x-expected-profile-id": viewer }, signal: boundedClientSignal(signal), cache: "no-store",
  });
  if (typeof result.following !== "boolean") throw new Error("Follow status unavailable");
  return result.following;
}

export async function toggleFollow(profileId: string, expectedProfileId: string, action: "follow" | "unfollow"): Promise<boolean> {
  const result = await apiFetchOrThrow<{ following: boolean }>("/api/follow", {
    method: "POST",
    body: JSON.stringify({ targetProfileId: profileId, expectedProfileId, action }),
  });
  if (result.following !== (action === "follow")) throw new Error("Follow update failed");
  return result.following;
}

/* ═══════════════════════════════════════════════════
   CALENDAR
   ═══════════════════════════════════════════════════ */

/** Get games releasing in a specific month. */
export async function getCalendarGames(month?: string, signal?: AbortSignal): Promise<CalendarMonthResponse> {
  const resolvedMonth = resolveCalendarMonthKey(month) ?? getCalendarMonthKey();
  return (await apiFetch<CalendarMonthResponse>(buildCalendarApiPath(month), { signal: boundedClientSignal(signal) })) ?? {
    month: resolvedMonth,
    items: [],
    gxSource: "empty",
    gxCount: 0,
    dbCount: 0,
    unavailable: true,
  };
}

/* ═══════════════════════════════════════════════════
   COMPARE
   ═══════════════════════════════════════════════════ */

/** Compare two games side by side. */
export async function compareGames(slug1: string, slug2: string, signal?: AbortSignal): Promise<{ game1: Game; game2: Game } | null> {
  const query = new URLSearchParams({ g1: slug1, g2: slug2, view: "page" });
  const response = await fetch(`${getBaseUrl()}/api/compare?${query}`, {
    credentials: "omit", signal: boundedClientSignal(signal), cache: "no-store",
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error("Comparison is temporarily unavailable.");
  const result = await response.json();
  if (result.success !== true || !result.data?.game1 || !result.data?.game2) {
    throw new Error("Comparison response was incomplete.");
  }
  return result.data;
}

/* ═══════════════════════════════════════════════════
   RECOMMENDATIONS
   ═══════════════════════════════════════════════════ */

/** Get personalized recommendations. */
export async function getRecommendations(limit = 8): Promise<Game[]> {
  return (await apiFetch<Game[]>(`/api/recommendations?limit=${limit}`)) ?? [];
}

export async function getHomepageRecommendations(exclude: string, accountId: string, signal?: AbortSignal): Promise<{ games: Game[]; personalized: boolean }> {
  const params = new URLSearchParams({ limit: "20", context: "homepage", exclude });
  return apiFetchOrThrow<{ games: Game[]; personalized: boolean }>(`/api/recommendations?${params}`, {
    signal: boundedClientSignal(signal),
    headers: { "x-verdict-account": accountId },
  });
}

/* ═══════════════════════════════════════════════════
   DEVELOPERS
   ═══════════════════════════════════════════════════ */

export interface DeveloperHub {
  name: string;
  slug: string;
  gameCount: number;
  averageScore: number | null;
  games: GameCardData[];
}

/** Get developer hub data. */
export async function getDeveloperHub(slug: string): Promise<DeveloperHub | null> {
  return apiFetch<DeveloperHub>(`/api/developers/${encodeURIComponent(slug)}`);
}

/* ═══════════════════════════════════════════════════
   UPCOMING GAMES
   ═══════════════════════════════════════════════════ */

/** Get upcoming games (future release dates) — GX calendar first, DB backup. */
export async function getUpcomingGames(limit = 12): Promise<Game[]> {
  const now = new Date();
  const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  const calendar = await getCalendarGames(month);
  const upcoming = calendar.items.filter((g) => {
    if (!g.releaseDate) return true;
    return new Date(g.releaseDate) >= now;
  });
  return upcoming.slice(0, limit);
}

/* ═══════════════════════════════════════════════════
   TOP GAMES BY PLATFORM
   ═══════════════════════════════════════════════════ */

/** Get top rated games filtered by platform. */
export async function getTopByPlatform(platform: Platform | "All", limit = 12): Promise<Game[]> {
  const results = await searchGames({
    platform,
    sort: "top-rated",
    page: 1,
  });
  return results.items.slice(0, limit);
}

/* ═══════════════════════════════════════════════════
   DATABASE STATS
   ═══════════════════════════════════════════════════ */

export interface SiteStats {
  totalGames: number;
  totalReviews: number;
  totalUsers: number;
  enrichmentSources: number;
}

/** Get site-wide statistics. */
export async function getSiteStats(): Promise<SiteStats> {
  return (await apiFetch<SiteStats>("/api/games/stats")) ?? { totalGames: 0, totalReviews: 0, totalUsers: 0, enrichmentSources: 5 };
}

/* ═══════════════════════════════════════════════════
   GX CORNER — Live feeds (no DB, refreshed every 5 min)
   ═══════════════════════════════════════════════════ */

export function getHomepageDeals(signal?: AbortSignal): Promise<GXDeal[]> {
  return apiFetchOrThrow<GXDeal[]>("/api/gx/deals/snapshot", { credentials: "omit", signal });
}

export async function getGXDeals(signal?: AbortSignal): Promise<GXDeal[]> {
  return apiFetchOrThrow<GXDeal[]>("/api/gx/deals?v=3", { credentials: "omit", signal: boundedClientSignal(signal) });
}

export async function getGXPopularNews(): Promise<GXNewsItem[]> {
  return (await getGXNewsSnapshot("popular")).articles;
}

export async function getGXNewsFeed(): Promise<GXNewsItem[]> {
  return (await getGXNewsSnapshot("feed")).articles;
}

export async function getGXNewsSnapshot(feed: "feed" | "popular", signal?: AbortSignal) {
  const response = await readPanelResponse(`${getBaseUrl()}/api/gx/news/${feed}`, {
    ...publicReadOptions(), signal: boundedClientSignal(signal),
  });
  if (!response.ok) throw new Error("Gaming news is temporarily unavailable");
  const body = await response.json();
  if (body.success !== true || !Array.isArray(body.data)) throw new Error("Invalid gaming news response");
  const fetchedAt = Date.parse(response.headers.get("x-verdict-news-fetched-at") ?? "");
  return {
    articles: body.data as GXNewsItem[],
    fetchedAt: Number.isFinite(fetchedAt) ? fetchedAt : null,
    saved: response.headers.get("x-verdict-news-source") === "durable-fallback",
    ...(response.headers.get("x-verdict-news-feed") === "latest-fallback" && { latestFallback: true }),
  };
}

export async function getGXTopGames(signal?: AbortSignal): Promise<GXTopGame[]> {
  return apiFetchOrThrow<GXTopGame[]>("/api/gx/top-games?v=3", { credentials: "omit", signal: boundedClientSignal(signal) });
}

export async function getGXFreeToPlay(signal?: AbortSignal): Promise<GXFreeGame[]> {
  return apiFetchOrThrow<GXFreeGame[]>("/api/gx/free-to-play", { credentials: "omit", signal: boundedClientSignal(signal) });
}

export async function getGXTopLiked(): Promise<GXMostLiked[]> {
  return (await apiFetch<GXMostLiked[]>("/api/gx/top-liked")) ?? [];
}

export async function getGXCalendar(month?: string): Promise<GXCalendarMonthResponse> {
  const params = month ? `?month=${month}` : "";
  return (await apiFetch<GXCalendarMonthResponse>(`/api/gx/calendar${params}`)) ?? {
    month: month ?? getCalendarMonthKey(),
    items: [],
    source: "empty",
  };
}

/* ═══════════════════════════════════════════════════
   RAWG CURATED LISTS
   ═══════════════════════════════════════════════════ */

export interface RawgListGameItem {
  alternateCover?: string;
  landscapeImage?: string | null;
  landscapeImageKind?: 'cover' | 'artwork';
  catalogueId?: string;
  tags?: string[];
  monetization?: Game['monetization'];
  metricSource?: 'rawg' | 'catalogue';
  verdictScore?: number;
  rankingScore?: number;
  earlyAccess?: boolean;
  earlyAccessLaunch?: boolean;
  releaseWindow?: string;
  releaseTiming?: import('./utils/release-timing').ReleaseTiming;
  rank?: number;
  catalogueAdded?: string;
  imageKind?: 'cover' | 'artwork';
  rawgId: number;
  slug: string;
  name: string;
  released: string | null;
  tba: boolean;
  image: string | null;
  rating: number;
  ratingsCount: number;
  metacritic: number | null;
  added: number;
  toplay: number;
  playing: number;
  owned: number;
  platforms: string[];
  genres: string[];
  screenshots: string[];
  clip: string | null;
}

export interface RawgListResponse {
  /** Fresh snapshot with failed identity batches omitted. */
  verifiedSubset?: boolean;
  /** Platforms with at least one game in this section, before the platform filter. */
  platforms?: string[];
  fallbackOrder?: 'reviews' | 'browse';
  interestMetrics?: { additions: boolean; wantToPlay: boolean; distinct: boolean };
  notice?: string;
  source?: 'rawg' | 'catalogue';
  fetchedAt?: string;
  degraded?: boolean;
  definition?: string;
  count: number;
  page: number;
  pageSize: number;
  hasNext: boolean;
  items: RawgListGameItem[];
}

export type RawgListType = "best-of-year" | "popular-in-year" | "all-time" | "recent" | "genre";
export type ExploreSort = 'with-early-access' | 'confirmed' | 'default' | 'rating' | 'popular' | 'want-to-play' | 'name-asc' | 'name-desc' | 'newest' | 'oldest' | 'added';

export async function getRawgList(
  type: RawgListType,
  opts: { page?: number; pageSize?: number; year?: number; genre?: string; sort?: ExploreSort; platform?: string } = {}
): Promise<RawgListResponse> {
  const params = new URLSearchParams({ type });
  if (opts.page) params.set("page", String(opts.page));
  if (opts.pageSize) params.set("pageSize", String(opts.pageSize));
  if (opts.year) params.set("year", String(opts.year));
  if (opts.genre) params.set("genre", opts.genre);
  if (opts.sort) params.set('sort', opts.sort);
  if (opts.platform) params.set('platform', opts.platform);

  return apiFetchOrThrow<RawgListResponse>(`/api/rawg/lists?${params}`, { credentials: "omit", headers: { "X-Verdict-Public": "discovery" } });
}
