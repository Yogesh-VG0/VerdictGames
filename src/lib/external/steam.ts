/**
 * VERDICT.GAMES — Steam API Integration
 *
 * Fetches review data and store details from Steam.
 * Server-only — never import in client code.
 *
 * Uses the Steam Store API (no key required for public data)
 * and the Steamworks Web API (key required for some endpoints).
 */

import { recordProviderUsage } from "@/lib/utils/providerUsage";
import { fetchSteamReviews } from "./steam-reviews-api.mjs";
import { homepageSignal } from "@/lib/services/homepage-budget";

const STEAM_STORE_BASE = "https://store.steampowered.com/api";
const STEAM_API_BASE = "https://api.steampowered.com";

/**
 * Tracked fetch for Steam API - non-blocking usage recording.
 */
async function trackedFetch(endpoint: string, url: string, init?: RequestInit): Promise<Response> {
  const start = Date.now();
  try {
    const res = await fetch(url, init);
    recordProviderUsage("steam", endpoint, res.ok, Date.now() - start);
    return res;
  } catch (err) {
    recordProviderUsage("steam", endpoint, false, Date.now() - start);
    throw err;
  }
}

/* ───────── Response Types ───────── */

export interface SteamPlayerCount {
  response: {
    player_count: number;
    result: number; // 1 = success
  };
}

export interface SteamAppDetails {
  success: boolean;
  data?: {
    type: string;
    name: string;
    steam_appid: number;
    required_age: number;
    content_descriptors?: { ids?: number[] };
    is_free: boolean;
    detailed_description: string;
    about_the_game: string;
    short_description: string;
    header_image: string;
    capsule_image: string;
    website: string | null;
    developers: string[];
    publishers: string[];
    price_overview?: {
      currency: string;
      initial: number;
      final: number;
      discount_percent: number;
      final_formatted: string;
    };
    platforms: {
      windows: boolean;
      mac: boolean;
      linux: boolean;
    };
    metacritic?: {
      score: number;
      url: string;
    };
    achievements?: { total: number };
    fullgame?: { appid: string };
    categories?: { id: number; description: string }[];
    genres?: { id: string; description: string }[];
    screenshots?: { id: number; path_thumbnail: string; path_full: string }[];
    release_date?: {
      coming_soon: boolean;
      date: string;
    };
    pc_requirements?: { minimum?: string; recommended?: string } | string[];
    mac_requirements?: { minimum?: string; recommended?: string } | string[];
    linux_requirements?: { minimum?: string; recommended?: string } | string[];
  };
}

export interface SteamReviewSummary {
  success: number;
  query_summary: {
    num_reviews: number;
    review_score: number; // 1-9 scale
    review_score_desc: string; // "Very Positive", "Mixed", etc.
    total_positive: number;
    total_negative: number;
    total_reviews: number;
  };
}

/* ───────── API Functions ───────── */

/**
 * Get Steam app details for a given App ID.
 * No API key required — public endpoint.
 */
export async function getSteamAppDetails(
  appId: number,
  strict = false
): Promise<SteamAppDetails["data"] | null> {
  try {
    const res = await trackedFetch(
      "appdetails",
      `${STEAM_STORE_BASE}/appdetails?appids=${appId}&cc=us&l=english`,
      { next: { revalidate: 3600 }, signal: homepageSignal(AbortSignal.timeout(3500)) }
    );

    if (!res.ok) {
      if (strict) throw new Error(`Steam app details HTTP ${res.status}`);
      return null;
    }

    const data: Record<string, SteamAppDetails> = await res.json();
    const entry = data?.[String(appId)];

    if (entry?.success === false) return null;
    if (entry?.success !== true || !entry.data || entry.data.steam_appid !== appId) {
      if (strict) throw new Error("Steam app details returned an invalid app record");
      return null;
    }
    return entry.data;
  } catch (error) {
    if (strict) throw error;
    console.error(`[Steam] Failed to fetch app details for ${appId}`);
    return null;
  }
}

/**
 * Get Steam review summary for a given App ID.
 * No API key required — public endpoint.
 */
export async function getSteamReviewSummary(
  appId: number
): Promise<SteamReviewSummary["query_summary"] | null> {
  try {
    const data = await fetchSteamReviews(appId, {
      languages: ["all"], limit: 1, fetchOptions: { next: { revalidate: 1800 } },
    }, (url, init) => trackedFetch("reviews", String(url), init));
    return data.query_summary;
  } catch {
    console.error(`[Steam] Failed to fetch review summary for ${appId}`);
    return null;
  }
}

