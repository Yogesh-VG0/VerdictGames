import { unstable_cache } from "next/cache";
import { boundedHomepageRead, homepageSignal } from "@/lib/services/homepage-budget";
import {
  getGXDeals,
  getGXFreeToPlay,
  getGXTopGames,
  type GXDealEntry,
  type GXGameListEntry,
} from "@/lib/external/gxcorner";
import { gxFetchWithCache, readGXDealsSnapshot } from "@/lib/external/gx-cache";
import { getPublicSupabase, hasPublicSupabaseEnv } from "@/lib/supabase/public";
import type { GXDeal, GXFreeGame, GXTopGame } from "@/lib/types";
import { slugify, titlesMatch } from "@/lib/utils/slugify";
import { measureHomepagePhase } from "@/lib/services/homepage-timing";
import { isPublicSafeGame } from "@/lib/utils/publicSafety";
import { hasSteamAdultOnlyDescriptor } from "@/lib/utils/public-safety.mjs";
import { readGXEntitlement, readGXOffer } from '@/lib/utils/gx-offers';
import { hasUnreleasedStatus } from '@/lib/utils/release-status';
import { reviewedGameMetadata } from '@/lib/utils/reviewed-game-metadata.mjs';
import { isPrimaryDiscoveryGame } from '@/lib/utils/discovery';
import { isLegacySharedSteamListing } from '@/lib/utils/steam-identity.mjs';
import { getSteamAppDetails } from '@/lib/external/steam';

export const GX_FEEDS_REVALIDATE_SECONDS = 300;
export const GX_FEEDS_API_CACHE_CONTROL = "s-maxage=300, stale-while-revalidate=3600";

type GXMatchedGame = {
  slug: string;
  title: string | null;
  cover_image: string | null;
  header_image: string | null;
  free: boolean;
  steamAppId: number | null;
};

function preferCanonicalCover(feedCover: string | null, matchedGame?: GXMatchedGame | null): string | null {
  return matchedGame?.cover_image || matchedGame?.header_image || feedCover;
}

function isGameFeed(payload: unknown): boolean {
  return Array.isArray(payload) && payload.every(entry =>
    entry && typeof entry.id === 'string' && typeof entry.game?.title === 'string'
    && (entry.game.slug == null || typeof entry.game.slug === 'string')
    && Array.isArray(entry.game.genres) && Array.isArray(entry.game.platforms)
    && entry.game.genres.every((genre: unknown) => typeof (genre as { name?: unknown } | null)?.name === 'string')
    && entry.game.platforms.every((platform: unknown) => typeof (platform as { name?: unknown } | null)?.name === 'string'));
}

export const GX_GAME_SNAPSHOT_MAX_FRESH_MS = 60 * 60 * 1000;

async function loadMatchedGamesBySlug(slugs: string[], requireCatalogue = false): Promise<Map<string, GXMatchedGame>> {
  const uniqueSlugs = Array.from(
    new Set(slugs.map((slug) => slug.trim()).filter(Boolean))
  );
  const matchedGamesBySlug = new Map<string, GXMatchedGame>();

  if (requireCatalogue && !hasPublicSupabaseEnv()) throw new Error('Free-to-play catalogue is unavailable');
  if (!hasPublicSupabaseEnv() || uniqueSlugs.length === 0) {
    return matchedGamesBySlug;
  }

  const supabase = getPublicSupabase();
  const today = new Date().toISOString().slice(0, 10);
  const { data: matchingGames, error } = await supabase
    .from("games")
    .select("id, slug, title, description, genres, tags, cover_image, header_image, is_free, steam_app_id, release_date, release_status, is_provisional, monetization")
    .in("slug", uniqueSlugs.slice(0, 240))
    .abortSignal(AbortSignal.timeout(2200));
  if (requireCatalogue && error) throw error;

  for (const game of matchingGames ?? []) {
    if (!game.slug || !isPublicSafeGame(game)) {
      continue;
    }
    const reviewed = { ...game, ...reviewedGameMetadata(game) };

    matchedGamesBySlug.set(game.slug, {
      slug: game.slug,
      title: typeof game.title === "string" ? game.title : null,
      cover_image: typeof game.cover_image === "string" ? game.cover_image : null,
      header_image: typeof game.header_image === "string" ? game.header_image : null,
      free: reviewed.is_free === true && Boolean(game.release_date && game.release_date <= today) &&
        !game.is_provisional && !hasUnreleasedStatus(game),
      steamAppId: game.steam_app_id,
    });
  }

  return matchedGamesBySlug;
}

