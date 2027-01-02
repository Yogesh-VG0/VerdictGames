import { gameTimes, type ObservedTimes } from './local-times';
import { getServerSupabase } from '@/lib/supabase/server';
import { matchesPurchaserOwner } from './document-contract';
import { steamReviewSummaryForApp } from '@/lib/external/steam-review-summary.mjs';
import { isLegacySharedSteamListing, disputedSteamEdition } from '../utils/steam-identity.mjs';
import { GAME_DETAIL_COLUMNS } from './document-contract';
import { compactPublicCache } from './compact-public-cache';
import { editionMarker } from '@/lib/utils/provider-title.mjs';
import { editionPlatforms, reviewedNintendoEdition } from '@/lib/utils/reviewed-nintendo-release.mjs';
import { previewVerdict } from '@/lib/utils/preview-evidence';
import {details, observedTimes} from './discovery-snapshots';
import { unstable_cache } from "next/cache";
import { cache } from "react";
import { withdrawnCatalogueFallback } from "@/lib/catalogue-withdrawal-fallback";
import { boundedHomepageRead, createBudgetedPublicRead, currentHomepageSignal, homepageSignal } from "@/lib/services/homepage-budget";
import { RelatedDependencyError, relatedDatabaseError } from "@/lib/services/related-errors";
import { createRelatedReadCoalescer } from "@/lib/services/related-read";
import { mapGameRow } from "@/lib/db/mappers";
import { getReviewedReleaseTiming, readReleaseTimings } from '@/lib/services/release-timing';
import { getReviewedStoreLaunch } from '@/lib/utils/reviewed-release-timing';
import { relatedDeveloperFor } from '@/lib/utils/related-gameplay';
import { reviewedUpcomingArtwork } from '@/lib/utils/reviewed-upcoming-artwork';
import { formatReleaseTiming, resolveReleaseTiming, type ReleaseTiming } from '@/lib/utils/release-timing';
import { hasEarlyAccessSignal, hasKnownFullRelease, hasUnreleasedStatus } from '@/lib/utils/release-status';
import {
  extractPlayStoreUrl,
  extractSteamAppId,
  getRawgGame,
  RawgNotFoundError,
  getRawgScreenshots,
  getRawgStoreLinks,
  mapRawgPlatforms,
  searchRawg,
  type RawgGameDetail,
  type RawgScreenshot,
  type RawgSearchResult,
  type RawgStoreLink,
} from "@/lib/external/rawg";
import { getPublicSupabase, hasPublicSupabaseEnv, PUBLIC_SUPABASE_FETCH_TIMEOUT_MS } from "@/lib/supabase/public";
import type { GameRow } from "@/lib/supabase/types";
import {isPublicSafeGame,isPublicSafeRawgGame} from '@/lib/utils/publicSafety';
import type { Game } from "@/lib/types";
import { normalizePlatforms } from "@/lib/utils/platform";
import { canRefreshPublishedGameFields, readLatestPlayerActivity, readPublishedGameFields, type PublicationProjection } from "@/lib/services/edge-prepared-browse";

export const GAME_DETAIL_REVALIDATE_SECONDS = 3600;
export const GAME_DOCUMENT_REVALIDATE_SECONDS = 86400;
const GAME_DETAIL_MISS_REVALIDATE_SECONDS = 60;
export const GAME_DETAIL_API_CACHE_CONTROL = `s-maxage=${GAME_DETAIL_REVALIDATE_SECONDS}, stale-while-revalidate=300`;
export const GAME_DETAIL_RAWG_ID_HEADER = "x-verdict-game-rawg-id";
export { GAME_DETAIL_SLUG_REDIRECTS } from "@/lib/utils/game-slug-redirects.mjs";
import { GAME_DETAIL_SLUG_REDIRECTS } from "@/lib/utils/game-slug-redirects.mjs";
export const GAME_DETAIL_BLOCKED_SLUGS = new Set(["grand-theft-aito-vi"]);

const VALID_SLUG_PATTERN = /^[a-z0-9-]{1,100}$/i;

// Only the public mapper and identity/release checks consume this record.
// Keep fallback descriptions and rating/observation evidence while leaving
// unused refresh state and stored generated prose out.
const gameDetailProjection = GAME_DETAIL_COLUMNS.join(",");

type MobileStoreListing = {
  store: string;
  store_url: string | null;
};

type PreviewGameRecord = {
  game: Game;
  canonicalSlug: string;
};

