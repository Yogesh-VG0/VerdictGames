/**
 * VERDICT.GAMES — GX Corner API Client
 *
 * The existing eight integration paths request US English content.
 * Their accessibility does not establish a public API agreement or quota.
 * Keep requests server-side and use the existing shared snapshots.
 */

import { createGXTransport } from './gx-transport';
import { publicNews } from '@/lib/utils/news-feed';

const BASE = "https://proxy.gxcorner.games";
const NEWS_BASE = "https://api.news.gxcorner.games";
const PARAMS = "LANG=en&COUNTRY=US&LOCALE=en-US";

const SECTION_IDS = {
  gamesFeed: "66169a28-8aa3-4faf-b4b1-37fe2e9c2696",
  calendar: "rnvh1hw83hx7oihefovrha1k",
  freeToPlay: "epxf2hi25u6xj0zuvkwplr3n",
  topGames: "ywob9o16h7og5bpmd8w2ds4f",
  superDeals: "u4j90h55yeehpmjwfqlw28bt",
  topLiked: "vo6idyvuegqvjyeu4lrdwdgx",
};

/* ───────── Types ───────── */

export interface GXGenre {
  id: number;
  name: string;
  key: string;
}

export interface GXPlatform {
  id: number;
  name: string;
  icon?: { id: number; url: string; isUrlSigned?: boolean };
  key?: string | null;
}

export interface GXStore {
  id: number;
  name: string;
  key: string;
  color: string;
  icon?: { id: number; url: string };
}

export interface GXPrice {
  url: string;
  price: number | null;
  originalPrice?: number | null;
  discount: number | null;
  countries: string[] | null;
  currency: { id: number; abbr: string } | null;
  store?: GXStore | null;
}

export interface GXGameDetail {
  id: number;
  title: string;
  slug: string | null;
  website: string;
  releaseDate: string | null;
  rating: number | null;
  imageCoverVertical: { url: string } | null;
  imageCoverSquare: { url: string } | null;
  imageCoverHorizontal: { url: string } | null;
  screenshots: { id: number; url: string }[];
  videoPreview: string | null;
  trailers: { trailer: { url: string; title: string; thumbnail: string } }[];
  prices: GXPrice[];
  genres: GXGenre[];
  platforms: GXPlatform[];
}

export interface GXHighlight {
  id: string | number;
  title: string;
  description: string | null;
  backgroundImage: string | null;
  trailer: { trailer: { url: string; title: string; thumbnail: string } } | null;
  useTrailer: boolean;
  tag: { id: number; name: string; color: string | null } | null;
  genres: GXGenre[];
  platforms: GXPlatform[];
  prices: GXPrice[];
  isMod: boolean;
  videoPreview: string | null;
  videoPreviewMode: "autoplay" | null;
  position: number;
  cursorText: string | null;
  itemType: string;
  store: GXStore | null;
  dealType: string | null;
  url: string | null;
  sectionKey: string;
}

export interface GXCalendarEntry {
  id: number | null;
  url: string | null;
  release: string;
  hotGame: boolean | null;
  onlyMobile: boolean | null;
  platforms: GXPlatform[];
  cta: { id: number; label: string } | null;
  tag: { id: number; name: string; color: string | null } | null;
  hideCta: boolean | null;
  game: GXGameDetail;
}

export interface GXGameListEntry {
  id: string;
  url: string | null;
  platforms: GXPlatform[];
  publishedAt: string | null;
  order: number;
  game: GXGameDetail;
  tag: { id: number; name: string; color: string | null } | null;
  subTag: { id: number; name: string } | null;
  store: GXStore | null;
  cta: { id: number; label: string };
  dealType: string | null;
}

export interface GXDealEntry {
  id: string;
  dealType: "percentage" | "bundle" | null;
  tag: { id: number; name: string; color: string | null } | null;
  store: GXStore | null;
  game: GXGameDetail;
  cta: { id: number; label: string };
  url: string | null;
}

export interface GXTopLikedGame {
  id: string;
  title: string;
  slug: string;
  url: string;
  releaseDate: string | null;
  imageSrc: string;
  genres: GXGenre[];
  likesCount: number;
}

export interface GXNewsArticle {
  article_id: number;
  display_url: string;
  real_url: string;
  image: string;
  publisher_domain: string;
  publisher_favicon: string;
  publisher_name: string;
  size: [number, number];
  title: string;
  related?: { name: string; url: string; icon: string }[];
}

/* ───────── Internal fetcher ───────── */

const gxFetch = createGXTransport();

/* ───────── Public API ───────── */