function mapDealEntry(entry: GXDealEntry, matchedGamesBySlug: Map<string, GXMatchedGame>): GXDeal {
  const sourceSlug = entry.game.slug?.trim() ?? null;
  const candidate = sourceSlug ? matchedGamesBySlug.get(sourceSlug) : undefined;
  const matchedGame = candidate?.title && titlesMatch(candidate.title, entry.game.title) ? candidate : undefined;

  return {
    id: entry.id,
    title: entry.game.title,
    cover: preferCanonicalCover(entry.game.imageCoverVertical?.url ?? null, matchedGame),
    gameSlug: matchedGame?.slug ?? null,
    ...readGXOffer(entry),
    badge: entry.tag?.name ?? null,
    dealType: entry.dealType,
    genres: entry.game.genres.map((genre) => genre.name),
    platforms: entry.game.platforms.map((platform) => platform.name),
  };
}

function mapFreeGameEntry(entry: GXGameListEntry, matchedGamesBySlug: Map<string, GXMatchedGame>): GXFreeGame | null {
  const sourceSlug = entry.game.slug?.trim() ?? null;
  const candidate = sourceSlug ? matchedGamesBySlug.get(sourceSlug) : undefined;
  const matchedGame = candidate?.title && titlesMatch(candidate.title, entry.game.title) ? candidate : undefined;
  const promotion = [entry.game.title, entry.tag?.name, entry.subTag?.name, entry.cta?.label].join(' ');
  if (!matchedGame?.free || !matchedGame.steamAppId || isLegacySharedSteamListing(matchedGame.slug, matchedGame.steamAppId)
    || /\b(?:demo|trial|free weekend|playtest|closed beta|register|sign up|pre.order|soundtrack|dlc)\b/i.test(promotion)) return null;

  return {
    id: entry.id,
    title: entry.game.title,
    cover: preferCanonicalCover(entry.game.imageCoverVertical?.url ?? null, matchedGame),
    gameSlug: matchedGame.slug,
    url: matchedGame.steamAppId ? `https://store.steampowered.com/app/${matchedGame.steamAppId}/` : null,
    ctaLabel: matchedGame.steamAppId ? 'Play on Steam' : null,
    genres: entry.game.genres.map((genre) => genre.name),
    platforms: entry.game.platforms.map((platform) => platform.name),
  };
}

async function loadGXDealsUncached() {
  const { data: raw, source, fetchedAt } = await gxFetchWithCache(
    "deals",
    getGXDeals, GX_GAME_SNAPSHOT_MAX_FRESH_MS, isGameFeed
  );
  if (source === "empty") throw new Error("Deals feed temporarily unavailable");
  const matchedGamesBySlug = await measureHomepagePhase('candidate_hydration', () =>
    loadMatchedGamesBySlug(raw.map((entry) => entry.game.slug ?? "")));

  return { data: raw.map((entry) => mapDealEntry(entry, matchedGamesBySlug)), source, fetchedAt };
}

async function loadGXFreeToPlayUncached(): Promise<GXFreeGame[]> {
  const { data: raw, source } = await gxFetchWithCache(
    "free_to_play",
    getGXFreeToPlay, GX_GAME_SNAPSHOT_MAX_FRESH_MS, isGameFeed
  );
  const matchedGamesBySlug = await loadMatchedGamesBySlug(
    raw.map((entry) => entry.game.slug ?? ""), true,
  );

  const curated = new Map<string, GXFreeGame>();
  for (const entry of raw) {
    const game = mapFreeGameEntry(entry, matchedGamesBySlug);
    if (game?.url && !curated.has(game.url)) curated.set(game.url, game);
  }
  const today = new Date().toISOString().slice(0, 10);
  // Catalogue and GX flags are a shortlist only. A free weekend or an outdated
  // flag is insufficient to call the current Steam base game free.
  const fallback = await getPublicSupabase().from('games')
    .select('id,slug,title,description,genres,tags,cover_image,platforms,steam_app_id,release_status,is_provisional')
    .eq('is_free', true).eq('monetization', 'Free').not('steam_app_id', 'is', null)
    .not('cover_image', 'is', null).neq('cover_image', '').lte('release_date', today).gte('steam_total_count', 1000)
    .order('steam_total_count', { ascending: false }).order('id').limit(32)
    .abortSignal(homepageSignal(AbortSignal.timeout(1900)));
  for (const row of fallback.data ?? []) {
    if (curated.size >= 32) break;
    if (!row.steam_app_id || row.is_provisional || hasUnreleasedStatus(row) || !isPublicSafeGame(row)
      || !isPrimaryDiscoveryGame(row) || isLegacySharedSteamListing(row.slug, row.steam_app_id)) continue;
    const url = `https://store.steampowered.com/app/${row.steam_app_id}/`;
    if (curated.has(url)) continue;
    const game = { ...row, ...reviewedGameMetadata(row) };
    curated.set(url, { id: row.id, title: row.title, cover: row.cover_image, gameSlug: row.slug,
      url, ctaLabel: 'Play on Steam', genres: row.genres ?? [], platforms: game.platforms ?? [] });
  }
  const shortlist = [...curated.values()].slice(0, 32);
  const admitted: GXFreeGame[] = [];
  let providerRead = false;
  for (let index = 0; index < shortlist.length && admitted.length < 20; index += 8) {
    const batch = await Promise.all(shortlist.slice(index, index + 8).map(async game => {
      const appId = Number(game.url?.match(/^https:\/\/store\.steampowered\.com\/app\/(\d+)\/$/)?.[1]);
      if (!Number.isSafeInteger(appId) || appId <= 0) return null;
      const store = await getSteamAppDetails(appId);
      if (store?.steam_appid !== appId || store.type !== 'game') return null;
      providerRead = true;
      return !hasSteamAdultOnlyDescriptor(store, appId) && store.is_free === true && store.release_date?.coming_soon === false ? game : null;
    }));
    admitted.push(...batch.filter(game => game !== null));
  }
  if (!admitted.length && (source === 'empty' || fallback.error || shortlist.length && !providerRead)) {
    throw new Error("Free-to-play feed temporarily unavailable");
  }
  return admitted.slice(0, 20);
}