export type GameDetailLookupResult =
  | {
      status: "ok";
      game: Game;
      requestedSlug: string;
      canonicalSlug: string;
      shouldRedirect: boolean;
      resolvedVia: "slug" | "redirect" | "rawgId" | "preview";
      blockedRequestedSlug: boolean;
      redirectSlug: string | null;
      publishedFields?: boolean;
      refreshableFields?: boolean;
      /** Only set for a complete export. Null means this generation has no matching hub. */
      publishedDeveloperSlug?: string | null;
      edgeActivity?: NonNullable<Awaited<ReturnType<typeof readLatestPlayerActivity>>>;
      edgeActivityMs?: number;
    }
  | {
      status: "not-found" | "restricted";
      requestedSlug: string;
      blockedRequestedSlug: boolean;
      redirectSlug: string | null;
    };

function withVerifiedMobileStoreUrls(game: Game, mobileListings: readonly MobileStoreListing[]): Game {
  if (mobileListings.length === 0) {
    return game;
  }

  const nextGame = { ...game };

  for (const listing of mobileListings) {
    if (listing.store === "google_play" && listing.store_url && !nextGame.playStoreUrl) {
      nextGame.playStoreUrl = listing.store_url;
    }

    if (listing.store === "app_store" && listing.store_url && !nextGame.appStoreUrl) {
      nextGame.appStoreUrl = listing.store_url;
    }
  }

  return nextGame;
}

function humanizePreviewSlug(slug: string): string {
  return slug.replace(/-/g, " ").replace(/\s+/g, " ").trim();
}

function pickRawgPreviewCandidate(requestedSlug: string, results: RawgSearchResult[]): RawgSearchResult | null {
  // A title match cannot establish an edition. Reject ambiguous aliases.
  const matches = results.filter(result => result.slug === requestedSlug);
  return matches.length === 1 ? matches[0] : null;
}

function mapRawgPreviewGame(args: {
  detail: RawgGameDetail;
  screenshots: RawgScreenshot[];
  storeLinks: RawgStoreLink[];
  evidence?: ReleaseTiming;
}): Game {
  const { detail, screenshots, storeLinks, evidence } = args;
  const artwork = reviewedUpcomingArtwork(detail.id, detail.name);
  const today = new Date().toISOString().slice(0, 10);
  const stores = Array.isArray(detail.stores) ? detail.stores.filter(store => typeof store?.store?.name === "string"
    && (!store.url || typeof store.url === "string")) : [];
  // An itch.io or demo entry can link the commercial app. Keep them apart.
  const linkedApp = editionMarker(detail.name) ? undefined : extractSteamAppId(stores, storeLinks) ?? undefined;
  const steamAppId = detail.id === disputedSteamEdition.rawg && linkedApp === disputedSteamEdition.app ? undefined : linkedApp;
  const storefront = getReviewedStoreLaunch(detail.id, detail.released, steamAppId);
  const releaseDate = storefront?.date ?? detail.released ?? "";
  const isEarlyAccess = detail.id === 1008106 && steamAppId === 1154030 && evidence?.precision === 'day' && evidence.value > today;
  const isUpcoming = Boolean(isEarlyAccess || detail.tba && !storefront || releaseDate && releaseDate > today);
  const releaseTiming = resolveReleaseTiming(releaseDate, { upcoming: isUpcoming, tba: detail.tba && !storefront, evidence });
  const edition = reviewedNintendoEdition(detail);
  const screenshotsList = screenshots.length > 0
    ? screenshots.map((item) => item.image).filter(Boolean)
    : (Array.isArray(detail.short_screenshots) ? detail.short_screenshots : []).flatMap(item => typeof item?.image === 'string' ? [item.image] : []);
  const names = (items: { name: string }[] | null | undefined) => Array.isArray(items)
    ? items.flatMap(item => typeof item?.name === 'string' && item.name ? [item.name] : []) : [];
  const genres = names(detail.genres);

  return {
    id: `rawg-${detail.id}`,
    slug: detail.slug,
    title: detail.name,
    subtitle: detail.name_original && detail.name_original !== detail.name ? detail.name_original : undefined,
    coverImage: artwork?.portrait ?? detail.background_image ?? detail.background_image_additional ?? screenshotsList[0] ?? "",
    headerImage: artwork?.landscape ?? detail.background_image_additional ?? detail.background_image ?? screenshotsList[0] ?? "",
    screenshots: screenshotsList,
    platforms: editionPlatforms(detail, mapRawgPlatforms(Array.isArray(detail.platforms) ? detail.platforms.filter(item => typeof item?.platform?.name === 'string') : [])) as Game["platforms"],
    genres: genres.length ? genres : artwork?.genres ?? [],
    tags: names(detail.tags).slice(0, 8),
    developer: names(detail.developers).join(", ") || artwork?.developer || "",
    publisher: names(detail.publishers).join(", ") || artwork?.publisher || "",
    releaseDate,
    releaseTiming,
    releaseDateTba: releaseTiming.precision === 'tba',
    description: detail.description_raw ?? "",
    ...previewVerdict(isUpcoming),
    verdictSummary: isUpcoming
      ? releaseTiming.precision === 'tba' ? `A release date for ${detail.name} is still to be announced.`
        : `${storefront?.earlyAccess ? 'Early Access starts' : 'Release window:'} ${formatReleaseTiming(releaseTiming)}.`
      : `Preview data sourced from RAWG while verdict.games builds a full tracked page for ${detail.name}.`,
    pros: [],
    cons: [],
    monetization: "Unknown",
    performanceNotes: "",
    monetizationNotes: "",
    steamUrl: steamAppId ? `https://store.steampowered.com/app/${steamAppId}` : undefined,
    playStoreUrl: extractPlayStoreUrl(stores, storeLinks) ?? undefined,
    steamAppId,
    reviewCount: detail.ratings_count ?? 0,
    rawgId: detail.id,
    websiteUrl: edition?.url ?? detail.website ?? undefined,
    redditUrl: detail.reddit_url ?? undefined,
    metacriticUrl: detail.metacritic_url ?? undefined,
    rawgMetacritic: detail.metacritic ?? undefined,
    rawgRating: detail.rating ?? undefined,
    enrichmentSources: ["rawg"],
    isProvisional: isUpcoming,
    releaseStatus: isEarlyAccess || storefront?.earlyAccess && !isUpcoming ? "early-access" : isUpcoming ? "upcoming" : undefined,
  };
}