/** API 2 — Hero carousel highlights */
export async function getGXHighlights(): Promise<GXHighlight[]> {
  try {
    const data = await gxFetch<{ data: { sectionType: [{ highlights: GXHighlight[] }] } }>(
      `${BASE}/desktop/highlights/us/en?version=desktop&${PARAMS}`
    );
    return data.data.sectionType[0].highlights;
  } catch {
    console.warn("[GX] highlights fetch failed");
    return [];
  }
}

/** API 3 — Release calendar */
export async function getGXCalendar(): Promise<GXCalendarEntry[]> {
  const data = await gxFetch<{ data: { sectionType: [{ games: GXCalendarEntry[] }] } }>(
    `${BASE}/new-content/corners/desktop/calendar/${SECTION_IDS.calendar}/us/en?${PARAMS}`
  );
  return data.data.sectionType[0].games;
}

/** API 4 — Free-to-play games */
export async function getGXFreeToPlay(): Promise<GXGameListEntry[]> {
  const data = await gxFetch<{ data: { sectionType: [{ games: GXGameListEntry[] }] } }>(
    `${BASE}/new-content/corners/free-to-plays/${SECTION_IDS.freeToPlay}/us/en?version=desktop&${PARAMS}`, 0
  );
  return data.data.sectionType[0].games.slice().sort((a, b) => a.order - b.order);
}

/** API 5 — Top games (PS Plus, Game Pass, etc.) */
export async function getGXTopGames(): Promise<GXGameListEntry[]> {
  const data = await gxFetch<{ data: { sectionType: [{ games: GXGameListEntry[] }] } }>(
    `${BASE}/new-content/corners/top-games/${SECTION_IDS.topGames}/us/en?version=desktop&${PARAMS}`, 0
  );
  return data.data.sectionType[0].games;
}

/** API 6 — Super deals / discounts */
export async function getGXDeals(): Promise<GXDealEntry[]> {
  const data = await gxFetch<{ data: { sectionType: [{ games: GXDealEntry[] }] } }>(
    `${BASE}/new-content/corners/super-deals/${SECTION_IDS.superDeals}/us/en?${PARAMS}`, 0
  );
  return data.data.sectionType[0].games;
}

// Earlier snapshots could substitute RAWG ratings for GX likes. Reject
// those rows on durable reads as well as when accepting provider results.
export function isGXTopLikedGame(game: GXTopLikedGame): boolean {
  if (typeof game?.title !== "string" || !game.title.trim() || typeof game.slug !== "string" ||
      !Array.isArray(game.genres) || !game.genres.every(genre => typeof genre?.name === "string") ||
      !Number.isSafeInteger(game.likesCount) || game.likesCount < 0) return false;
  try {
    const url = new URL(game.url);
    return url.protocol === "https:" && !url.username && !url.password && !/(^|\.)rawg\.io$/i.test(url.hostname);
  } catch { return false; }
}

export async function getGXTopLiked(): Promise<GXTopLikedGame[]> {
  const data = await gxFetch<{ data: { sectionType: [{ games: GXTopLikedGame[] }] } }>(
    `${BASE}/new-content/corners/top-liked-games/${SECTION_IDS.topLiked}/us/en?${PARAMS}`
  );
  return data.data.sectionType[0].games.filter(isGXTopLikedGame);
}

// Empty or malformed replacements must not overwrite the outage snapshot.
function validNews(raw: GXNewsArticle[]) {
  const accepted = new Set(publicNews(raw).map(article => article.id));
  return raw.slice(0, 100).filter(article => accepted.has(article?.article_id));
}

/** API 8a — Popular / trending news */
export async function getGXPopularNews(): Promise<GXNewsArticle[]> {
  const params = new URLSearchParams({
    country: "us",
    language: "en-US",
    category: "ga",
    timezone: "+00:00",
    LANG: "en",
    COUNTRY: "US",
    LOCALE: "en-US",
  });
  const raw = await gxFetch<GXNewsArticle[]>(`${NEWS_BASE}/news/popular?${params}`, 0);
  // Let network failures reach the durable-cache wrapper used by the route.
  return validNews(raw);
}

/** API 8b — Full news feed */
export async function getGXNewsFeed(): Promise<GXNewsArticle[]> {
  const params = new URLSearchParams({
    country: "us",
    language: "en-US",
    category: "ga",
    timezone: "+00:00",
    LANG: "en",
    COUNTRY: "US",
    LOCALE: "en-US",
  });
  const data = await gxFetch<{ news: GXNewsArticle[] }>(`${NEWS_BASE}/news?${params}`, 0);
  // Let network failures reach the durable-cache wrapper used by the route.
  return validNews(data.news);
}
