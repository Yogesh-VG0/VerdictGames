import {cardPortraits,gxAsset} from '@/lib/utils/artwork';
import { unstable_cache } from "next/cache";
import { boundedHomepageRead, homepageSignal } from "@/lib/services/homepage-budget";
import {
  getGXDeals,
  getGXTopGames,
  type GXDealEntry,
} from "@/lib/external/gxcorner";
import { savedGXFeed, gxFetchWithCache, readGXDealsSnapshot } from "@/lib/external/gx-cache";
import { getPublicSupabase, hasPublicSupabaseEnv } from "@/lib/supabase/public";
import type { GXDeal, GXFreeGame, GXTopGame } from "@/lib/types";
import { slugify, titlesMatch } from "@/lib/utils/slugify";
import { measureHomepagePhase } from "@/lib/services/homepage-timing";
import { isPublicSafeGame } from "@/lib/utils/publicSafety";
import { withdrawalRevision } from '@/lib/catalogue-withdrawal-fallback';
import { officialSlugs, verifiedFreeGames, type FreeCandidate } from './free-games';
import { readGXEntitlement, readGXOffer } from '@/lib/utils/gx-offers';
export const GX_FEEDS_REVALIDATE_SECONDS = 300;
export const GX_FEEDS_API_CACHE_CONTROL = "s-maxage=300, stale-while-revalidate=3600";

type GXMatchedGame = {
  slug: string;
  title: string | null;
  cover_image: string | null;
  header_image: string | null;
};

function gxArtwork(game: {imageCoverVertical?:{url:string}|null;imageCoverHorizontal?:{url:string}|null}, match?: GXMatchedGame) {
  const catalogue = cardPortraits(match?.cover_image, match?.header_image);
  const vertical = gxAsset(game.imageCoverVertical?.url, true);
  return {
    cover: catalogue.image ?? vertical,
    alternateCover: catalogue.image ? vertical ?? catalogue.alternate : undefined,
    wideArt: gxAsset(game.imageCoverHorizontal?.url) ?? match?.header_image ?? match?.cover_image,
  };
}

export function isGameFeed(payload: unknown): boolean {
  return Array.isArray(payload) && payload.length > 0 && payload.every(entry =>
    entry && typeof entry.id === 'string' && typeof entry.game?.title === 'string'
    && (entry.game.slug == null || typeof entry.game.slug === 'string')
    && Array.isArray(entry.game.genres) && Array.isArray(entry.game.platforms)
    && entry.game.genres.every((genre: unknown) => typeof (genre as { name?: unknown } | null)?.name === 'string')
    && entry.game.platforms.every((platform: unknown) => typeof (platform as { name?: unknown } | null)?.name === 'string'));
}

export const GX_GAME_SNAPSHOT_MAX_FRESH_MS = 60 * 60 * 1000;