async function fetchRawgPreviewDetail(identity: number | string): Promise<RawgGameDetail | null> {
  try {
    const detail = await getRawgGame(identity);
    if (!detail || typeof detail.slug !== "string" || !VALID_SLUG_PATTERN.test(detail.slug)
      || typeof detail.name !== "string" || !Number.isSafeInteger(detail.id)) {
      throw new Error("Invalid RAWG game details");
    }
    if (typeof identity === 'number' ? detail.id !== identity : detail.slug !== identity) return null;
    if (!isPublicSafeRawgGame(detail) || !isPublicSafeGame({title:detail.name,description:detail.description_raw})) {
      return null;
    }

    return detail;
  } catch (error) {
    if (error instanceof RawgNotFoundError) return null;
    throw error;
  }
}

async function projectRawgPreview(detail: RawgGameDetail | null): Promise<PreviewGameRecord | null> {
  if (!detail) return null;
  // Optional requests get their own budgets after identity resolution. A
  // slow gallery cannot turn a successfully resolved preview into a failure.
  const [screenshots, storeLinks] = await Promise.all([
    boundedHomepageRead(900, () => getRawgScreenshots(detail.id)).catch(() => []),
    boundedHomepageRead(900, () => getRawgStoreLinks(detail.id)).catch(() => []),
  ]);
  return {
    game: mapRawgPreviewGame({ detail,
      screenshots: Array.isArray(screenshots) ? screenshots.filter(x => x && typeof x.image === "string") : [],
      storeLinks: Array.isArray(storeLinks) ? storeLinks.filter(x => x && typeof x.url === "string") : [],
      evidence: getReviewedReleaseTiming(detail.id, detail.released) }),
    canonicalSlug: detail.slug,
  };
}

async function getCachedRawgPreviewRecordByRawgId(rawgId: number): Promise<PreviewGameRecord | null> {
  return unstable_cache(
    async () => projectRawgPreview(await boundedHomepageRead(4500, () => fetchRawgPreviewDetail(rawgId))),
    ["game-detail-preview-v8", `rawg:${rawgId}`],
    { revalidate: 3600 }
  )();
}