/**
 * Get current player count for a Steam game.
 * No API key required — public endpoint.
 */
export async function getSteamPlayerCount(
  appId: number
): Promise<number | null> {
  try {
    const res = await trackedFetch(
      "player-count",
      `${STEAM_API_BASE}/ISteamUserStats/GetNumberOfCurrentPlayers/v1/?appid=${appId}`,
      { next: { revalidate: 300 } } // cache 5 min — player count changes frequently
    );

    if (!res.ok) return null;

    const data: SteamPlayerCount = await res.json();
    if (data.response.result !== 1) return null;

    return data.response.player_count;
  } catch {
    console.error(`[Steam] Failed to fetch player count for ${appId}`);
    return null;
  }
}

/**
 * Parse system requirements HTML from Steam into structured key-value pairs.
 */
export interface SystemRequirements {
  minimum?: Record<string, string>;
  recommended?: Record<string, string>;
}

function parseRequirementsHtml(html: string | undefined): Record<string, string> | undefined {
  if (!html) return undefined;
  const result: Record<string, string> = {};
  // Steam returns HTML like: <li><strong>OS:</strong> Windows 10</li>
  const liRegex = /<li>\s*<strong>([^<]+):?\s*<\/strong>\s*([\s\S]*?)\s*<\/li>/gi;
  let match;
  while ((match = liRegex.exec(html)) !== null) {
    const key = match[1].replace(/:$/, "").trim();
    const value = match[2].replace(/<[^>]*>/g, "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").trim();
    if (key && value) result[key] = value;
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

export function extractSystemRequirements(
  appData: SteamAppDetails["data"]
): { pc?: SystemRequirements; mac?: SystemRequirements; linux?: SystemRequirements } | null {
  if (!appData) return null;

  const parseReqs = (reqs: { minimum?: string; recommended?: string } | string[] | undefined): SystemRequirements | undefined => {
    if (!reqs || Array.isArray(reqs)) return undefined;
    const min = parseRequirementsHtml(reqs.minimum);
    const rec = parseRequirementsHtml(reqs.recommended);
    if (!min && !rec) return undefined;
    return { minimum: min, recommended: rec };
  };

  const pc = parseReqs(appData.pc_requirements);
  const mac = parseReqs(appData.mac_requirements);
  const linux = parseReqs(appData.linux_requirements);

  if (!pc && !mac && !linux) return null;
  return { pc: pc ?? undefined, mac: mac ?? undefined, linux: linux ?? undefined };
}

/**
 * Convert Steam's review score description to a 0-100 percentage.
 */
export function steamScoreToPercent(
  positive: number,
  total: number
): number {
  if (total === 0) return 0;
  return Math.round((positive / total) * 100);
}

/**
 * Build the Steam store URL for an App ID.
 */
export function steamStoreUrl(appId: number): string {
  return `https://store.steampowered.com/app/${appId}`;
}

/* ═══════════════════════════════════════════════════
   STEAM WEB API — Key-Required & Public Endpoints
   ═══════════════════════════════════════════════════ */

const STEAM_API_KEY = process.env.STEAM_API_KEY;

/* ───────── News Types ───────── */

export interface SteamNewsItem {
  gid: string;
  title: string;
  url: string;
  author: string;
  contents: string;        // may contain HTML/BBCode
  feedlabel: string;       // e.g. "Community Announcements"
  date: number;            // Unix timestamp
  feedname: string;
  appid: number;
  tags?: string[];
}

interface SteamNewsResponse {
  appnews: {
    appid: number;
    newsitems: SteamNewsItem[];
    count: number;
  };
}

/* ───────── Achievement Types ───────── */

export interface SteamAchievement {
  name: string;            // internal API name
  displayName: string;     // human-readable name
  description?: string;
  icon: string;            // URL to unlocked icon
  icongray: string;        // URL to locked icon
  percent: number | null;  // unknown if Steam omits this observation
}

interface SchemaForGameResponse {
  game: {
    gameName: string;
    availableGameStats?: {
      achievements?: {
        name: string;
        defaultvalue: number;
        displayName: string;
        hidden: number;
        description?: string;
        icon: string;
        icongray: string;
      }[];
    };
  };
}

interface GlobalAchievementResponse {
  achievementpercentages: {
    achievements: {
      name: string;
      percent: number | string;
    }[];
  };
}

/* ───────── News API ───────── */

/**
 * Get latest news/patch notes for a Steam game.
 * No API key required — public endpoint.
 *
 * ISteamNews/GetNewsForApp/v2
 */
export async function getSteamNews(
  appId: number,
  count = 5,
  maxLength = 500
): Promise<SteamNewsItem[]> {
  const res = await fetch(
    `${STEAM_API_BASE}/ISteamNews/GetNewsForApp/v2/?appid=${appId}&count=${count}&maxlength=${maxLength}&format=json`,
    { next: { revalidate: 1800 }, signal: AbortSignal.timeout(4500) }
  );
  if (!res.ok) throw new Error(`Steam news returned HTTP ${res.status}`);
  const data: SteamNewsResponse = await res.json();
  const feed = data?.appnews;
  if (feed?.appid !== appId || !Array.isArray(feed.newsitems))
    throw new Error("Invalid Steam news feed identity or payload");
  const seen = new Set<string>();
  const valid = feed.newsitems.filter(item => {
    if (item?.appid !== appId || typeof item.gid !== "string" || !item.gid.trim() ||
        seen.has(item.gid) || typeof item.title !== "string" || !item.title.trim() ||
        typeof item.contents !== "string" || !item.contents.trim() ||
        !Number.isSafeInteger(item.date) || item.date <= 0 || item.date > 8640000000000 ||
        typeof item.url !== "string" || !URL.canParse(item.url)) return false;
    const link = new URL(item.url);
    if (link.protocol !== "https:" || link.username || link.password) return false;
    seen.add(item.gid);
    return true;
  });
  if (feed.newsitems.length && !valid.length) throw new Error("No valid Steam news entries");
  return valid;
}

/* ───────── Achievement Stats API ───────── */

type AchievementSchemaItem = {
  name: string;
  defaultvalue: number;
  displayName: string;
  hidden: number;
  description?: string;
  icon: string;
  icongray: string;
};

// Steam Community serves achievement artwork from community_assets. Older
// schemas still return the retired steamcommunity/public host and path.
export function steamAchievementIcon(value: string | undefined, appId: number): string {
  if (!value) return '';
  // Match only the two exact Steam CDN path forms on the common path.
  // Keep the URL validator below for noncanonical but supported legacy forms.
  const direct = /^https:\/\/(?:steamcdn-a\.akamaihd\.net|cdn\.(?:akamai|cloudflare)\.steamstatic\.com|shared\.(?:akamai|fastly)\.steamstatic\.com)\/(?:steamcommunity\/public|community_assets)\/images\/apps\/(\d+)\/([a-f0-9]{40}\.(?:jpg|png))$/.exec(value);
  if (direct && Number(direct[1]) === appId) return `https://shared.akamai.steamstatic.com/community_assets/images/apps/${appId}/${direct[2]}`;
  try {
    const url = new URL(value);
    const legacy = ['steamcdn-a.akamaihd.net', 'cdn.akamai.steamstatic.com', 'cdn.cloudflare.steamstatic.com'].includes(url.hostname);
    const current = ['shared.akamai.steamstatic.com', 'shared.fastly.steamstatic.com'].includes(url.hostname);
    if ((!legacy && !current) || url.protocol !== 'https:' || url.username || url.password || url.port) return '';
    const match = url.pathname.match(/^\/(?:steamcommunity\/public|community_assets)\/images\/apps\/(\d+)\/([a-f0-9]{40}\.(?:jpg|png))$/i);
    if (!match || Number(match[1]) !== appId) return '';
    return `https://shared.akamai.steamstatic.com/community_assets/images/apps/${appId}/${match[2]}`;
  } catch {
    return '';
  }
}

/**
 * Get achievement schema (names, descriptions, icons) for a game.
 * Requires API key.
 *
 * ISteamUserStats/GetSchemaForGame/v2
 */
export async function getSteamAchievementSchema(
  appId: number
): Promise<AchievementSchemaItem[] | null> {
  if (!STEAM_API_KEY) return null;
  try {
    const res = await fetch(
      `${STEAM_API_BASE}/ISteamUserStats/GetSchemaForGame/v2/?appid=${appId}&l=english`,
      {
        // Cache dashboards display the request URL.
        headers: { "x-webapi-key": STEAM_API_KEY },
        redirect: "manual",
        signal: AbortSignal.timeout(4500),
        next: { revalidate: 86400 },
      }
    );

    if (!res.ok) return null;

    const data: SchemaForGameResponse = await res.json();
    return data?.game?.availableGameStats?.achievements ?? null;
  } catch {
    console.error(`[Steam] Failed to fetch achievement schema for ${appId}`);
    return null;
  }
}

/**
 * Get global achievement unlock percentages (public, no key required).
 *
 * ISteamUserStats/GetGlobalAchievementPercentagesForApp/v2
 */
export async function getSteamGlobalAchievements(
  appId: number, strict = false
): Promise<Map<string, number>> {
  try {
    const res = await fetch(
      `${STEAM_API_BASE}/ISteamUserStats/GetGlobalAchievementPercentagesForApp/v2/?gameid=${appId}&format=json`,
      { next: { revalidate: 3600 }, signal: AbortSignal.timeout(4500), redirect: "manual" } // cache 1h
    );

    if (!res.ok) throw new Error("Achievement observations unavailable");

    const data: GlobalAchievementResponse = await res.json();
    if (!Array.isArray(data?.achievementpercentages?.achievements)) throw new Error("Invalid observation feed");
    const map = new Map<string, number>();
    for (const a of data?.achievementpercentages?.achievements ?? []) {
      // Steam returns decimal strings as well as numbers. Reject blank,
      // malformed and out-of-range data without conflating it with zero.
      const value = typeof a.percent === "string" && /^\d+(?:\.\d+)?$/.test(a.percent)
        ? Number(a.percent) : a.percent;
      if (typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100) {
        map.set(a.name, Math.round(value * 10) / 10);
      }
    }
    return map;
  } catch {
    if (strict) throw new Error("Steam observation unavailable");
    console.error(`[Steam] Failed to fetch global achievements for ${appId}`);
    return new Map();
  }
}

/**
 * Get merged achievement data: schema + global unlock percentages.
 * Returns achievements sorted by unlock % descending.
 */
export async function getSteamAchievements(appId: number): Promise<SteamAchievement[]> {
  return (await getSteamAchievementPage(appId)).achievements;
}

export class MissingAchievementSchema extends Error {}

// A missing schema alone is ambiguous. Only an independent, matching store
// record can establish that no standalone achievement list is advertised.
export async function standaloneAchievementNotice(appId: number) {
  const game = await getSteamAppDetails(appId, true);
  if (!game || game.achievements !== undefined) return null;
  if (game.type === 'dlc' && /^[1-9]\d*$/.test(game.fullgame?.appid ?? '') && Number(game.fullgame?.appid) !== appId)
    return 'Steam lists this as DLC. Separate achievement data is unavailable.';
  if (game.type === 'game' && Array.isArray(game.categories) && game.categories.length &&
      game.categories.every(c => Number.isSafeInteger(c?.id) && c.id > 0 && c.id !== 22 &&
        typeof c.description === 'string' && c.description.trim() && !/achievement/i.test(c.description)))
    return 'The Steam store does not list achievements for this game.';
  return null;
}

export async function getSteamAchievementPage(appId: number, limit = Infinity, strict = false) {
  const [schema, percentages] = await Promise.all([
    getSteamAchievementSchema(appId),
    getSteamGlobalAchievements(appId, strict),
  ]);

  if (!schema) throw new MissingAchievementSchema("Steam achievement schema unavailable");

  // Ordering and total still span every visible achievement. Only parse
  // icon URLs and construct full rows for the requested prefix.
  const ranked = schema.filter(a => a.hidden === 0)
    .map(a => ({ a, percent: percentages.get(a.name) ?? null }))
    .sort((a, b) => (b.percent ?? -1) - (a.percent ?? -1));
  return {
    total: ranked.length,
    achievements: ranked.slice(0, limit).map(({ a, percent }) => ({
      name: a.name,
      displayName: a.displayName,
      description: a.description,
      icon: steamAchievementIcon(a.icon, appId),
      icongray: steamAchievementIcon(a.icongray, appId),
      percent,
    })),
  };
}
