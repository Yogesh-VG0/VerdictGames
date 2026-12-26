import { compactPublicCache } from './compact-public-cache';
import { editionMarker } from '@/lib/utils/provider-title.mjs';
import { editionPlatforms, reviewedNintendoEdition } from '@/lib/utils/reviewed-nintendo-release.mjs';
import { previewVerdict } from '@/lib/utils/preview-evidence';
import { purchaserSummary } from "./steam-purchaser-summary";
import { unstable_cache } from "next/cache";
import { cache } from "react";
import { withdrawnCatalogueFallback } from "@/lib/catalogue-withdrawal-fallback";
import { boundedHomepageRead, createBudgetedPublicRead, currentHomepageSignal, homepageSignal } from "@/lib/services/homepage-budget";
import { RELATED_TARGET_BUDGET_MS, RelatedDependencyError, relatedDatabaseError } from "@/lib/services/related-errors";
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
export const GAME_DOCUMENT_REVALIDATE_SECONDS = 21600;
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
const GAME_DETAIL_COLUMNS = [
  "id", "rawg_id", "igdb_id", "slug", "title", "subtitle", "cover_image", "header_image",
  "screenshots", "platforms", "genres", "tags", "developer", "publisher", "release_date",
  "release_status", "is_provisional", "is_adult", "description", "igdb_summary", "wikipedia_excerpt",
  "score", "verdict_label", "verdict_score", "confidence", "community_score", "critic_score",
  "rawg_metacritic", "rawg_rating", "steam_total_count", "review_count", "user_score", "pros", "cons",
  "monetization", "monetization_notes", "performance_notes", "steam_url", "play_store_url", "steam_app_id",
  "featured", "trending", "price_current", "price_currency", "price_lowest", "price_deal_url", "is_free",
  "current_players", "peak_players_24h", "players_updated_at", "momentum", "trailer_url", "trailer_thumbnail",
  "igdb_rating", "igdb_url", "wikipedia_url", "metacritic_url", "website_url", "reddit_url", "steam_rating_label",
  "score_source", "last_enriched_at", "enrichment_sources", "hltb_main", "hltb_extras", "hltb_completionist",
  "franchise", "is_featured_manual", "is_trending_manual",
] satisfies readonly (keyof GameRow)[];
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
  const steamAppId = editionMarker(detail.name) ? undefined : extractSteamAppId(stores, storeLinks) ?? undefined;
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
  const identity = { title: row.title, igdbId: row.igdb_id };
  const today = new Date().toISOString().slice(0, 10);
  const reviewedTiming = getReviewedReleaseTiming(row.rawg_id, row.release_date, undefined, row.steam_app_id);
  const needsReleaseEvidence = !hasKnownFullRelease(row) && (hasUnreleasedStatus(row) || row.release_status === 'early_access'
    || Boolean(reviewedTiming && hasEarlyAccessSignal(row))
    || Boolean(row.release_date && row.release_date > today));
  const steam = !publication && process.env.VERCEL_ENV
    ? purchaserSummary(row) : undefined;
  const refreshableFields = canRefreshPublishedGameFields(row);
  const optionalMobile = normalizePlatforms(row.platforms).some(platform => platform === "Android" || platform === "iOS");
  const started = performance.now();
  // The API can refresh these projections. Page and metadata use only the
  // cacheable row and reviewed local release evidence on their ISR path.
  const [projectedRow, mobileListings, releaseEvidence, activity] = includePublishedFields ? await Promise.all([
    publication ? readPublishedGameFields(row, publication) : readPublishedGameFields(row).catch(() => row),
    optionalMobile ? loadMobileListings(row.id) : [],
    needsReleaseEvidence ? readReleaseTimings([identity]).catch(() => undefined) : undefined,
    !publication && row.steam_app_id ? readLatestPlayerActivity({
      id: row.id, slug: row.slug, steamAppId: row.steam_app_id,
      playersUpdatedAt: row.players_updated_at ?? undefined,
    }).then(value => ({ value, elapsed: performance.now() - started })) : undefined,
  ]) : [row, [], undefined, undefined] as const;
  const evidence = reviewedTiming ?? releaseEvidence?.(identity, row.release_date);
  const game = withVerifiedMobileStoreUrls(mapGameRow(projectedRow), mobileListings);
  const observed = await steam;
  if (observed && game.steamAppId === observed.appId && game.id === row.id && game.slug === row.slug &&
      (!game.steamReviewSummary || observed.observedAt > game.steamReviewSummary.observedAt)) {
    game.steamReviewSummary = observed;
    game.steamReviewCount = observed.total;
    game.steamRatingLabel = observed.label;
  }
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