async function fetchRawgPreviewDetailBySlug(slug: string): Promise<RawgGameDetail | null> {
  const direct = await fetchRawgPreviewDetail(slug);
  if (direct) return direct;
  const query = humanizePreviewSlug(slug);
  if (!query) return null;

  const searchResults = await searchRawg(query, 1, 5);
  const candidate = pickRawgPreviewCandidate(slug, searchResults.results);
  if (!candidate) return null;
  const matched = await fetchRawgPreviewDetail(candidate.id);
  return matched?.slug === slug ? matched : null;
}

async function getCachedRawgPreviewRecordBySlug(slug: string): Promise<PreviewGameRecord | null> {
  return unstable_cache(
    async () => projectRawgPreview(await boundedHomepageRead(4500, () => fetchRawgPreviewDetailBySlug(slug))),
    ["game-detail-preview-v8", `slug:${slug}`],
    { revalidate: 3600 }
  )();
}

async function fetchGameRecord(args: {
  slug?: string | null;
  rawgId?: number | null;
}): Promise<GameRow | null> {
  const supabase = getPublicSupabase();
  let row: GameRow | null = null;

  if (args.rawgId != null) {
    const { data, error } = await supabase
      .from("games")
      .select(gameDetailProjection)
      .eq("rawg_id", args.rawgId)
      .abortSignal(AbortSignal.timeout(PUBLIC_SUPABASE_FETCH_TIMEOUT_MS))
      .maybeSingle() as unknown as { data: GameRow | null; error: unknown };

    if (error) throw error;

    row = data;
  }

  if (!row && args.slug) {
    const { data, error } = await supabase
      .from("games")
      .select(gameDetailProjection)
      .eq("slug", args.slug)
      // Let the SDK see the overall deadline expire before considering a retry.
      .abortSignal(AbortSignal.timeout(PUBLIC_SUPABASE_FETCH_TIMEOUT_MS))
      .maybeSingle() as unknown as { data: GameRow | null; error: unknown };

    if (error) throw error;

    row = data;
  }

  // An invalid source response must fail revalidation and keep any existing
  // ISR document. Only a successful identity lookup can establish absence.
  if (row && (typeof row.id !== "string" || typeof row.slug !== "string" || !VALID_SLUG_PATTERN.test(row.slug)
    || typeof row.title !== "string" || !row.title.trim() || args.rawgId != null && row.rawg_id !== args.rawgId
    || args.slug && row.slug !== args.slug)) {
    throw new Error("Invalid game catalogue identity");
  }
  if (row?.igdb_id && isPublicSafeGame(row) && !withdrawnGame(row.slug)) {
    const [discovery,timing] = await Promise.all([details(row.id,row.igdb_id),observedTimes(row.id)]);
    if (timing) Object.assign(row,{timing});
    if (discovery) Object.assign(row,{discovery});
  }
  return row;
}

async function loadMobileListings(id: string): Promise<MobileStoreListing[]> {
  try {
    const { data } = await getPublicSupabase()
      .from("mobile_store_listings")
      .select("store, store_url")
      .eq("game_id", id)
      .eq("is_verified", true)
      .abortSignal(AbortSignal.timeout(1_600)) as { data: MobileStoreListing[] | null };
    return Array.isArray(data) ? data.filter(item => item && typeof item.store_url === "string") : [];
  } catch {
    return [];
  }
}