async function loadGXTopGamesUncached(): Promise<GXTopGame[]> {
  const { data: raw, source } = await gxFetchWithCache(
    "top_games",
    getGXTopGames, GX_GAME_SNAPSHOT_MAX_FRESH_MS, isGameFeed
  );
  if (source === "empty") throw new Error("Subscription feed temporarily unavailable");
  const subscriptions = raw.flatMap(entry => {
    const entitlement = readGXEntitlement(entry);
    return entitlement ? [{ entry, entitlement }] : [];
  });
  const candidateSlugs = Array.from(
    new Set(
      subscriptions.flatMap(({ entry }) => {
        const sourceSlug = entry.game.slug?.trim();
        const titleSlug = slugify(entry.game.title);
        return [sourceSlug, titleSlug].filter((slug): slug is string => Boolean(slug));
      })
    )
  );
  const matchedGamesBySlug = await loadMatchedGamesBySlug(candidateSlugs);

  return subscriptions.map(({ entry, entitlement }) => {
    const sourceSlug = entry.game.slug?.trim() ?? null;
    const titleSlug = slugify(entry.game.title);
    const sourceMatch = sourceSlug ? matchedGamesBySlug.get(sourceSlug) : undefined;
    const titleMatch = titleSlug ? matchedGamesBySlug.get(titleSlug) : undefined;
    const verifiedSlug = (sourceMatch?.title && titlesMatch(sourceMatch.title, entry.game.title) ? sourceMatch.slug : null)
      ?? (titleMatch?.title && titlesMatch(titleMatch.title, entry.game.title) ? titleMatch.slug : null);
    const matchedGame = verifiedSlug
      ? matchedGamesBySlug.get(verifiedSlug)
      : undefined;

    return {
      id: entry.id,
      title: entry.game.title,
      cover: preferCanonicalCover(entry.game.imageCoverVertical?.url ?? null, matchedGame),
      gameSlug: verifiedSlug,
      url: entry.url,
      ...entitlement,
      serviceColor: entry.store?.color ?? null,
      genres: entry.game.genres.map((genre) => genre.name),
      platforms: entry.game.platforms.map((platform) => platform.name),
    };
  });
}

const cachedDeals = unstable_cache(
  async (cacheInterval: number) => {
    void cacheInterval; // Used only by the Next.js cache key.
    return boundedHomepageRead(8000, loadGXDealsUncached);
  },
  ["gx-feeds-v5", "deals"],
  { revalidate: GX_FEEDS_REVALIDATE_SECONDS }
);

export function loadGXDeals() {
  // The durable snapshot still gates upstream calls. Recheck it on the
  // first visit in each interval even after hours without traffic.
  return cachedDeals(Math.floor(Date.now() / (1000 * GX_FEEDS_REVALIDATE_SECONDS)));
}

// The homepage can use the durable feed as-is. Dedicated Deals retains live
// refresh and canonical game-link hydration through its current entry point.
export async function loadHomepageDeals(): Promise<GXDeal[]> {
  const rows = await readGXDealsSnapshot();
  const matches = new Map<string, GXMatchedGame>();
  return rows.slice(0, 20).map(entry => mapDealEntry(entry, matches));
}

export const loadGXFreeToPlay = unstable_cache(
  async () => boundedHomepageRead(8000, loadGXFreeToPlayUncached),
  ["gx-feeds-v5", "verified-free-to-play"],
  { revalidate: 1800 }
);

export const loadGXTopGames = unstable_cache(
  async () => boundedHomepageRead(8000, loadGXTopGamesUncached),
  ["gx-feeds-v3", "top-games"],
  { revalidate: GX_FEEDS_REVALIDATE_SECONDS }
);