async function loadMatchedGamesBySlug(slugs: string[]): Promise<Map<string, GXMatchedGame>> {
  const uniqueSlugs = Array.from(
    new Set(slugs.map((slug) => slug.trim()).filter(Boolean))
  );
  const matchedGamesBySlug = new Map<string, GXMatchedGame>();

  if (!hasPublicSupabaseEnv() || uniqueSlugs.length === 0) {
    return matchedGamesBySlug;
  }

  const supabase = getPublicSupabase();
  const { data: matchingGames } = await supabase
    .from("games")
    .select("id, slug, title, description, genres, tags, cover_image, header_image, steam_app_id, is_adult")
    .in("slug", uniqueSlugs.slice(0, 240))
    .abortSignal(AbortSignal.timeout(2200));

  for (const game of matchingGames ?? []) {
    if (!game.slug || !isPublicSafeGame(game)) {
      continue;
    }

    matchedGamesBySlug.set(game.slug, {
      slug: game.slug,
      title: typeof game.title === "string" ? game.title : null,
      cover_image: typeof game.cover_image === "string" ? game.cover_image : null,
      header_image: typeof game.header_image === "string" ? game.header_image : null,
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
    ...gxArtwork(entry.game, matchedGame),
    gameSlug: matchedGame?.slug ?? null,
    ...readGXOffer(entry),
    badge: entry.tag?.name ?? null,
    dealType: entry.dealType,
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

// The scheduled catalogue already saves Steam's exact US base-game
// classification. Do not re-fetch one store page per game on public traffic.
async function loadGXFreeToPlayUncached(): Promise<GXFreeGame[]> {
  const today = new Date().toISOString().slice(0, 10);
  const games: FreeCandidate[] = [];
  const supabase = getPublicSupabase();
  const batch = 300;
  for (let offset = 0; ; offset += batch) {
    const { data, error } = await supabase.from('games')
      .select('id,slug,title,rawg_id,igdb_id,description,genres,tags,cover_image,platforms,steam_app_id,release_status,release_date,is_provisional,is_adult,is_free,monetization,price_current,steam_total_count,current_players,players_updated_at')
      .or('and(is_free.eq.true,monetization.eq.Free,steam_app_id.gt.0,price_current.eq.0),slug.in.(' + officialSlugs.join(',') + ')')
      .lte('release_date', today).eq('is_adult',false)
      .order('steam_total_count', { ascending: false, nullsFirst: false }).order('id')
      .range(offset, offset + batch - 1).abortSignal(homepageSignal(AbortSignal.timeout(2500)));
    if (error || !data) throw error ?? new Error('Catalogue unavailable');
    games.push(...data);
    if (data.length < batch) break;
  }
  return verifiedFreeGames(games, today);
}

async function loadGXTopGamesUncached(): Promise<GXTopGame[]> {
  const { data: raw, source } = await gxFetchWithCache(
    "top_games",
    getGXTopGames, GX_GAME_SNAPSHOT_MAX_FRESH_MS, isGameFeed
  );
  if (source === "empty") throw new Error("Subscription feed temporarily unavailable");
  return mapSubscriptions(raw);
}

async function mapSubscriptions(raw: Awaited<ReturnType<typeof getGXTopGames>>) {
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
      ...gxArtwork(entry.game, matchedGame),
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
  ["gx-feeds-v6", "deals"],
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
  const { rows, fetchedAt } = await readGXDealsSnapshot();
  if (!isGameFeed(rows)) throw new Error('Invalid saved deals feed');
  const matches = new Map<string, GXMatchedGame>();
  return rows.slice(0, 20).map(entry => ({ ...mapDealEntry(entry, matches), fetchedAt }));
}

export const loadGXFreeToPlay = unstable_cache(
  async () => boundedHomepageRead(8000, loadGXFreeToPlayUncached),
  ["daily-free-v1", withdrawalRevision],
  { revalidate: 86400 }
);

export const loadGXTopGames = unstable_cache(
  async () => boundedHomepageRead(8000, loadGXTopGamesUncached),
  ["gx-feeds-v5", "top-games"],
  { revalidate: GX_FEEDS_REVALIDATE_SECONDS }
);

// No provider access or persistent cache writes from the page path.
// Keep only completed, public results, separately from request cancellation.
function recentPublic<T>(load: () => Promise<T[]>) {
  let last: {items:T[]; until:number} | undefined;
  return async () => {
    if (last && last.until > Date.now()) return last.items;
    const items = await load();
    if (items.length) last={items,until:Date.now()+300_000};
    return items;
  };
}

export const pageSubscriptions = recentPublic(async () => mapSubscriptions(
  await savedGXFeed<Awaited<ReturnType<typeof getGXTopGames>>>('top_games', GX_GAME_SNAPSHOT_MAX_FRESH_MS, isGameFeed)
));
export const pageFree = recentPublic(loadGXFreeToPlayUncached);
export const pageDeals = recentPublic(async () => {
  const deals = await savedGXFeed<GXDealEntry[]>('deals', GX_GAME_SNAPSHOT_MAX_FRESH_MS, isGameFeed);
  const matches = await loadMatchedGamesBySlug(deals.map(entry => entry.game.slug ?? ''));
  return deals.map(entry=>mapDealEntry(entry,matches));
});