async function projectGameRecord(row: GameRow, includePublishedFields: boolean, publication?: PublicationProjection | null) {
  const identity = { id: row.id, title: row.title, igdbId: row.igdb_id };
  const today = new Date().toISOString().slice(0, 10);
  const reviewedTiming = getReviewedReleaseTiming(row.rawg_id, row.release_date, undefined, row.steam_app_id);
  const needsReleaseEvidence = !hasKnownFullRelease(row) && (hasUnreleasedStatus(row) || row.release_status === 'early_access'
    || Boolean(reviewedTiming && hasEarlyAccessSignal(row))
    || Boolean(row.release_date && row.release_date > today));
  const allowSteam = !publication && row.steam_app_id && !isLegacySharedSteamListing(row.slug, row.steam_app_id);
  const refreshableFields = canRefreshPublishedGameFields(row);
  const optionalMobile = normalizePlatforms(row.platforms).some(platform => platform === "Android" || platform === "iOS");
  const started = performance.now();
  // The API can refresh these projections. Page and metadata use only the
  // cacheable row and reviewed local release evidence on their ISR path.
  const [projectedRow, mobileListings, releaseEvidence, activity] = includePublishedFields ? await Promise.all([
    publication ? readPublishedGameFields(row, publication) : readPublishedGameFields(row).catch(() => row),
    optionalMobile ? loadMobileListings(row.id) : [],
    needsReleaseEvidence ? readReleaseTimings([identity]).catch(() => undefined) : undefined,
    allowSteam && row.steam_app_id ? readLatestPlayerActivity({
      id: row.id, slug: row.slug, steamAppId: row.steam_app_id,
      playersUpdatedAt: row.players_updated_at ?? undefined,
    }).then(value => ({ value, elapsed: performance.now() - started })) : undefined,
  ]) : [row, [], undefined, undefined] as const;
  const evidence = reviewedTiming ?? releaseEvidence?.(identity, row.release_date);
  const game = withVerifiedMobileStoreUrls(mapGameRow(projectedRow), mobileListings);
  if (!game.isPreview && row.igdb_id === projectedRow.igdb_id) game.playTimes = gameTimes(projectedRow,(row as GameRow & {timing?:ObservedTimes}).timing);
  if (!publication && row.steam_app_id === 933110 && matchesPurchaserOwner(933110,row.id,row.slug)) {
    const observation = await readSavedPurchasers().catch(() => null);
    if (observation && Date.now()-observation.observedAt <= 86_400_000) game.steamReviewSummary = observation;
  }
  // Use only the stored, scored Steam identity. Shared legacy listings must
  // never inherit the artwork of the game that replaced them.
  if (!game.headerImage && allowSteam && game.steamAppId === row.steam_app_id &&
      Number.isSafeInteger(game.steamAppId) && (game.steamAppId ?? 0)>0 && (row.steam_total_count ?? 0)>0) {
    const base = 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/'+game.steamAppId;
    game.headerImage = base+'/library_hero.jpg';
    game.heroArtworkFallback = base+'/header.jpg';
  }
  game.discovery = (row as GameRow & {discovery?: Game['discovery']}).discovery;
  if (needsReleaseEvidence) game.releaseTiming = resolveReleaseTiming(row.release_date, {
    upcoming: true,
    tba: row.release_status === 'tba' || hasEarlyAccessSignal(row) && Boolean(row.release_date && row.release_date <= today),
    evidence,
  });
  // Activity and metadata use the same stored identity and can finish in
  // parallel. Suppress activity if the final public mapper corrects the AppID.
  return { game, publishedFields: Boolean(publication) || projectedRow !== row,
    edgeActivity: game.steamAppId === row.steam_app_id ? activity?.value ?? undefined : undefined,
    edgeActivityMs: activity?.elapsed,
    refreshableFields: refreshableFields || optionalMobile || needsReleaseEvidence };
}

// Share only the actual database miss, never the long-window cache result.
const pendingSource = createRelatedReadCoalescer<GameRow | null>();
const coalesceGameRecord = createRelatedReadCoalescer<GameRow | null>();

const readSavedPurchasers = compactPublicCache(async () => {
  const { data,error } = await getServerSupabase().from('gx_cache').select('payload')
    .eq('feed_key','steam:purchasers:933110:v1').abortSignal(AbortSignal.timeout(1500)).maybeSingle();
  const value = steamReviewSummaryForApp(data?.payload,933110);
  if (error || !value?.total) throw Error('No purchaser observation');
  return value;
}, ['purchaser-reference-v1'], {revalidate: 600});

async function getCachedGameRecord(args: {
  slug?: string | null;
  rawgId?: number | null;
}, documentRead = false): Promise<GameRow | null> {
  const key = [
    "game-detail-v7",
    args.slug ?? "slug:null",
    args.rawgId != null ? `rawg:${args.rawgId}` : "rawg:null",
  ];

  // Reuse the same persisted identity across the API and the document.
  // A pending long-window lookup must never satisfy a short-window caller.
  const lifetime = documentRead ? GAME_DOCUMENT_REVALIDATE_SECONDS : GAME_DETAIL_REVALIDATE_SECONDS;
  return coalesceGameRecord(JSON.stringify([key, lifetime]), async () => {
    let queriedSource = false;
    const fetchRecord = async () => {
      queriedSource = true;
      return pendingSource(JSON.stringify(key), () => fetchGameRecord(args));
    };
    const read = (revalidate: number) => compactPublicCache(fetchRecord, key, { revalidate })();
    const record = await read(lifetime);
    if (record || queriedSource) return record;

    // A signed discovery may become visible after a visitor cached its absence.
    // Reuse the same Next cache entry and shorten its stale check only on a miss.
    return read(GAME_DETAIL_MISS_REVALIDATE_SECONDS);
  });
}