type CatalogueLookup = {
  record: GameRow | null;
  confirmDocumentMiss?: () => Promise<GameRow | null>;
};

const coalesceGameRecord = createRelatedReadCoalescer<CatalogueLookup>();

async function getCachedGameRecord(args: {
  slug?: string | null;
  rawgId?: number | null;
}, documentRead = false): Promise<CatalogueLookup> {
  const key = [
    "game-detail-v6",
    args.slug ?? "slug:null",
    args.rawgId != null ? `rawg:${args.rawgId}` : "rawg:null",
  ];

  // Reuse the same persisted identity across the API and the document.
  // A pending long-window lookup must never satisfy a short-window caller.
  const lifetime = documentRead ? GAME_DOCUMENT_REVALIDATE_SECONDS : GAME_DETAIL_REVALIDATE_SECONDS;
  return coalesceGameRecord(JSON.stringify([key, lifetime]), async () => {
    let pending: Promise<GameRow | null> | undefined;
    const fetchRecord = () => pending ??= fetchGameRecord(args);
    const read = (revalidate: number) => compactPublicCache(fetchRecord, key, { revalidate })();
    const record = await read(lifetime);
    if (record) return { record };

    const checkMiss = () => read(GAME_DETAIL_MISS_REVALIDATE_SECONDS);
    // An older negative may now resolve to an admitted game. Check the same
    // entry before consulting the preview provider, as on the API path.
    if (!pending) return { record: await checkMiss() };

    // A cold null used to give the first HTML 404 a six-hour lifetime.
    // Defer the short window until a real preview has also been ruled out.
    // Reuse the original source promise even if the cache drops its write.
    return documentRead ? { record, confirmDocumentMiss: checkMiss } : { record };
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
    const { record } = await getCachedGameRecord({ rawgId });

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

  const lookup = await getCachedGameRecord({ slug: lookupSlug }, !args.includePublishedFields && !args.publication);

  let { record } = lookup;
  if (record && (withdrawnGame(record.slug) || !isPublicSafeGame(record))) return restricted;
  if (args.publication && record?.slug !== requestedSlug) return missing;
  if (!record) {
    // Catalogue-only installations have no preview provider. A configured
    // provider's timeout or failure must still propagate as unavailable.
    const previewRecord = !process.env.RAWG_API_KEY ? null : rawgId != null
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

    record = await lookup.confirmDocumentMiss?.() ?? null;
    if (!record) return missing;
    if (withdrawnGame(record.slug) || !isPublicSafeGame(record)) return restricted;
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

const shareTargetSource = createBudgetedPublicRead<RelatedGameTarget | null>();
const coalesceRelatedTarget = (key: string, read: () => Promise<RelatedGameTarget | null>) =>
  shareTargetSource(key, () => boundedHomepageRead(RELATED_TARGET_BUDGET_MS, read));
const readCachedRelatedTarget = unstable_cache(
  (target: string) => coalesceRelatedTarget(target, () => fetchRelatedGameTarget(target)),
  ["related-target-v3"],
  { revalidate: 300 },
);

// The dynamic public panel is the sole consumer. Share the cache lookup
// too, so simultaneous cold panel requests schedule one persistence write.
const shareTargetLookup = createBudgetedPublicRead<RelatedGameTarget | null>();
export function loadRelatedGameTarget(slug: string): Promise<RelatedGameTarget | null> {
  const canonical = Object.hasOwn(GAME_DETAIL_SLUG_REDIRECTS, slug) ? GAME_DETAIL_SLUG_REDIRECTS[slug] : undefined;
  if (!VALID_SLUG_PATTERN.test(slug) || (GAME_DETAIL_BLOCKED_SLUGS.has(slug) && !canonical)) return Promise.resolve(null);
  if (withdrawnGame(slug) || (canonical && withdrawnGame(canonical))) return Promise.resolve(null);
  const key = canonical ?? slug;
  return shareTargetLookup(key, () => readCachedRelatedTarget(key)).then(target =>
    target && !withdrawnGame(target.slug) ? target : null);
}