type RawgIdValue =
  | string
  | string[]
  | number
  | null
  | undefined
  | { rawgId?: string | string[] | number | null | undefined }
  | { get(name: string): string | null };

export function parseGameDetailRawgId(
  value: RawgIdValue
): number | null {
  if (value && typeof value === "object") {
    if ("get" in value && typeof value.get === "function") {
      return parseGameDetailRawgId(value.get("rawgId"));
    }

    if ("rawgId" in value) {
      return parseGameDetailRawgId(value.rawgId);
    }
  }

  const candidate = Array.isArray(value) ? value[0] : value;

  if (typeof candidate === "number") {
    return Number.isSafeInteger(candidate) && candidate > 0 ? candidate : null;
  }

  if (typeof candidate !== "string" || candidate.trim().length === 0) {
    return null;
  }

  const parsed = Number(candidate);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

export function getGameDetailRawgIdFromHeaders(
  requestHeaders: { get(name: string): string | null } | null | undefined
): number | null {
  return parseGameDetailRawgId(requestHeaders?.get(GAME_DETAIL_RAWG_ID_HEADER) ?? null);
}

// Check after cache retrieval as a RAWG id or redirect can resolve to a
// different identity from the public request path.
const withdrawnGame = (slug: string) => withdrawnCatalogueFallback('/game/' + slug) !== null;

async function loadGameDetailUncached(args: {
  slug: string;
  rawgId?: number | null;
  includePublishedFields: boolean;
  publication?: PublicationProjection | null;
}): Promise<GameDetailLookupResult> {
  const requestedSlug = args.slug;
  const redirectSlug = Object.hasOwn(GAME_DETAIL_SLUG_REDIRECTS, requestedSlug) ? GAME_DETAIL_SLUG_REDIRECTS[requestedSlug] : null;
  const blockedRequestedSlug = GAME_DETAIL_BLOCKED_SLUGS.has(requestedSlug);
  const rawgId = args.rawgId != null && Number.isFinite(args.rawgId) ? args.rawgId : null;

  const missing = { status: "not-found" as const, requestedSlug, blockedRequestedSlug, redirectSlug };
  const restricted = { ...missing, status: "restricted" as const };
  if (!VALID_SLUG_PATTERN.test(requestedSlug)) return missing;
  if (withdrawnGame(requestedSlug) || (redirectSlug && withdrawnGame(redirectSlug))) return restricted;
  if (blockedRequestedSlug && !redirectSlug) return restricted;
  if (args.publication && (redirectSlug || rawgId != null)) return missing;

  if (rawgId != null && !blockedRequestedSlug && !redirectSlug) {
    const record = await getCachedGameRecord({ rawgId });

    if (record) {
      if (withdrawnGame(record.slug) || !isPublicSafeGame(record)) return restricted;
      const projection = await projectGameRecord(record, args.includePublishedFields, args.publication);
      const { game } = projection;
      return {
        status: "ok",
        ...projection,
        requestedSlug,
        canonicalSlug: game.slug,
        shouldRedirect: game.slug !== requestedSlug,
        resolvedVia: "rawgId",
        blockedRequestedSlug,
        redirectSlug,
      };
    }
  }

  const lookupSlug = redirectSlug ?? requestedSlug;

  if (!VALID_SLUG_PATTERN.test(lookupSlug)) {
    return {
      status: "not-found",
      requestedSlug,
      blockedRequestedSlug,
      redirectSlug,
    };
  }

  const record = await getCachedGameRecord({ slug: lookupSlug }, !args.includePublishedFields && !args.publication);

  if (record && (withdrawnGame(record.slug) || !isPublicSafeGame(record))) return restricted;
  if (args.publication && record?.slug !== requestedSlug) return missing;
  if (!record) {
    // Catalogue-only installations have no preview provider. A configured
    // provider's timeout or failure must still propagate as unavailable.
    if (process.env.NODE_ENV === 'production' || !process.env.RAWG_API_KEY) return missing;
    const previewRecord = rawgId != null
      ? await getCachedRawgPreviewRecordByRawgId(rawgId)
      : await getCachedRawgPreviewRecordBySlug(lookupSlug);

    if (previewRecord) {
      if (withdrawnGame(previewRecord.canonicalSlug)) return restricted;
      return {
        status: "ok",
        game: previewRecord.game,
        requestedSlug,
        canonicalSlug: previewRecord.canonicalSlug,
        shouldRedirect: previewRecord.canonicalSlug !== requestedSlug,
        resolvedVia: "preview",
        blockedRequestedSlug,
        redirectSlug,
      };
    }

    return {
      status: "not-found",
      requestedSlug,
      blockedRequestedSlug,
      redirectSlug,
    };
  }

  const projection = await projectGameRecord(record, args.includePublishedFields, args.publication);
  const { game } = projection;

  return {
    status: "ok",
    ...projection,
    requestedSlug,
    canonicalSlug: game.slug,
    shouldRedirect: game.slug !== requestedSlug,
    resolvedVia: redirectSlug ? "redirect" : "slug",
    blockedRequestedSlug,
    redirectSlug,
  };
}

// Metadata and the page share one lookup per render, including cache misses.
const memoizedGameDetail = cache((slug: string, rawgId: number | null | undefined, includePublishedFields: boolean) =>
  loadGameDetailUncached({ slug, rawgId, includePublishedFields }));
export function loadGameDetail(args: { slug: string; rawgId?: number | null; includePublishedFields?: boolean; publication?: PublicationProjection | null }) {
  if (args.publication) return loadGameDetailUncached({ ...args, includePublishedFields: true });
  return memoizedGameDetail(args.slug, args.rawgId, args.includePublishedFields ?? true);
}

export type RelatedGameTarget = Pick<Game,
  "id" | "slug" | "title" | "genres" | "tags" | "platforms" | "developer" | "publisher" | "franchise" | "releaseDate" | "isPreview"
>;

async function fetchRelatedGameTarget(slug: string): Promise<RelatedGameTarget | null> {
  if (hasPublicSupabaseEnv()) {
    const signal = AbortSignal.timeout(2_200);
    const overall = currentHomepageSignal();
    const { data, error } = await getPublicSupabase().from("games")
      .select("id,slug,title,genres,tags,platforms,developer,publisher,franchise,release_date,description,steam_app_id,is_adult")
      .eq("slug", slug).abortSignal(homepageSignal(signal)).maybeSingle()
      .then(result => result, error => { throw relatedDatabaseError(error, signal, overall); });
    if (error) throw relatedDatabaseError(error, signal, overall);
    if (data) {
      const row = data as GameRow;
      if (!isPublicSafeGame(row)) return null;
      return {
        id: row.id, slug: row.slug, title: row.title, genres: row.genres, tags: row.tags,
        platforms: normalizePlatforms(row.platforms as string[]), developer: relatedDeveloperFor(row), publisher: row.publisher,
        franchise: row.franchise ?? undefined, releaseDate: row.release_date ?? "",
      };
    }
  }

  try {
    if (process.env.NODE_ENV === 'production') return null;
    const preview = await getCachedRawgPreviewRecordBySlug(slug);
    if (!preview) return null;
    const { id, title, genres, tags, platforms, developer, publisher, franchise, releaseDate } = preview.game;
    return { id, slug: preview.canonicalSlug, title, genres, tags, platforms, developer, publisher, franchise, releaseDate, isPreview: true };
  } catch {
    const overall = currentHomepageSignal();
    if (overall?.aborted) throw overall.reason;
    throw new RelatedDependencyError("provider-failure");
  }
}

const coalesceRelatedTarget = createBudgetedPublicRead<RelatedGameTarget | null>();
const readCachedRelatedTarget = unstable_cache(
  (target: string) => coalesceRelatedTarget(target, () => fetchRelatedGameTarget(target)),
  ["related-target-v3"],
  { revalidate: 300 },
);

export function loadRelatedGameTarget(slug: string): Promise<RelatedGameTarget | null> {
  const canonical = Object.hasOwn(GAME_DETAIL_SLUG_REDIRECTS, slug) ? GAME_DETAIL_SLUG_REDIRECTS[slug] : undefined;
  if (!VALID_SLUG_PATTERN.test(slug) || (GAME_DETAIL_BLOCKED_SLUGS.has(slug) && !canonical)) return Promise.resolve(null);
  if (withdrawnGame(slug) || (canonical && withdrawnGame(canonical))) return Promise.resolve(null);
  return readCachedRelatedTarget(canonical ?? slug).then(target =>
    target && !withdrawnGame(target.slug) ? target : null);
}
