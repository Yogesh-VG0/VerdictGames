import { evidenceRank } from '@/lib/utils/ranking-evidence.mjs';
import { savedChartTypes } from './saved-chart-types';
import { eligibleForChart } from '../utils/chart-content.mjs';
import { createHash } from 'node:crypto';
import { compactPublicCache } from './compact-public-cache';
import { movedReleases } from '../utils/store-release-history.mjs';
import { createHomepageSlots } from '@/lib/services/homepage-slots';
import { withdrawnCatalogueFallback } from '@/lib/catalogue-withdrawal-fallback';
import { isLegacySharedSteamListing } from '@/lib/utils/steam-identity.mjs';
import { PLAYER_ACTIVITY_FRESH_MS, getFreshPlayerSignals, hasBrowseTrendingSignal, isPremiumTrendingCandidate } from '@/lib/utils/trending';
import { homepageReleaseWindow, selectHomepageNewReleases } from '@/lib/services/homepage-releases';
import { matchReviewedCatalogueRelease, matchReviewedPendingCatalogueRelease } from './reviewed-catalogue-releases';
/**
 * VERDICT.GAMES — Homepage Service Layer
 *
 * Shared game-fetching logic used by both the /api/homepage aggregator
 * and the individual /api/games/* routes. No internal HTTP calls —
 * hits Supabase directly for minimal latency.
 *
 * ─── Section Contracts ───────────────────────────────────────────
 * Hero:          Editorial + high-quality, visually stunning games
 * Trending:      Observed growth, player activity, established activity and editorial picks
 * Top Rated:     Confidence-weighted best-scored recent games
 * New Releases:  Recent releases ranked by quality and verified interest
 * Upcoming:      Chronological upcoming/confirmed releases
 * Recently Added:Newly ingested games that pass readiness
 * Recommendations:Anonymous high-quality discovery (homepage)
 *
 * ─── Invariants ──────────────────────────────────────────────────
 * • Quality scoring ≠ surface readiness (never conflated)
 * • Every public rail output passes isSurfaceReady('homepageRail')
 * • Shared homepage rails prefer unique appearances and enforce per-rail repeat budgets.
 * • Hero/Featured is NEVER derived from trending. Only from is_featured_manual + auto pool.
 */

import { unstable_cache } from "next/cache";
import { HOME_DOCUMENT_SECONDS } from "./homepage-isr";
import { getPublicSupabase } from "@/lib/supabase/public";
import { readPublishedOnly } from '@/lib/services/upcoming-snapshot';
import { readHomepageReleaseRanking } from '@/lib/services/community-ranking';
import {hasEarlyAccessSignal,hasUnreleasedStatus,hasKnownFullRelease,hasUnavailableStatus} from '@/lib/utils/release-status';
import { getDiscoveryCanonicalTitle, isPrimaryDiscoveryGame } from '@/lib/utils/discovery';
import { mapGameRow } from "@/lib/db/mappers";
import { GAME_CARD_COLUMNS_WITH_DESC, REVIEWED_CARD_COLUMNS_WITH_DESC } from "@/lib/db/columns";
import { admitCataloguePayload, coalesceCatalogueRead, IncompleteCatalogueRead, readCachedCatalogue } from '@/lib/db/cached-catalogue';
import { measureHomepagePhase, startHomepagePhase } from '@/lib/services/homepage-timing';
import { boundedHomepageRead, renderingCachedHome, currentHomepageSignal } from '@/lib/services/homepage-budget';
import { isFutureDate } from "@/lib/utils";
import {
  filterQualityGames,
  confidenceWeightedScore,
  getCriticSourceCount,
  getEvidenceReviewCount,
  hasStrongCriticEvidence,
  isQualityGame,
  isSurfaceReady,
} from "@/lib/utils/quality";
import { isPublicSafeGame } from "@/lib/utils/publicSafety";
import { hasUsableCardImage } from "@/lib/utils/mediaReadiness";
import { dedupePublicCanonicalRows, getPublicCanonicalGroup } from "@/lib/utils/publicCanonical";
import { diversifyRecommendations, removeRecommendationVariants, withoutShownEditions } from '@/lib/utils/recommendation-selection';
import type { ReleaseTiming } from '@/lib/utils/release-timing';
import { getHomepageHeroScore, hasRecentHeroActivity, hasWideHeroArtwork, isHomepageHeroAutoCandidate, selectHeroDiscoveryCandidates } from "@/lib/utils/homepageHero";
import { cardPortraits } from '@/lib/utils/artwork';
import { isPremiumHeroArtwork, reviewedHeroArtwork } from '@/lib/utils/artwork-policy.mjs';
import {
  ESTABLISHED_STEAM_REVIEWS, PLAYER_MOMENTUM_LOOKBACK_MS, PLAYER_POPULARITY_MINIMUM,
  homeActivityPreview,
} from "@/lib/services/homepage-popularity";
import type { GameRow } from "@/lib/supabase/types";
import type { Game, GXDeal } from "@/lib/types";

/* ═══════════════════════════════════════════════════
   Homepage Recency Helpers
   Keep home feeling current — old classics belong on
   explore/search/top-rated pages, not the homepage.
   ═══════════════════════════════════════════════════ */

const HOMEPAGE_TRENDING_MONTHS = 60;
const HOMEPAGE_TOP_RATED_MONTHS = 24;
const HOMEPAGE_TOP_RATED_FALLBACK_MONTHS = 60; // Widened from 36 to 60
const HOMEPAGE_TOP_RATED_EVERGREEN_MONTHS = 180;
const HOMEPAGE_HERO_TARGET = 13;
const HOMEPAGE_RAIL_TARGET = 20;
const HOMEPAGE_MOST_ANTICIPATED_TARGET = 20;
const HOMEPAGE_PRIORITY_FLOOR = 8;
const HOMEPAGE_HERO_FETCH_TARGET = 20;
const HOMEPAGE_SECTION_FETCH_TARGET = HOMEPAGE_RAIL_TARGET * 5;
const HOMEPAGE_TOP_RATED_FETCH_TARGET = 180;
const HOMEPAGE_TOP_RATED_EVERGREEN_FETCH_TARGET = 240;
const HOMEPAGE_QUERY_MIN_ROWS = 60;
const HOMEPAGE_QUERY_MAX_ROWS = 120;

function monthsAgoISO(months: number): string {
  const d = new Date();
  d.setMonth(d.getMonth() - months);
  return d.toISOString().slice(0, 10);
}

function isRecentEnoughForHome(row: GameRow, months: number): boolean {
  if (!row.release_date) return false;
  return row.release_date >= monthsAgoISO(months);
}

function getHomepageReleaseAgeDays(value: string | null | undefined): number {
  if (!value) {
    return Number.POSITIVE_INFINITY;
  }

  const normalizedValue = /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? `${value}T00:00:00Z`
    : /^\d{4}$/.test(value)
      ? `${value}-01-01T00:00:00Z`
      : value;
  const timestamp = new Date(normalizedValue).getTime();

  if (!Number.isFinite(timestamp)) {
    return Number.POSITIVE_INFINITY;
  }

  return (Date.now() - timestamp) / 86400000;
}

function getHomepageQueryFetchLimit(limit: number, multiplier = 4): number {
  return Math.min(Math.max(limit * multiplier, HOMEPAGE_QUERY_MIN_ROWS), HOMEPAGE_QUERY_MAX_ROWS);
}

export function isHomepageTrendingEligible(row: GameRow): boolean {
  const currentPlayers = homepageActivity(row).players;
  const momentum = homepageActivity(row).momentum;
  const ageDays = getHomepageReleaseAgeDays(row.release_date);
  const hasSharedTrendingSignal = hasBrowseTrendingSignal(row);

  if (row.is_trending_manual ?? false) {
    return true;
  }

  if (!hasSharedTrendingSignal) {
    return false;
  }

  if (ageDays > 365 * 4) {
    return ((row.trending ?? false) && currentPlayers >= 22000 && momentum >= 0.07)
      || (currentPlayers >= 26000 && momentum >= 0.08);
  }

  if (ageDays > 365 * 3) {
    return ((row.trending ?? false) && currentPlayers >= 17000 && momentum >= 0.06)
      || (currentPlayers >= 22000 && momentum >= 0.06);
  }

  if (isRecentEnoughForHome(row, HOMEPAGE_TRENDING_MONTHS)) {
    return true;
  }

  return ((row.trending ?? false) && currentPlayers >= 12000 && momentum >= 0.04)
    || (ageDays <= 730 && currentPlayers >= 8000 && momentum >= 0.05)
    || (currentPlayers >= 18000 && momentum >= 0.05)
    || (ageDays <= 365 * 3 && momentum >= 0.14 && currentPlayers >= 700);
}

function deduplicateBySteamAppId(games: GameRow[]): GameRow[] {
  return dedupePublicCanonicalRows(games);
}

/* ═══════════════════════════════════════════════════
   Genre Diversity Helper
   Caps how many games from one primary genre can appear
   ═══════════════════════════════════════════════════ */

function applyGenreDiversity(rows: GameRow[], limit: number, maxPerGenre: number): GameRow[] {
  const genreCounts = new Map<string, number>();
  const picks: GameRow[] = [];
  const overflow: GameRow[] = [];

  for (const row of rows) {
    if (picks.length >= limit) break;
    const primary = (row.genres?.[0] ?? "unknown").toLowerCase();
    const count = genreCounts.get(primary) ?? 0;
    if (count < maxPerGenre) {
      genreCounts.set(primary, count + 1);
      picks.push(row);
    } else {
      overflow.push(row);
    }
  }

  // Fill remaining from overflow (genre limits exceeded, but need more games)
  if (picks.length < limit) {
    const pickIds = new Set(picks.map((p) => p.id));
    for (const row of overflow) {
      if (picks.length >= limit) break;
      if (!pickIds.has(row.id)) picks.push(row);
    }
  }

  return picks;
}

function homepageActivity(row: GameRow) {
  if (!row.steam_app_id || isLegacySharedSteamListing(row.slug, row.steam_app_id)) return { players: 0, momentum: 0 };
  return getFreshPlayerSignals(row);
}

export function getHomepageTopRatedScore(row: GameRow): number {
  const qualityScore = confidenceWeightedScore(row);
  const evidenceReviewCount = getEvidenceReviewCount(row);
  const criticSources = getCriticSourceCount(row);
  const currentPlayers = homepageActivity(row).players;
  const reviewScore = Math.min(14, Math.log10(evidenceReviewCount + 1) * 3.1);
  const activityScore = Math.min(16, Math.log10(currentPlayers + 1) * 4);
  const ageDays = getHomepageReleaseAgeDays(row.release_date);
  const recencyScore = ageDays <= 90
    ? 14
    : ageDays <= 180
      ? 10
    : ageDays <= 365
        ? 6
        : ageDays <= 730
          ? 2
          : 0;
  const criticBonus = criticSources >= 2 ? 4 : criticSources === 1 ? 1.5 : 0;
  // Each signal contributes once. Missing or stale Steam observations confer
  // no bonus and must not penalize games without Steam coverage.
  return qualityScore + reviewScore + activityScore + recencyScore + criticBonus;
}

function getHomepageTopRatedEvidenceTier(row: GameRow): number {
  const evidenceReviewCount = getEvidenceReviewCount(row);
  const currentPlayers = homepageActivity(row).players;

  if (
    evidenceReviewCount >= 50000
    || (evidenceReviewCount >= 10000 && currentPlayers >= 250)
    || (evidenceReviewCount >= 5000 && currentPlayers >= 750)
    || hasStrongCriticEvidence(row)
  ) {
    return 2;
  }

  if (
    evidenceReviewCount >= 10000
    || (evidenceReviewCount >= 5000 && currentPlayers >= 250)
    || (evidenceReviewCount >= 2500 && currentPlayers >= 500)
    || hasStrongCriticEvidence(row)
  ) {
    return 1;
  }

  return 0;
}

export function isHomepageTopRatedEligible(row: GameRow): boolean {
  const evidenceReviewCount = getEvidenceReviewCount(row);
  const currentPlayers = homepageActivity(row).players;
  const ageDays = getHomepageReleaseAgeDays(row.release_date);

  if (ageDays <= 120 && currentPlayers < 450 && evidenceReviewCount < 50000) {
    return false;
  }

  if (ageDays > 120 && ageDays <= 365 && currentPlayers < 650 && evidenceReviewCount < 100000) {
    return false;
  }

  if (ageDays > 365 && currentPlayers < 1000 && evidenceReviewCount < 200000) {
    return false;
  }

  if (evidenceReviewCount >= 300000) {
    return currentPlayers >= 500 || ageDays <= 60;
  }

  if (evidenceReviewCount >= 100000) {
    return currentPlayers >= (ageDays > 365 ? 1000 : ageDays > 120 ? 650 : 400)
      || ageDays <= 45;
  }

  if (evidenceReviewCount >= 50000) {
    return currentPlayers >= (ageDays > 365 ? 1400 : ageDays > 120 ? 850 : 500);
  }

  if (ageDays <= 120 && evidenceReviewCount >= 10000 && currentPlayers >= 500) {
    return true;
  }

  if (hasStrongCriticEvidence(row)) {
    return currentPlayers >= 2000
      || (ageDays <= 90 && evidenceReviewCount >= 15000 && currentPlayers >= 650)
      || (ageDays <= 45 && evidenceReviewCount >= 4000 && currentPlayers >= 250);
  }

  if (evidenceReviewCount >= 10000 && currentPlayers >= 750) {
    return true;
  }

  if (evidenceReviewCount >= 5000 && currentPlayers >= 1200) {
    return true;
  }

  if (ageDays <= 60 && evidenceReviewCount >= 5000 && currentPlayers >= 500) {
    return true;
  }

  return evidenceReviewCount >= 2500 && currentPlayers >= 1800;
}

function preferHomepageTopRatedPool(rows: GameRow[], desiredCount: number): GameRow[] {
  const elitePool = rows.filter((row) => confidenceWeightedScore(row) >= 88 && getHomepageTopRatedEvidenceTier(row) >= 2);
  if (elitePool.length >= desiredCount) {
    return elitePool;
  }

  const strongPool = rows.filter((row) => confidenceWeightedScore(row) >= 84 && getHomepageTopRatedEvidenceTier(row) >= 1);
  if (strongPool.length >= desiredCount) {
    return strongPool;
  }

  if (elitePool.length >= HOMEPAGE_PRIORITY_FLOOR) {
    return prioritizeById(elitePool, rows, rows.length);
  }

  if (strongPool.length >= HOMEPAGE_PRIORITY_FLOOR) {
    return prioritizeById(strongPool, rows, rows.length);
  }

  return rows;
}

export function isHomepageTopRatedEvergreenBackfillCandidate(row: GameRow): boolean {
  const evidenceReviewCount = getEvidenceReviewCount(row);
  const currentPlayers = homepageActivity(row).players;
  const verdictScore = row.verdict_score ?? row.score ?? 0;
  const ageDays = getHomepageReleaseAgeDays(row.release_date);

  if (!row.release_date || ageDays <= 365 || !isRecentEnoughForHome(row, HOMEPAGE_TOP_RATED_EVERGREEN_MONTHS) || verdictScore < 88) {
    return false;
  }

  if (evidenceReviewCount >= 300000) {
    return currentPlayers >= evergreenPlayerFloor;
  }

  if (evidenceReviewCount >= 100000) {
    return currentPlayers >= 1000;
  }

  if (evidenceReviewCount >= 50000) {
    return currentPlayers >= 1500;
  }

  if (hasStrongCriticEvidence(row)) {
    return evidenceReviewCount >= 25000 && currentPlayers >= 3000;
  }

  return evidenceReviewCount >= 25000 && currentPlayers >= 2200;
}

function isHomepageHeroBackfillCandidate(row: GameRow): boolean {
  const evidenceReviewCount = getEvidenceReviewCount(row);
  const currentPlayers = homepageActivity(row).players;
  const momentum = homepageActivity(row).momentum;
  const verdictScore = row.verdict_score ?? row.score ?? 0;
  const ageDays = getHomepageReleaseAgeDays(row.release_date);

  if (!row.release_date || verdictScore < 80) return false;

  // An exceptional catalogue title may earn an evergreen slot based on
  // corroborated acclaim. Activity-based candidates need a recent sample.
  if (ageDays > 365 && verdictScore >= 90 && (row.confidence ?? 0) >= 0.7 &&
    (row.critic_source_count ?? 0) > 0 && (row.critic_score ?? 0) >= 85 &&
    evidenceReviewCount >= 50000) return true;
  // Independent acclaim and exceptional review depth can establish an
  // enduring single-player game without treating old Steam counts as fresh.
  if (ageDays > 365 && (hasKnownFullRelease(row) || matchReviewedCatalogueRelease(row)) && verdictScore >= 88 &&
      (row.confidence ?? 0) >= 0.85 && (row.critic_source_count ?? 0) > 0 &&
      (row.critic_score ?? 0) >= 90 && evidenceReviewCount >= 150000) return true;
  if (!hasRecentHeroActivity(row) || currentPlayers < 2000) return false;

  if (ageDays <= 180) {
    return (hasStrongCriticEvidence(row) && verdictScore >= 82)
      || evidenceReviewCount >= 7500
      || currentPlayers >= 3000
      || momentum >= 0.05
      || (hasBrowseTrendingSignal(row) && momentum >= 0.03);
  }

  if (ageDays <= 365) {
    return (hasStrongCriticEvidence(row) && verdictScore >= 84)
      || evidenceReviewCount >= 15000
      || currentPlayers >= 5000
      || (currentPlayers >= 3000 && momentum >= 0.03);
  }

  return (hasStrongCriticEvidence(row) && verdictScore >= 86 && currentPlayers >= 5000)
    || evidenceReviewCount >= 50000
    || (currentPlayers >= 8000 && momentum >= 0.02);
}

/* ═══════════════════════════════════════════════════
   Hero Candidates — CONTRACT
   ─────────────────────────────────────────────────
   Purpose:  Editorial + visually stunning games
   Requires: header_image, cover_image, score>=72, confidence>=0.5
   Excludes: is_provisional, no header_image, unreleased (unless editorial)
   Scoring:  40% editorial, 30% verdict_score, 20% review volume, 10% recency
   Diversity: Max 2 per primary genre
   RULE:     NEVER derived from trending. Only from is_featured_manual + auto pool.
   ═══════════════════════════════════════════════════ */

const HERO_GAME_COLUMNS = REVIEWED_CARD_COLUMNS_WITH_DESC;
const HERO_CANDIDATE_COLUMNS = HERO_GAME_COLUMNS + ',is_adult,franchise';

function renderableHeroCard(row: GameRow): Game | undefined {
  if (!hasWideHeroArtwork(row)) return;
  const game = mapHomepageHeroCard(row);
  const reviewed = reviewedHeroArtwork({
    slug: row.slug, igdbId: row.igdb_id, rawgId: row.rawg_id, steamAppId: row.steam_app_id,
  });
  if (game.headerImage && game.headerImage !== game.coverImage &&
    (reviewed?.url === game.headerImage || isPremiumHeroArtwork(game.headerImage, row.steam_app_id))) return game;
}

function isPublicHeroRow(row: GameRow) {
  return !withdrawnCatalogueFallback('/game/' + row.slug) &&
    isPublicSafeGame(row) && isSurfaceReady(row, 'homepageRail') && hasUsableCardImage(row) && hasWideHeroArtwork(row);
}

function isHeroFreshSpotlight(row: GameRow) {
  const score = row.verdict_score ?? row.score ?? 0;
  const reviews = getEvidenceReviewCount(row);
  return !row.is_provisional && row.verdict_label !== 'COMING SOON' &&
    (score >= 85 && reviews >= 25000 || score >= 88 && hasStrongCriticEvidence(row) && reviews >= 5000);
}

function isConfirmedHeroLaunch(row: GameRow, cutoff: string) {
  return row.header_image !== row.cover_image && Boolean(row.release_date && row.release_date >= cutoff) &&
    !row.is_provisional && hasKnownFullRelease(row) && isPrimaryDiscoveryGame(row) &&
    (row.verdict_score ?? row.score ?? 0) >= 75 && (row.critic_score ?? 0) >= 85 &&
    (row.critic_source_count ?? 0) >= 1 && (row.review_count ?? 0) >= 100;
}

export function mapHomepageHeroCard(row: GameRow): Game {
  const release = matchReviewedCatalogueRelease(row);
  const game = mapGameRow(release ? { ...row, release_status: 'released', release_date: release.date } : row);
  // TVGS identifies this Steam app as Early Access. Its stored score remains canonical.
  if (row.steam_app_id === 3164500 && row.slug === 'schedule-i' && !row.release_status) {
    game.releaseStatus = 'early-access';
    game.description = 'Start a small operation in Hyland Point and build it into a criminal enterprise. Manage production and distribution alone or with friends.';
  }
  const reviewed = reviewedHeroArtwork({ slug: row.slug, igdbId: row.igdb_id, rawgId: row.rawg_id, steamAppId: row.steam_app_id });
  if (!reviewed) return game;
  const alternate = [game.headerImage, reviewed.fallbackUrl].find(url =>
    url !== reviewed.url && url !== game.coverImage && isPremiumHeroArtwork(url, row.steam_app_id));
  return {
    ...game,
    headerImage: reviewed.url,
    heroArtworkFallback: alternate,
    heroArtworkMobileFocalPoint: reviewed.mobileFocalPoint,
    ...(row.slug === 'grand-theft-auto-vi' ? {
      description: 'A robbery gone wrong pulls Jason and Lucia into a criminal conspiracy that stretches from Vice City across Leonida.',
    } : {}),
  };
}

export async function fetchHeroCandidates(limit = HOMEPAGE_HERO_FETCH_TARGET): Promise<Game[]> {
  const supabase = getPublicSupabase();
  const today = new Date().toISOString().slice(0, 10);
  const launchCutoff = new Date(Date.now() - 14 * 86400000).toISOString().slice(0, 10);

  // Recent, well-supported releases must not require a multiplayer-scale
  // concurrent player count to earn a spotlight.
  const { data: freshReleases, error: freshError } = await measureHomepagePhase('database', () => supabase.from('games')
    .select(HERO_CANDIDATE_COLUMNS).gte('release_date', monthsAgoISO(6))
    .lte('release_date', today)
    .or(`and(score.gte.80,confidence.gte.0.5,review_count.gte.1000),and(release_status.eq.released,release_date.gte.${launchCutoff},or(verdict_score.gte.75,score.gte.75),critic_score.gte.85,review_count.gte.100)`)
    .not('header_image', 'is', null).neq('header_image', '')
    .order('release_date', { ascending: false }).limit(60));
  if (freshError) throw freshError;

  // Step 1: Manually featured games (editorial priority) — with 36mo recency cap
  // FIX: Old evergreen manual picks were dominating hero. Now capped at 3 years.
  // RULE: Hero sourced from is_featured_manual flag, NEVER from trending flag
  const manualCutoff = monthsAgoISO(36);
  const { data: manualFeatured, error: featuredError } = await measureHomepagePhase('database', () => supabase
    .from("games")
    .select(HERO_CANDIDATE_COLUMNS)
    .eq("is_featured_manual", true)
    .not("header_image", "is", null)
    .neq("header_image", "")
    .gte("score", 72)
    .gt("score", 0)
    .gte("release_date", manualCutoff)
    .lte("release_date", today)
    .order("verdict_score", { ascending: false, nullsFirst: false })
    .order("score", { ascending: false })
    .limit(4)) as { data: GameRow[] | null; error: unknown };
  if (featuredError) throw featuredError;

  // Read both existing release windows together. A short recent result used
  // to require a fourth, best-effort query before it could fill the carousel.
  const cutoff24 = monthsAgoISO(24);
  const cutoff60 = monthsAgoISO(60);

  const initialPool = await measureHomepagePhase('database', () => supabase
    .from("games")
    .select(HERO_CANDIDATE_COLUMNS)
    .not("header_image", "is", null)
    .neq("header_image", "")
    .gte("score", 76)
    .gt("score", 0)
    .gte("confidence", 0.5)
    .gte("review_count", 5000)
    .gte("release_date", cutoff60)
    .lte("release_date", today)
    .or(`release_date.gte.${cutoff24},and(release_date.lt.${cutoff24},or(current_players.gte.2000,and(critic_source_count.gte.1,critic_score.gte.85,review_count.gte.50000)))`)
    .order("verdict_score", { ascending: false, nullsFirst: false })
    .order("score", { ascending: false })
    .order("id", { ascending: true })
    .limit(152)) as { data: GameRow[] | null; error: unknown };
  if (initialPool.error) throw initialPool.error;
  const projected = new Map<string, Game>();
  const renderableHero = (row: GameRow): Game | undefined => {
    const retained = projected.get(row.id);
    if (retained) return retained;
    const game = renderableHeroCard(row);
    if (game) projected.set(row.id, game);
    return game;
  };
  const isReadyHero = (r: GameRow) =>
    isPublicHeroRow(r) &&
    !hasUnreleasedStatus(r) &&
    (!r.is_provisional || hasKnownFullRelease(r)) &&
    !isFutureDate(r.release_date) &&
    Boolean(renderableHero(r));
  const finishSelection = startHomepagePhase('candidate_selection');
  const candidates = initialPool.data ?? [];
  const recent = candidates.filter(row => row.release_date && row.release_date >= cutoff24).slice(0, 80);
  const older = candidates.filter(row => row.release_date && row.release_date < cutoff24).slice(0, 72);
  const ready = deduplicateBySteamAppId([
    ...(freshReleases ?? []) as unknown as GameRow[], ...(manualFeatured ?? []), ...recent,
  ].filter(isReadyHero));
  const qualityFiltered = ready.filter(r => isQualityGame(r, "hero"));
  const heroFiltered = qualityFiltered.filter(isHomepageHeroAutoCandidate);
  const byHeroScore = (a: GameRow, b: GameRow) => getHomepageHeroScore(b) - getHomepageHeroScore(a);
  let ranked = heroFiltered.sort(byHeroScore);

  const freshIds = new Set(((freshReleases ?? []) as unknown as GameRow[]).map(row => row.id));
  const freshSpotlights = ready.filter(row => freshIds.has(row.id) && isHeroFreshSpotlight(row))
    .sort((a,b) => getHomepageHeroScore(b)-getHomepageHeroScore(a) || b.release_date!.localeCompare(a.release_date!))
    .slice(0, 4);
  ranked = prioritizeById(freshSpotlights, ranked, limit);

  if (ranked.length < Math.min(limit, HOMEPAGE_HERO_FETCH_TARGET)) {
    const rankedIds = new Set(ranked.map((row) => row.id));
    const backfill = qualityFiltered
      .filter((row) => !rankedIds.has(row.id))
      .filter(isHomepageHeroBackfillCandidate)
      .sort(byHeroScore);

    ranked = prioritizeById(ranked, backfill, limit);
  }

  if (ranked.length < Math.min(limit, HOMEPAGE_HERO_FETCH_TARGET)) {
    const olderEligible = older.filter(isReadyHero)
      .filter(row => isQualityGame(row, "hero") &&
        (isHomepageHeroAutoCandidate(row) || isHomepageHeroBackfillCandidate(row)))
      .sort(byHeroScore);
    ranked = deduplicateBySteamAppId([...ranked, ...olderEligible]).slice(0, limit);
  }
  finishSelection();

  // Genre diversity: max 2 per primary genre
  // Prefer genre diversity and fill remaining places with other qualified games.
  const recentIds = new Set(ready.map(row => row.id));
  const recentRanked = ranked.filter(row => recentIds.has(row.id));
  const diversified = recentRanked.length >= HOMEPAGE_HERO_TARGET
    ? prioritizeById(applyGenreDiversity(recentRanked, limit, 2), ranked, limit)
    : applyGenreDiversity(ranked, limit, 2);

  const released = diversified.map(row => projected.get(row.id)!);
  // A confirmed, independently reviewed launch can qualify from catalogue
  // evidence when the third-party ranking snapshot is absent or slow.
  const verifiedLaunch = ready.filter(row => freshIds.has(row.id) && isConfirmedHeroLaunch(row, launchCutoff))
    .sort((a, b) => getHomepageHeroScore(b) - getHomepageHeroScore(a))[0];
  const launch = verifiedLaunch && { ...projected.get(verifiedLaunch.id)!, spotlightReason: "Recent Release" as const };
  const fallback = launch ? [launch, ...released.filter(game => game.id !== launch.id)].slice(0, limit) : released;
  try {
    return await boundedHomepageRead(2200, async () => {
      const [discovery,releaseRanking] = await measureHomepagePhase('provider_snapshot', () =>
        Promise.allSettled([readPublishedOnly(),readHomepageReleaseRanking(today)]));
      const snapshot=[...(discovery.status==='fulfilled'?discovery.value.results:[]),...(releaseRanking.status==='fulfilled'?releaseRanking.value?.results || []:[])];
      const upcoming = selectHeroDiscoveryCandidates(snapshot,today);
      if(!upcoming.length)return fallback;
      const {data,error} = await measureHomepagePhase('candidate_hydration', () =>
        measureHomepagePhase('database', () => supabase.from('games').select(HERO_CANDIDATE_COLUMNS+',igdb_summary,wikipedia_excerpt')
          .in('rawg_id',upcoming.map(item=>item.id)).abortSignal(AbortSignal.timeout(3000))));
      if(error)return fallback;
      const rows=(data || []) as unknown as GameRow[];
      const spotlights=upcoming.flatMap(item=>{
        const row=rows.find(row=>row.rawg_id===item.id);
        if (!row || row.release_date !== item.released || !isPublicHeroRow(row) || !isPrimaryDiscoveryGame(row)) return [];
        const isRecentLaunch = item.released! <= today;
        const verifiedTiming = matchReviewedPendingCatalogueRelease(row)?.timing;
        if (isRecentLaunch
          ? hasUnreleasedStatus(row) || hasEarlyAccessSignal(row) || row.is_provisional
            || !hasKnownFullRelease(row) && !matchReviewedCatalogueRelease(row)
          : hasKnownFullRelease(row) || hasUnavailableStatus(row)
            || verifiedTiming?.precision !== 'day' || verifiedTiming.value !== item.released) return [];
        const game = renderableHero(row);
        return game ? [{ ...game, spotlightReason: isRecentLaunch ? "Recent Release" as const : "Upcoming" as const }] : [];
      });
      const recent = spotlights.find(game => game.releaseDate <= today && !game.isProvisional) ?? launch;
      const forthcoming = spotlights.find(game => game.releaseDate > today && game.isProvisional);
      const spotlightIds = new Set([recent?.id, forthcoming?.id]);
      const otherReleased = released.filter(game => !spotlightIds.has(game.id));
      return createHomepageSlots().claim([
        ...(recent ? [recent] : otherReleased.splice(0, 1)),
        ...(forthcoming ? [forthcoming] : []),
        ...otherReleased,
      ], limit, 'hero');
    });
  } catch { return fallback; }
}

/* ═══════════════════════════════════════════════════
   Trending — CONTRACT
   ─────────────────────────────────────────────────
   Purpose: Bounded input pools for the evidence-based homepage rail.
   Candidate selection and evidence windows live in homepage-popularity.
   ═══════════════════════════════════════════════════ */

async function fetchEstablishedTrendingIds(today: string): Promise<string[]> {
  const { data, error } = await getPublicSupabase().from('games').select('id')
    .lte('release_date', today).not('cover_image', 'is', null).neq('cover_image', '')
    .not('steam_app_id', 'is', null).gte('steam_total_count', ESTABLISHED_STEAM_REVIEWS)
    .order('steam_total_count', { ascending: false, nullsFirst: false })
    .order('id').limit(60);
  if (error) throw error;
  return (data ?? []).map(row => row.id as string);
}

export async function fetchHomepageTrendingCandidates(establishedIds?: readonly string[]): Promise<GameRow[]> {
  const supabase = getPublicSupabase();
  const now = Date.now();
  const today = new Date(now).toISOString().slice(0, 10);
  const oldestObservation = new Date(now - PLAYER_MOMENTUM_LOOKBACK_MS).toISOString();
  const latestObservation = new Date(now).toISOString();
  const base = () => supabase.from("games").select(REVIEWED_CARD_COLUMNS_WITH_DESC)
    .lte("release_date", today).not("cover_image", "is", null).neq("cover_image", "");

  const activity = await measureHomepagePhase('database', () => base()
    .not("steam_app_id", "is", null)
    .gte("players_updated_at", oldestObservation).lte("players_updated_at", latestObservation)
    .gte("current_players", 100)
    .gte("momentum", 0.0391)
    .order("players_updated_at", { ascending: false, nullsFirst: false })
    .order("current_players", { ascending: false, nullsFirst: false })
    .order("id").limit(50));
  if (activity.error) throw activity.error;
  // Reserve half the shared pool for high concurrency regardless of growth.
  // A later sampling run cannot crowd out a busier, still fresh observation.
  const popular = await measureHomepagePhase('database', () => base()
    .not("steam_app_id", "is", null)
    .gte("players_updated_at", new Date(now - PLAYER_ACTIVITY_FRESH_MS).toISOString())
    .lte("players_updated_at", latestObservation)
    .gte("current_players", PLAYER_POPULARITY_MINIMUM)
    .order("current_players", { ascending: false, nullsFirst: false })
    .order("id").limit(50));
  if (popular.error) throw popular.error;

  const ids = establishedIds ?? await measureHomepagePhase('database', () => readEstablishedTrendingIds(today));
  // The selector uses a single pool keyed by game ID. Both live queries
  // already returned complete cards, including evidence for established games.
  // Do not transfer or cache those cards again for the review-count cohort.
  const live = [...(activity.data ?? []), ...(popular.data ?? [])] as unknown as GameRow[];
  const present = new Set(live.map(row => row.id));
  const remaining = ids.filter(id => !present.has(id));
  let established: GameRow[] = [];
  if (remaining.length) {
    const result = await measureHomepagePhase('database', () => base().in('id', remaining)
      .not('steam_app_id', 'is', null).gte('steam_total_count', ESTABLISHED_STEAM_REVIEWS));
    if (result.error) throw result.error;
    const byId = new Map((result.data ?? []).map(row => [(row as unknown as GameRow).id, row as unknown as GameRow]));
    established = remaining.flatMap(id => byId.get(id) ?? []);
  }

  const editorial = await measureHomepagePhase('database', () => base()
    .eq("is_trending_manual", true).order("id").limit(20));
  if (editorial.error) throw editorial.error;

  return [...live, ...established, ...(editorial.data ?? [])] as unknown as GameRow[];
}
/* ═══════════════════════════════════════════════════
   New Releases — CONTRACT
   ─────────────────────────────────────────────────
   Purpose:  Card-ready recently released games
   Requires: cover_image, description not empty, release_date<=today
   Excludes: provisional, unreleased and low-evidence entries
   Sorting:  quality and popularity
   Recency:  180 days
   ═══════════════════════════════════════════════════ */

export function getHomepageRecommendationScore(row: GameRow): number {
  const qualityScore = confidenceWeightedScore(row);
  const evidenceReviewCount = getEvidenceReviewCount(row);
  const currentPlayers = homepageActivity(row).players;
  const ageDays = getHomepageReleaseAgeDays(row.release_date);
  const recencyBonus = ageDays <= 180
    ? 12
    : ageDays <= 365
      ? 8
    : ageDays <= 730
        ? 4
        : 0;
  const activityBonus = currentPlayers >= 15000
    ? 14
    : currentPlayers >= 7000
      ? 10
      : currentPlayers >= 2500
        ? 6
        : currentPlayers >= 1000
          ? 3
          : 0;
  const scaleBonus = evidenceReviewCount >= 100000
    ? 8
    : evidenceReviewCount >= 50000
      ? 6
      : evidenceReviewCount >= 10000
        ? 3
        : 0;
  return qualityScore + recencyBonus + activityBonus + scaleBonus;
}

export function isHomepageRecommendationEligible(row: GameRow): boolean {
  const evidenceReviewCount = getEvidenceReviewCount(row);
  const currentPlayers = homepageActivity(row).players;
  const ageDays = getHomepageReleaseAgeDays(row.release_date);

  if (ageDays > 365 && currentPlayers < 1000 && evidenceReviewCount < 25000) {
    return false;
  }

  if (ageDays > 180 && currentPlayers < 800 && evidenceReviewCount < 10000) {
    return false;
  }

  if (evidenceReviewCount >= 50000 || currentPlayers >= 2500) {
    return true;
  }

  if (evidenceReviewCount >= 10000 && currentPlayers >= 750) {
    return true;
  }

  if (evidenceReviewCount >= 5000 && currentPlayers >= 1000) {
    return true;
  }

  if (ageDays <= 60 && evidenceReviewCount >= 5000 && currentPlayers >= 400) {
    return true;
  }

  if (hasStrongCriticEvidence(row)) {
    return currentPlayers >= 1000
      || (ageDays <= 90 && evidenceReviewCount >= 5000 && currentPlayers >= 400)
      || (ageDays <= 45 && evidenceReviewCount >= 1500 && currentPlayers >= 100);
  }

  return evidenceReviewCount >= 2500 && currentPlayers >= 1500;
}

export function isHomepageRecommendationDistinctCandidate(row: GameRow): boolean {
  const evidenceReviewCount = getEvidenceReviewCount(row);
  const currentPlayers = homepageActivity(row).players;
  const verdictScore = row.verdict_score ?? row.score ?? 0;
  const ageDays = getHomepageReleaseAgeDays(row.release_date);

  if (!row.release_date || verdictScore < 82) {
    return false;
  }

  if (
    isHomepageHeroAutoCandidate(row)
    || isPremiumTrendingCandidate(row)
    || isHomepageTrendingEligible(row)
    || isHomepageTopRatedEligible(row)
  ) {
    return false;
  }

  if (ageDays > 365 && currentPlayers < 1000 && evidenceReviewCount < 25000) {
    return false;
  }

  if (ageDays > 180 && currentPlayers < 500 && evidenceReviewCount < 10000 && !hasStrongCriticEvidence(row)) {
    return false;
  }

  return hasStrongCriticEvidence(row)
    || evidenceReviewCount >= 5000
    || (evidenceReviewCount >= 2500 && currentPlayers >= 250)
    || currentPlayers >= 1500;
}

export function isHomepageRecommendationBackfillCandidate(row: GameRow): boolean {
  const evidenceReviewCount = getEvidenceReviewCount(row);
  const currentPlayers = homepageActivity(row).players;
  const verdictScore = row.verdict_score ?? row.score ?? 0;
  const ageDays = getHomepageReleaseAgeDays(row.release_date);

  if (!row.release_date || verdictScore < 80) {
    return false;
  }

  if (
    isHomepageHeroAutoCandidate(row)
    || isPremiumTrendingCandidate(row)
    || isHomepageTrendingEligible(row)
    || isHomepageTopRatedEligible(row)
  ) {
    return false;
  }

  if (ageDays > 730 && currentPlayers < 750 && evidenceReviewCount < 25000) {
    return false;
  }

  if (ageDays > 365 && currentPlayers < 350 && evidenceReviewCount < 5000 && !hasStrongCriticEvidence(row)) {
    return false;
  }

  return hasStrongCriticEvidence(row)
    || evidenceReviewCount >= 2500
    || (evidenceReviewCount >= 1000 && currentPlayers >= 100)
    || currentPlayers >= 750;
}

export function prioritizeReleases<T extends Pick<Game,'isProvisional'|'verdictLabel'|'score'|'reviewCount'|'coverImage'>>(games:T[]) {
  const rated = (item:T) => !item.isProvisional && item.verdictLabel !== 'NOT YET RATED' && item.score > 0 && item.reviewCount > 0;
  return games.filter(item => cardPortraits(item.coverImage).image).sort((a,b)=>Number(rated(b))-Number(rated(a)));
}

export async function fetchNewReleases(limit = 20): Promise<Game[]> {
  const supabase = getPublicSupabase();
  const fetchLimit = getHomepageQueryFetchLimit(limit);
  const now = Date.now();
  const { today, cutoff, reviewed } = homepageReleaseWindow(now);
  const earliestStoredDate = reviewed.reduce((earliest, game) =>
    game.catalogueDate && game.catalogueDate.slice(0,4) === game.date.slice(0,4) && game.catalogueDate < earliest ? game.catalogueDate : earliest, cutoff);
  const eligible = ['release_status.in.(released,"full release",full_release,full-release)'];
  if (reviewed.length) eligible.push(`slug.in.(${reviewed.map(game => game.slug).join(',')})`);

  // Bound the candidate read before applying the full public release checks.
  const { data, error } = await measureHomepagePhase('database', () => supabase
    .from("games")
    .select(GAME_CARD_COLUMNS_WITH_DESC + ",igdb_id,rawg_id")
    .or(eligible.join(','))
    .not("release_date", "is", null)
    .lte("release_date", today)
    .gte("release_date", earliestStoredDate)
    .not("cover_image", "is", null)
    .neq("cover_image", "")
    .or("and(verdict_score.gte.70,review_count.gte.100),current_players.gte.10000,steam_total_count.gte.100")
    .order("review_count", { ascending: false, nullsFirst:false })
    .limit(fetchLimit)) as { data: GameRow[] | null; error: unknown };

  if (error) throw error;

  // Old Early Access dates fall below the ordered query limit, even with a wider cutoff.
  const moved = movedReleases.filter(r => r.full && r.full >= cutoff && r.full <= today).map(r => r.id);
  const extra = moved.length ? await supabase.from('games').select(GAME_CARD_COLUMNS_WITH_DESC + ",igdb_id,rawg_id")
    .in('id', moved).limit(moved.length) : null;
  if (extra?.error) throw extra.error;
  const combined = new Map([...(data ?? []), ...((extra?.data ?? []) as unknown as GameRow[])].map(row => [row.id,row]));
  return selectHomepageNewReleases([...combined.values()], now).map(mapGameRow).filter(game => game.verdictLabel !== 'COMING SOON').slice(0, limit);
}

/* ═══════════════════════════════════════════════════
   Top Rated — CONTRACT
   ─────────────────────────────────────────────────
   Purpose:  Confidence-weighted best-scored recent games
   Requires: cover_image, review_count>=50, confidence>=0.3
   Excludes: is_provisional, COMING SOON
   Scoring:  confidenceWeightedScore()
   Homepage: 24mo, fallback 36mo, last resort 72mo
   ═══════════════════════════════════════════════════ */

/**
 * All-time top rated — used by /api/games/top-rated and explore pages.
 * No recency filter.
 */
export async function fetchTopRated(limit = 10): Promise<Game[]> {
  const supabase = getPublicSupabase();
  const fetchLimit = limit * 8;

  const { data, error } = await measureHomepagePhase('database', () => supabase
    .from("games")
    .select(REVIEWED_CARD_COLUMNS_WITH_DESC)
    .not("cover_image", "is", null)
    .neq("cover_image", "")
    .order("verdict_score", { ascending: false, nullsFirst: false })
    .order("confidence", { ascending: false, nullsFirst: false })
    .order("score", { ascending: false })
    .limit(fetchLimit)) as { data: GameRow[] | null; error: unknown };

  if (error) throw error;

  const ready = deduplicateBySteamAppId((data ?? []).filter((r) =>
    isSurfaceReady(r, "homepageRail") &&
    isPublicSafeGame(r) &&
    hasUsableCardImage(r)
  ));
  const filtered = filterQualityGames(ready, { section: "topRated", minResults: 4, allowReadinessFallback: false });

  // Exclude provisional / coming soon
  const clean = filtered.filter((r) => {
    if ((r as GameRow & { is_provisional?: boolean }).is_provisional) return false;
    if (r.verdict_label === "COMING SOON") return false;
    if (isFutureDate(r.release_date)) return false;
    return true;
  });

  // Sort by confidence-weighted score so tiny-sample 100% games don't dominate
  clean.sort((a, b) => confidenceWeightedScore(b) - confidenceWeightedScore(a));
  return clean.slice(0, limit).map(mapGameRow);
}

function recentTopRatedPool(columns: string, cutoff: string, today: string) {
  return getPublicSupabase()
    .from("games")
    .select(columns)
    .not("release_date", "is", null)
    .gte("release_date", cutoff)
    .lte("release_date", today)
    .not("cover_image", "is", null)
    .neq("cover_image", "")
    .gte("score", 70)
    .gte("confidence", 0.3)
    .gte("review_count", 75);
}

function rankRecentTopRated(columns: string, cutoff: string, today: string, count: number) {
  return recentTopRatedPool(columns, cutoff, today)
    .order("verdict_score", { ascending: false, nullsFirst: false })
    .order("confidence", { ascending: false, nullsFirst: false })
    .order("score", { ascending: false })
    .order("id")
    .limit(count);
}

// Keep the 15-minute selection cadence. Only reuse expensive card results
// while both the ordered membership and each source revision still match.
function rankedMembership(rows: unknown[] | null) {
  const members = (rows ?? []) as Pick<GameRow, 'id' | 'updated_at'>[];
  const revision = members.length && members.every(row => row.updated_at)
    ? createHash('sha256').update(JSON.stringify(members.map(row => [row.id, row.updated_at]))).digest('hex')
    : null;
  return { ids: members.map(row => row.id), revision };
}

function evergreenLimit(limit: number) {
  return Math.max(getHomepageQueryFetchLimit(limit, 5), HOMEPAGE_TOP_RATED_EVERGREEN_FETCH_TARGET);
}

type EvergreenMember = Pick<GameRow, 'id' | 'updated_at' | 'title' | 'steam_app_id' | 'current_players'>;
type EvergreenSelection = { ids: string[]; revision: string };

const evergreenPlayerFloor = 500;

// Apply the necessary player floor only AFTER ranking the entire original pool.
// A sibling that cannot qualify itself may still displace a canonical game.
// Keep every collision, including special Steam groups and packaging editions.
export function selectEvergreenMembers(rows: EvergreenMember[]): EvergreenSelection | null {
  if (!rows.length || rows.some(row => !row.id || !row.updated_at || !row.title)) return null;
  const keys = rows.map(row => [
    'canonical:' + getDiscoveryCanonicalTitle(row.title),
    getPublicCanonicalGroup({ ...row, franchise: null }),
    ...(row.steam_app_id == null ? [] : ['app:' + row.steam_app_id]),
  ]);
  const seen = new Set<string>();
  const shared = new Set<string>();
  for (const group of keys) {
    for (const key of group) {
      if (seen.has(key)) shared.add(key);
      seen.add(key);
    }
  }
  const keep = rows.filter((row, i) =>
    (row.current_players ?? 0) >= evergreenPlayerFloor || keys[i].some(key => shared.has(key)));
  // Use the original single read for large lists instead of splitting a request.
  if (keep.length > 105 || keep.length === rows.length) return null;
  const membership = rankedMembership(keep);
  return { ids: membership.ids, revision: membership.revision ?? '' };
}

function evergreenPool(columns: string, evergreenCutoff: string, today: string, count: number, ids?: string[]) {
  const query = getPublicSupabase()
    .from("games")
    .select(columns)
    .not("release_date", "is", null)
    .gte("release_date", evergreenCutoff)
    .lte("release_date", today)
    .not("cover_image", "is", null)
    .neq("cover_image", "")
    .gte("score", 75)
    .gte("confidence", 0.4)
    .gte("review_count", 500);
  return (ids ? query.in("id", ids) : query)
    .order("verdict_score", { ascending: false, nullsFirst: false })
    .order("confidence", { ascending: false, nullsFirst: false })
    .order("score", { ascending: false })
    .limit(count);
}

const readEvergreenMembership = homepageCache(async (cutoff: string, today: string, count: number) =>
  withHomepageRailSlot(async () => {
    const { data, error } = await evergreenPool('id,updated_at,title,steam_app_id,current_players', cutoff, today, count);
    if (error) throw error;
    const rows = (data ?? []) as unknown as EvergreenMember[];
    return { revision: rankedMembership(rows).revision, selection: selectEvergreenMembers(rows) };
  }), ['homepage-evergreen-membership-v2'], { revalidate: 15 * 60 });

async function readEvergreenRows(cutoff: string, today: string, count: number, selection?: EvergreenSelection | null) {
  const read = (ids?: string[]) => evergreenPool(HERO_GAME_COLUMNS, cutoff, today, ids?.length ?? count, ids) as unknown as PromiseLike<{ data: GameRow[] | null; error: unknown }>;
  if (selection) {
    if (!selection.ids.length) return { data: [], error: null };
    const result = await read(selection.ids);
    if (result.error) return result;
    const byId = new Map(result.data?.map(row => [row.id, row]));
    const ordered = selection.ids.flatMap(id => byId.get(id) ?? []);
    if (ordered.length === selection.ids.length && rankedMembership(ordered).revision === selection.revision) {
      return { data: ordered, error: null };
    }
    // Membership changed between reads. Re-evaluate the original bounded pool.
  }
  return await read();
}

const readTopRatedMembership = homepageCache(async (cutoff: string, today: string, count: number) =>
  withHomepageRailSlot(async () => {
    const { data, error } = await rankRecentTopRated('id,updated_at', cutoff, today, count);
    if (error) throw error;
    return rankedMembership(data);
  }), ['homepage-top-rated-membership-v2'], { revalidate: 15 * 60 });

async function readTopRatedRows(cutoff: string, today: string, count: number, ids?: readonly string[]) {
  if (!ids) {
    const { data, error } = await measureHomepagePhase('database', () =>
      rankRecentTopRated(HERO_GAME_COLUMNS, cutoff, today, count)) as { data: GameRow[] | null; error: unknown };
    if (error) throw error;
    return data ?? [];
  }
  const byId = new Map<string, GameRow>();
  for (let offset = 0; offset < ids.length; offset += 105) {
    const page = ids.slice(offset, offset + 105);
    const { data, error } = await measureHomepagePhase('database', () =>
      recentTopRatedPool(HERO_GAME_COLUMNS, cutoff, today).in('id', page).limit(page.length)) as { data: GameRow[] | null; error: unknown };
    if (error) throw error;
    for (const row of data ?? []) byId.set(row.id, row);
  }
  return ids.flatMap(id => byId.get(id) ?? []);
}

/** Homepage Top Rated retains its existing evidence and wider-cohort fallbacks. */
export async function fetchHomepageTopRated(limit = 20, candidateIds?: readonly string[], selection?: EvergreenSelection | null): Promise<Game[]> {
  const supabase = getPublicSupabase();
  const fetchLimit = Math.max(getHomepageQueryFetchLimit(limit), HOMEPAGE_TOP_RATED_FETCH_TARGET);
  const cutoff = monthsAgoISO(HOMEPAGE_TOP_RATED_MONTHS);
  const today = new Date().toISOString().slice(0, 10);
  const launchEligible = (row: GameRow) => !row.is_provisional && row.verdict_label !== "COMING SOON" &&
    !isFutureDate(row.release_date) && !hasUnreleasedStatus(row) && !hasEarlyAccessSignal(row) &&
    !matchReviewedPendingCatalogueRelease(row);
  const data = await readTopRatedRows(cutoff, today, fetchLimit, candidateIds);

  let ready = deduplicateBySteamAppId(data.filter((r) =>
    isSurfaceReady(r, "homepageRail") &&
    isPublicSafeGame(r) &&
    hasUsableCardImage(r)
  ));
  let filtered = filterQualityGames(ready, { section: "topRated", minResults: 4, allowReadinessFallback: false });

  // Fallback: widen to 36 months if not enough
  if (filtered.length < limit) {
    const widerCutoff = monthsAgoISO(HOMEPAGE_TOP_RATED_FALLBACK_MONTHS);
    const fallback = await measureHomepagePhase('database', () => supabase
      .from("games")
      .select(HERO_GAME_COLUMNS)
      .not("release_date", "is", null)
      .gte("release_date", widerCutoff)
      .lte("release_date", new Date().toISOString().slice(0, 10))
      .not("cover_image", "is", null)
      .neq("cover_image", "")
      .gte("score", 70)
      .gte("confidence", 0.3)
      .gte("review_count", 75)
      .order("verdict_score", { ascending: false, nullsFirst: false })
      .order("confidence", { ascending: false, nullsFirst: false })
      .order("score", { ascending: false })
      .limit(fetchLimit)) as { data: GameRow[] | null; error: unknown };

    if (!fallback.error && fallback.data) {
      ready = deduplicateBySteamAppId(fallback.data.filter((r) =>
        isSurfaceReady(r, "homepageRail") &&
        isPublicSafeGame(r) &&
        hasUsableCardImage(r)
      ));
      filtered = prioritizeById(filtered, filterQualityGames(ready, { section: "topRated", minResults: 4, allowReadinessFallback: false }), filtered.length + ready.length);
    }
  }

  // Last resort: widen to 72 months if still not enough
  if (filtered.length < limit) {
    const widestCutoff = monthsAgoISO(HOMEPAGE_TOP_RATED_FALLBACK_MONTHS + 36);
    const widest = await measureHomepagePhase('database', () => supabase
      .from("games")
      .select(HERO_GAME_COLUMNS)
      .not("release_date", "is", null)
      .gte("release_date", widestCutoff)
      .lte("release_date", new Date().toISOString().slice(0, 10))
      .not("cover_image", "is", null)
      .neq("cover_image", "")
      .gte("score", 70)
      .gte("confidence", 0.3)
      .gte("review_count", 75)
      .order("verdict_score", { ascending: false, nullsFirst: false })
      .order("confidence", { ascending: false, nullsFirst: false })
      .order("score", { ascending: false })
      .limit(Math.max(getHomepageQueryFetchLimit(limit, 5), HOMEPAGE_TOP_RATED_EVERGREEN_FETCH_TARGET))) as { data: GameRow[] | null; error: unknown };

    if (!widest.error && widest.data) {
      ready = deduplicateBySteamAppId(widest.data.filter((r) =>
        isSurfaceReady(r, "homepageRail") &&
        isPublicSafeGame(r) &&
        hasUsableCardImage(r)
      ));
      filtered = prioritizeById(filtered, filterQualityGames(ready, { section: "topRated", minResults: 4, allowReadinessFallback: false }), filtered.length + ready.length);
    }
  }

  filtered = filtered.filter(launchEligible);

  const homepageEligible = filtered.filter(isHomepageTopRatedEligible);
  const desiredCount = Math.max(HOMEPAGE_RAIL_TARGET, limit);
  const primaryPool = homepageEligible.length > 0
    ? preferHomepageTopRatedPool(homepageEligible, desiredCount)
    : [];
  let evergreenBackfill: GameRow[] = [];

  if (primaryPool.length < desiredCount) {
    const evergreenCutoff = monthsAgoISO(HOMEPAGE_TOP_RATED_EVERGREEN_MONTHS);
    const evergreen = await measureHomepagePhase('database', () =>
      readEvergreenRows(evergreenCutoff, today, evergreenLimit(limit), selection)
    ) as { data: GameRow[] | null; error: unknown };

    if (!evergreen.error && evergreen.data) {
      const evergreenReady = deduplicateBySteamAppId(evergreen.data.filter((r) =>
        launchEligible(r) &&
        isSurfaceReady(r, "homepageRail") &&
        isPublicSafeGame(r) &&
        hasUsableCardImage(r)
      ));
      evergreenBackfill = filterQualityGames(evergreenReady, {
        section: "topRated",
        minResults: 4,
        allowReadinessFallback: false,
      }).filter((r) => {
        if ((r as GameRow & { is_provisional?: boolean }).is_provisional) return false;
        if (r.verdict_label === "COMING SOON") return false;
        if (isFutureDate(r.release_date)) return false;
        return isHomepageTopRatedEvergreenBackfillCandidate(r);
      });
    }
  }

  // Preferred evidence tiers influence rank, not minimum eligibility. Keep
  // qualified recent candidates even when just one preferred title survives.
  filtered = deduplicateBySteamAppId(prioritizeById(
    [...primaryPool, ...evergreenBackfill], filtered, primaryPool.length + evergreenBackfill.length + filtered.length,
  ));
  filtered.sort((a, b) => {
    return getHomepageTopRatedScore(b) - getHomepageTopRatedScore(a) || a.id.localeCompare(b.id);
  });

  const diversified = prioritizeById(applyGenreDiversity(filtered, limit, 2), filtered, limit);
  return diversified.map(mapGameRow);
}

/* ═══════════════════════════════════════════════════
   Recommendations (anonymous) — CONTRACT
   ─────────────────────────────────────────────────
   Purpose:  Safe, broad, high-quality discovery (logged-out)
   Requires: cover_image, review_count>=75, confidence>=0.4, score>=75
   Excludes: is_provisional, COMING SOON
   Diversity: spread eras, genres, franchises, audience sizes and play times
   ═══════════════════════════════════════════════════ */

function recommendationCandidates(today: string, columns: string, minimumReviews = 75) {
  return getPublicSupabase()
    .from("games")
    .select(columns)
    .lte("release_date", today)
    .gte("score", 75)
    .gte("review_count", minimumReviews)
    .gte("confidence", 0.4)
    .not("cover_image", "is", null)
    .neq("cover_image", "");
}

const readPrimaryRecommendationIds = homepageCache(async (today: string) => withHomepageRailSlot(async () => {
  const { data, error } = await recommendationCandidates(today, 'id,updated_at')
    .order("verdict_score", { ascending: false, nullsFirst: false })
    .order("score", { ascending: false })
    .order("id")
    .limit(150);
  if (error) throw error;
  return rankedMembership(data);
}), ['homepage-recommendation-primary-membership-v2'], { revalidate: 15 * 60 });

const readDiscoveryRecommendationIds = homepageCache(async (today: string) => withHomepageRailSlot(async () => {
  // The score range excludes nulls. Match the existing index's ordering so
  // PostgreSQL can sort ties incrementally and stop at the candidate limit.
  const { data, error } = await recommendationCandidates(today, 'id,updated_at', 250)
    .gte('verdict_score', 82).lt('verdict_score', 92)
    .lte('review_count', 35_000).order('verdict_score', { ascending: false, nullsFirst: false })
    .order('release_date', { ascending: false }).order('id').limit(60);
  if (error) throw error;
  return rankedMembership(data);
}), ['homepage-recommendation-discovery-membership-v2'], { revalidate: 15 * 60 });

async function readRecommendationIds(today: string) {
  // Independent membership reads share the existing three-slot limiter.
  const [primary, discovery] = await Promise.all([
    measureHomepagePhase('database', () => readPrimaryRecommendationIds(today)),
    measureHomepagePhase('database', () => readDiscoveryRecommendationIds(today)).catch(() => null),
  ]);
  return {
    ids: [...new Set([...primary.ids, ...(discovery?.ids ?? [])])],
    revision: primary.revision && discovery?.revision ? primary.revision + discovery.revision : null,
  };
}

export async function fetchHomepageRecommendations(limit = 20, candidateIds?: readonly string[]): Promise<Game[]> {
  const today = new Date().toISOString().slice(0, 10);
  const ids = candidateIds ?? (await measureHomepagePhase('database', () => readRecommendationIds(today))).ids;
  if (!ids.length) return [];
  const byId = new Map<string, GameRow>();
  for (let offset = 0; offset < ids.length; offset += 105) {
    const page = ids.slice(offset, offset + 105);
    const { data, error } = await measureHomepagePhase('database', () => recommendationCandidates(today, REVIEWED_CARD_COLUMNS_WITH_DESC + ',franchise,hltb_main')
      .in('id', page).limit(page.length)) as { data: GameRow[] | null; error: unknown };
    if (error) throw error;
    for (const row of data ?? []) byId.set(row.id, row);
  }
  const released = dedupePublicCanonicalRows(ids.flatMap(id => byId.get(id) ?? []).filter(row =>
    isSurfaceReady(row, "homepageRail") && isPublicSafeGame(row) && hasUsableCardImage(row)
    && !row.is_provisional && row.verdict_label !== "COMING SOON" && !hasUnreleasedStatus(row)
    && !matchReviewedPendingCatalogueRelease(row)
  ));
  const quality = filterQualityGames(released, {
    section: "recommendations",
    minResults: 4,
    allowReadinessFallback: false,
  });
  const scores = new Map(quality.map(row => [row.id, getHomepageRecommendationScore(row)
    + (isHomepageRecommendationEligible(row) ? 10 : 0)
    + (isHomepageRecommendationDistinctCandidate(row) ? 5 : 0)
    + (isHomepageRecommendationBackfillCandidate(row) ? 2 : 0)]));
  quality.sort((a, b) => scores.get(b.id)! - scores.get(a.id)! || a.id.localeCompare(b.id));
  // Keep some proven games beyond the most heavily reviewed group for the
  // final diversity pass. Signed-in recommendation reads have their own pool.
  const varied = quality.filter(row => (row.verdict_score ?? row.score) < 92 && (row.review_count ?? 0) <= 35_000);
  const chosen = new Set(prioritizeById(varied.slice(0, Math.ceil(limit / 4)), quality, limit).map(row => row.id));
  return removeRecommendationVariants(quality.filter(row => chosen.has(row.id))).map(mapGameRow);
}

/* ═══════════════════════════════════════════════════
   Homepage Aggregator — single call, all sections
   with strict global deduplication and refill logic

   Dedup Priority: Hero > Trending > Top Rated > New Releases > Recommendations
   Each game appears in exactly ONE rail on the homepage.
   ═══════════════════════════════════════════════════ */

export interface HomepageData {
  hero: Game[];        // carousel candidates — editorially distinct from trending
  trending: Game[];    // trending rail — genuine momentum
  topRated: Game[];
  newReleases: Game[];
  /** @deprecated Deals load separately when the visitor selects the tab. */
  deals: GXDeal[];
  recommendations: Game[];  // anonymous recommendations
}

export interface HomepageAnticipatedGame {
  catalogueId?: string;
  earlyAccess?: boolean;
  releaseWindow?: string;
  releaseTiming?: ReleaseTiming;
  imageKind?: 'cover' | 'artwork';
  rawgId: number;
  slug: string;
  name: string;
  released: string | null;
  tba: boolean;
  image: string | null;
  wideArt?: string | null;
  alternateCover?: string;
  added: number;
  toplay: number;
  genres: string[];
  platforms?: string[];
}

export const HOMEPAGE_REVALIDATE_SECONDS = 300;
export function homepageApiCacheControl(expiresAt: number, now: number) {
  const remaining = Math.floor((expiresAt - now) / 1000);
  if (remaining <= 0) return "no-store";
  const maxAge = Math.min(HOMEPAGE_REVALIDATE_SECONDS, remaining);
  const stale = Math.min(300, remaining - maxAge);
  return `s-maxage=${maxAge}, stale-while-revalidate=${stale}`;
}

export const EMPTY_HOMEPAGE_DATA: HomepageData = {
  hero: [],
  trending: [],
  topRated: [],
  newReleases: [],
  deals: [],
  recommendations: [],
};

// Next.js bypasses data-cache reads for nested unstable_cache calls. Keep each
// rail at the request boundary and coalesce only the in-flight assembly.
const MAX_HOMEPAGE_RAIL_REFRESHES = 3;
let activeRailRefreshes = 0;
const waitingRailRefreshes: (() => void)[] = [];

async function acquireRailRefresh(signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (activeRailRefreshes < MAX_HOMEPAGE_RAIL_REFRESHES) {
    activeRailRefreshes++;
    return;
  }
  await new Promise<void>((resolve, reject) => {
    const wake = () => {
      signal?.removeEventListener('abort', abort);
      resolve();
    };
    const abort = () => {
      const index = waitingRailRefreshes.indexOf(wake);
      if (index >= 0) waitingRailRefreshes.splice(index, 1);
      reject(signal?.reason);
    };
    waitingRailRefreshes.push(wake);
    signal?.addEventListener('abort', abort, { once: true });
  });
}

async function withHomepageRailSlot<T>(read: () => Promise<T>): Promise<T> {
    const signal = currentHomepageSignal();
    await measureHomepagePhase('rail_queue', () => acquireRailRefresh(signal));
    try {
      signal?.throwIfAborted();
      const result = await read();
      signal?.throwIfAborted();
      return result;
    } finally {
      const next = waitingRailRefreshes.shift();
      if (next) next();
      else activeRailRefreshes--;
    }
}

// Next lowers the route interval to the shortest data read during prerender.
// Use the same callback, keys and arguments in both contexts. Interactive
// reads keep their own shorter freshness checks, even during a page refresh.
function byHomeContext<Args extends unknown[], T>(
  seconds: number,
  create: (interval: number) => (...args: Args) => Promise<T>,
) {
  const interactive = create(seconds);
  if (seconds >= HOME_DOCUMENT_SECONDS) return interactive;
  const documentRead = create(HOME_DOCUMENT_SECONDS);
  return (...args: Args) => (renderingCachedHome() ? documentRead : interactive)(...args);
}

function homepageCache<Args extends unknown[], T>(
  read: (...args: Args) => Promise<T>, keys: string[], options: { revalidate: number },
) {
  return byHomeContext<Args, T>(options.revalidate, revalidate => unstable_cache(read, keys, { revalidate }));
}

function cacheHomepageRail<T, Args extends unknown[]>(
  key: string,
  phase: 'refresh_hero' | 'refresh_trending' | 'refresh_new_releases' | 'refresh_top_rated' | 'refresh_recommendations',
  read: (...args: Args) => Promise<T>,
  revalidate = HOMEPAGE_REVALIDATE_SECONDS,
) {
  const pending = new Map<string, Promise<T>>();
  const refresh = (...args: Args): Promise<T> => {
    const id = JSON.stringify(args);
    const entry = pending.get(id);
    if (entry) return entry;
    const work = withHomepageRailSlot(() => measureHomepagePhase(phase, () => read(...args)))
      .finally(() => pending.delete(id));
    pending.set(id, work);
    return work;
  };
  // Next includes the callback source in the key. Turbopack minifies the
  // page and route copies differently. Binding gives both the same native
  // callback representation, so the explicit versioned rail key identifies it.
  return key === 'homepage-established-trending-ids-v2'
    ? homepageCache(refresh.bind(null), [key], { revalidate })
    : byHomeContext<Args, T>(revalidate, interval => compactPublicCache(refresh, [key], { revalidate: interval }));
}

const cachedHero = cacheHomepageRail('homepage-hero-v16', 'refresh_hero', async () => {
  const games = await fetchHeroCandidates(HOMEPAGE_HERO_FETCH_TARGET);
  const available = createHomepageSlots().claim(games.filter(game => game.headerImage), HOMEPAGE_HERO_TARGET, 'hero');
  if (available.length < HOMEPAGE_HERO_TARGET) throw new IncompleteCatalogueRead(games, ['hero']);
  // The independent live lookup below supplies all display fields.
  return games.map(({ id, slug, steamAppId, releaseDate, spotlightReason }) =>
    ({ id, slug, steamAppId, releaseDate, spotlightReason }));
}, 900);

async function fetchCurrentHeroRows(ids: string[]) {
  const { data, error } = await withHomepageRailSlot(async () => getPublicSupabase().from('games')
    .select(HERO_CANDIDATE_COLUMNS).in('id', ids).limit(HOMEPAGE_HERO_FETCH_TARGET)
    .abortSignal(AbortSignal.timeout(2000)));
  if (error) throw error;
  return (data ?? []) as unknown as GameRow[];
}

const pendingHeroReads = new Map<string, Promise<GameRow[]>>();

function readHeroRows(ids: string[]) {
  const key = JSON.stringify([...ids].sort());
  const existing = pendingHeroReads.get(key);
  if (existing) return existing;
  // Only share work that is still in flight. A settled response can never
  // authorize another request after a source withdrawal or mapping change.
  const read = fetchCurrentHeroRows(ids).finally(() => pendingHeroReads.delete(key));
  pendingHeroReads.set(key, read);
  return read;
}

// The rail cache proposes order and membership only. This indexed lookup
// runs outside unstable_cache for both Home and the public homepage API.
async function readCurrentHomepageHero() {
  let candidates: Pick<Game,'id' | 'slug' | 'steamAppId' | 'releaseDate' | 'spotlightReason'>[];
  try {
    candidates = await cachedHero();
  } catch (error) {
    if (!(error instanceof IncompleteCatalogueRead)) throw error;
    candidates = error.data as Game[];
  }
  const ordered = candidates.slice(0, HOMEPAGE_HERO_FETCH_TARGET);
  if (!ordered.length) throw new IncompleteCatalogueRead([], ['hero']);
  const current = await measureHomepagePhase('database', () => readHeroRows(ordered.map(({ id }) => id)));
  const source = new Map(current.map(row => [row.id, row]));
  const today = new Date().toISOString().slice(0, 10);
  const launchCutoff = new Date(Date.now() - 14 * 86_400_000).toISOString().slice(0, 10);
  const recentCutoff = monthsAgoISO(6);
  const earliest = monthsAgoISO(60);
  const qualified = ordered.flatMap(candidate => {
    const row = source.get(candidate.id);
    if (!row || row.slug !== candidate.slug || !row.release_date || !isPublicHeroRow(row) || hasUnavailableStatus(row)) return [];
    const game = renderableHeroCard(row);
    if (!game || game.steamAppId !== candidate.steamAppId) return [];

    if (candidate.spotlightReason === 'Upcoming') {
      const timing = matchReviewedPendingCatalogueRelease(row)?.timing;
      return game.isProvisional && row.release_date > today && row.release_date === candidate.releaseDate &&
        timing?.precision === 'day' && timing.value === row.release_date && !hasKnownFullRelease(row) &&
        isPrimaryDiscoveryGame(row) ? [{ ...game, spotlightReason: candidate.spotlightReason }] : [];
    }
    if (row.release_date < earliest || row.release_date > today || hasUnreleasedStatus(row) ||
      (row.is_provisional && !hasKnownFullRelease(row))) return [];
    if (candidate.spotlightReason === 'Recent Release' && isConfirmedHeroLaunch(row, launchCutoff)) {
      return [{ ...game, spotlightReason: candidate.spotlightReason }];
    }
    return (row.release_date >= recentCutoff && isHeroFreshSpotlight(row) ||
      isQualityGame(row, 'hero') && (isHomepageHeroAutoCandidate(row) || isHomepageHeroBackfillCandidate(row))) ? [game] : [];
  });
  const hero = createHomepageSlots().claim(qualified, HOMEPAGE_HERO_FETCH_TARGET, 'hero');
  if (hero.length < HOMEPAGE_HERO_TARGET) throw new IncompleteCatalogueRead(hero, ['hero']);
  return hero;
}
const readEstablishedTrendingIds = cacheHomepageRail('homepage-established-trending-ids-v2', 'refresh_trending',
  fetchEstablishedTrendingIds, 4 * 60 * 60);
const cachedTrendingRows = cacheHomepageRail('homepage-trending-v6', 'refresh_trending',
  (ids: readonly string[]) => fetchHomepageTrendingCandidates(ids));
const cachedTrending = async () => {
  // Keep the four-hour ID cache outside the five-minute data-cache callback.
  const today = new Date().toISOString().slice(0, 10);
  const ids = await measureHomepagePhase('database', () => readEstablishedTrendingIds(today));
  return cachedTrendingRows(ids);
};
export const readSharedActivityCandidates = cachedTrending;
const cachedNewReleases = cacheHomepageRail('homepage-new-v8', 'refresh_new_releases', () => fetchNewReleases(HOMEPAGE_SECTION_FETCH_TARGET));
// Keep the previous short fallback when a version check is unavailable.
// Changing UTC dates also changes eligibility even without a database write.
const cachedTopRatedRows = cacheHomepageRail('homepage-top-v9', 'refresh_top_rated',
  ({ ids, selection }: { ids: readonly string[]; revision: string; selection: EvergreenSelection | null }) =>
    fetchHomepageTopRated(HOMEPAGE_SECTION_FETCH_TARGET, ids, selection), 3600);
const fallbackTopRated = cacheHomepageRail('homepage-top-v7', 'refresh_top_rated',
  (ids?: readonly string[]) => fetchHomepageTopRated(HOMEPAGE_SECTION_FETCH_TARGET, ids), 900);
const cachedTopRated = async () => {
  const today = new Date().toISOString().slice(0, 10);
  const limit = Math.max(getHomepageQueryFetchLimit(HOMEPAGE_SECTION_FETCH_TARGET), HOMEPAGE_TOP_RATED_FETCH_TARGET);
  const [recent, evergreen] = await Promise.all([
    measureHomepagePhase('database', () =>
      readTopRatedMembership(monthsAgoISO(HOMEPAGE_TOP_RATED_MONTHS), today, limit)).catch(() => null),
    measureHomepagePhase('database', () =>
      readEvergreenMembership(monthsAgoISO(HOMEPAGE_TOP_RATED_EVERGREEN_MONTHS), today,
        evergreenLimit(HOMEPAGE_SECTION_FETCH_TARGET))).catch(() => null),
  ]);
  if (!recent?.revision || !evergreen?.revision) return fallbackTopRated(recent?.ids);
  return cachedTopRatedRows({ ids: recent.ids, revision: today + recent.revision + evergreen.revision, selection: evergreen.selection });
};
const cachedRecommendationRows = cacheHomepageRail('homepage-recommendations-v10', 'refresh_recommendations',
  ({ ids }: { ids: readonly string[]; revision: string }) => fetchHomepageRecommendations(HOMEPAGE_SECTION_FETCH_TARGET, ids), 3600);
const fallbackRecommendations = cacheHomepageRail('homepage-recommendations-v9', 'refresh_recommendations',
  (ids: readonly string[]) => fetchHomepageRecommendations(HOMEPAGE_SECTION_FETCH_TARGET, ids), 900);
const cachedRecommendations = async () => {
  const today = new Date().toISOString().slice(0, 10);
  const { ids, revision } = await measureHomepagePhase('database', () => readRecommendationIds(today));
  return revision ? cachedRecommendationRows({ ids, revision: today + revision }) : fallbackRecommendations(ids);
};

// Do not coalesce a document render with an interactive API request. Each
// must register its own cache intervals and use its own deadlines.
const readHomepageData = coalesceCatalogueRead(fetchHomepageData);
const readHomepageDocument = coalesceCatalogueRead(fetchHomepageData);

const MOST_ANTICIPATED_MAX_AGE_MS = 12 * 60 * 60 * 1000;
const EMPTY_MOST_ANTICIPATED = { data: [] as HomepageAnticipatedGame[], fetchedAt: null };

function isValidAnticipationSnapshot(fetchedAt: string | undefined): fetchedAt is string {
  if (!fetchedAt) return false;
  const age = Date.now() - Date.parse(fetchedAt);
  return age >= 0 && age <= MOST_ANTICIPATED_MAX_AGE_MS;
}

function isStillAnticipated(game: HomepageAnticipatedGame, today: string): boolean {
  const timing = game.releaseTiming;
  if (!timing) return game.tba || !game.released || game.released >= today;
  if (timing.precision === 'tba') return true;
  if (timing.precision === 'quarter') {
    const quarter = Number(timing.value.at(-1)) * 3;
    return timing.value.slice(0, 4) + '-' + String(quarter).padStart(2, '0') >= today.slice(0, 7);
  }
  return timing.value >= today.slice(0, timing.value.length);
}

const readAnticipated = coalesceCatalogueRead(async () => {
    const signal = currentHomepageSignal();
    const { loadExplore } = await import('@/lib/services/explore');
    // Keep a short reserve from the same loaded snapshot for windows that
    // expire between cache refreshes. No additional provider request.
    const data = await loadExplore('best-of-year', 1, HOMEPAGE_MOST_ANTICIPATED_TARGET * 2, undefined, undefined, 'default', '', undefined, { snapshotOnly: true, publishedOnly: true });
    signal?.throwIfAborted();
    if (data.source !== 'rawg' || data.degraded || !isValidAnticipationSnapshot(data.fetchedAt)) {
      throw new Error('Discovery snapshot temporarily unavailable');
    }
    const seen = new Set<string>();
    const items = data.items.filter(item => {
      if (seen.has(item.slug)) return false;
      seen.add(item.slug);
      return true;
    }).map(item => {
        return {
          rawgId: item.rawgId, slug: item.slug, name: item.name, released: item.released, tba: item.tba,
          earlyAccess: item.earlyAccess, releaseWindow: item.releaseWindow, releaseTiming: item.releaseTiming,
          alternateCover: item.alternateCover, wideArt: item.landscapeImage || (item.imageKind !== "cover" ? item.image : null), catalogueId: item.catalogueId, image: cardPortraits(item.image, item.landscapeImage).image,
          added: item.added, toplay: item.toplay, genres: item.genres, platforms: item.platforms,
        };
      });
    return { data: items, fetchedAt: data.fetchedAt };
  });

// The Home document already retains its last good render. On regeneration read
// the current saved feed directly so an inner stale entry cannot renew the old art.
const cachedAnticipated = homepageCache(
  readAnticipated,
  ["homepage-most-anticipated-v19"],
  { revalidate: 300 }
);

export async function loadHomepageData(): Promise<HomepageData> {
  return (await loadHomepageDataWithStatus()).data;
}

export async function loadHomepageDataWithStatus(): Promise<{ data: HomepageData; degraded: boolean }> {
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY) {
    return { data: EMPTY_HOMEPAGE_DATA, degraded: true };
  }

  return measureHomepagePhase('homepage_total', () => readCachedCatalogue(
    renderingCachedHome() ? readHomepageDocument : readHomepageData, EMPTY_HOMEPAGE_DATA,
  ));
}

export async function loadHomepageMostAnticipated(): Promise<HomepageAnticipatedGame[]> {
  return (await loadHomepageMostAnticipatedWithStatus()).data;
}

export async function loadHomepageMostAnticipatedWithStatus() {
  if (process.env.NEXT_PUBLIC_SUPABASE_URL) {
    try {
      // Next retains the last successful cache value during stale revalidation.
      // The isolated build may run outside the database region. Keep each
      // database call bounded and allow the full sequence only at build time.
      const snapshot = await boundedHomepageRead(renderingCachedHome() ? 9000 : 3500, renderingCachedHome() ? readAnticipated : cachedAnticipated);
      if (isValidAnticipationSnapshot(snapshot.fetchedAt)) {
        const today = new Date(Date.now()).toISOString().slice(0, 10);
        return {
          fetchedAt: snapshot.fetchedAt,
          degraded: false,
          data: selectHomepageAnticipated(snapshot.data.filter(game => (game.image || game.wideArt) && isStillAnticipated(game, today)), HOMEPAGE_MOST_ANTICIPATED_TARGET),
        };
      }
    } catch {
      // The independent rail can be omitted when no usable cached value exists.
    }
  }
  return { ...EMPTY_MOST_ANTICIPATED, degraded: true };
}

export function selectHomepageAnticipated<T extends { earlyAccess?: boolean }>(items: T[], limit: number): T[] {
  const unreleased = items.filter(item => !item.earlyAccess);
  const milestones = items.filter(item => item.earlyAccess);
  const reserved = Math.min(3, milestones.length);
  const slate = unreleased.slice(0, Math.max(0, limit - reserved));
  for (const [index, milestone] of milestones.slice(0, reserved).entries()) {
    slate.splice(Math.min(slate.length, 4 + index * 5), 0, milestone);
  }
  return [...slate, ...milestones.slice(reserved)].slice(0, limit);
}

function resolveHomepageSection<T>(result: PromiseSettledResult<T>, label: string, fallback: T): T {
  if (result.status === "fulfilled") {
    return result.value;
  }

  console.error(`[homepage] Failed to load ${label}:`, result.reason);
  return fallback;
}

export async function fetchHomepageData(): Promise<HomepageData> {
  // Initial and background page renders may queue behind two other database rounds. The
  // interactive API deadlines remain independent of the page render.
  const pageRender = renderingCachedHome();
  // Rail cache lookups can overlap. The queue above caps database refreshes
  // even when stale lookups start background work together.
  const [heroResult, trendingPrimaryResult, newReleasesResult, topRatedResult, recsResult] = await Promise.allSettled([
    measureHomepagePhase('rail_hero', () => boundedHomepageRead(pageRender ? 18000 : 9000, readCurrentHomepageHero)),
    measureHomepagePhase('rail_trending', () => boundedHomepageRead(pageRender ? 18000 : 7500, cachedTrending)),
    measureHomepagePhase('rail_new_releases', () => boundedHomepageRead(pageRender ? 18000 : 7500, cachedNewReleases)),
    measureHomepagePhase('rail_top_rated', () => boundedHomepageRead(pageRender ? 18000 : 9000, cachedTopRated)),
    measureHomepagePhase('rail_recommendations', () => boundedHomepageRead(pageRender ? 18000 : 9000, cachedRecommendations)),
  ]);

  const types = await savedChartTypes();
  const finishSelection = startHomepagePhase('candidate_selection');
  const heroRaw = (heroResult.status === 'rejected' && heroResult.reason instanceof IncompleteCatalogueRead
    ? heroResult.reason.data as Game[]
    : resolveHomepageSection(heroResult, "hero rail", [] as Game[])).filter(game => game.headerImage);
  const trendingRaw = resolveHomepageSection(trendingPrimaryResult, "trending rail", [] as GameRow[]);
  const popularity = homeActivityPreview(trendingRaw.filter(row => eligibleForChart(row, types)), HOMEPAGE_RAIL_TARGET, Date.now());
  // Order picks like the Top Rated chart. Sorting by score alone put small
  // games with a few hundred reviews ahead of ones a million people rated.
  const topRatedRaw = orderByEvidence(resolveHomepageSection(topRatedResult, "top rated rail", [] as Game[]));
  const newReleasesRaw = resolveHomepageSection(newReleasesResult, "new releases rail", [] as Game[]);
  const recsRaw = orderByEvidence(resolveHomepageSection(recsResult, "recommendations rail", [] as Game[]));
  const sectionResults: Record<string, PromiseSettledResult<unknown>> = {
    hero: heroResult, trending: trendingPrimaryResult, newReleases: newReleasesResult,
    topRated: topRatedResult, recommendations: recsResult,
  };

  const { claim, wasClaimed } = createHomepageSlots();

  const trendingCandidates = popularity.map(({row, reason}) => ({...mapGameRow(row), trendingReason: reason}));
  const newReleaseCandidates = newReleasesRaw;

  // Claim in display priority. Protect the bounded popularity pool from reuse by Top Rated.
  const hero = rotateHomepageOpening(claim(heroRaw, HOMEPAGE_HERO_TARGET, "hero"));
  // The combined preview preserves both Browse leaders, including hero overlaps.
  const trending = trendingCandidates.slice(0, HOMEPAGE_RAIL_TARGET);
  claim(trending, HOMEPAGE_RAIL_TARGET, "trending");
  const topRated = claim(topRatedRaw.filter(game => eligibleForChart(game, types)), HOMEPAGE_RAIL_TARGET, "topRated");
  const admittedReleases = prioritizeReleases(newReleaseCandidates.filter(game =>
    eligibleForChart(game, types) && !wasClaimed(game)));
  const newReleases = claim(admittedReleases, HOMEPAGE_RAIL_TARGET, "newReleases");
  const exclusiveRecommendations = withoutShownEditions(
    recsRaw.filter(game => eligibleForChart(game, types) && !wasClaimed(game)), [...hero, ...trending, ...topRated, ...newReleases],
  );
  const recommendationRanks = new Map(exclusiveRecommendations.map((game, index) => [game.id, -index / 8]));
  const rankedRecommendations = diversifyRecommendations(exclusiveRecommendations, exclusiveRecommendations.length,
    game => recommendationRanks.get(game.id)!, game => Number(game.releaseDate.slice(0, 4)), game => [
      `audience:${game.reviewCount >= 35_000 ? 'large' : game.reviewCount >= 5_000 ? 'medium' : 'small'}`,
      ...(game.genres[0] ? [`primary:${game.genres[0].toLowerCase()}`] : []),
      ...(game.hltbMain ? [`length:${game.hltbMain <= 8 ? 'short' : game.hltbMain <= 25 ? 'medium' : 'long'}`] : []),
    ]);
  const recommendations = claim(rankedRecommendations, HOMEPAGE_RAIL_TARGET, "recommendations");

  finishSelection();
  return admitCataloguePayload({ hero, trending, topRated, newReleases, deals: [], recommendations }, sectionResults);
}

/** Verdict score weighed by how many people rated the game. */
export function orderByEvidence(games: Game[]): Game[] {
  const rank = (game: Game) => evidenceRank({ steam_app_id: game.steamAppId ?? null, steam_total_count: game.steamReviewCount ?? game.reviewCount,
    review_count: game.reviewCount, verdict_score: game.verdictScore ?? game.score, slug: game.slug });
  return games.map((game, index) => ({ game, index, rank: rank(game) }))
    .sort((a, b) => b.rank - a.rank || a.index - b.index).map(({ game }) => game);
}

export function rotateHomepageOpening(games: Game[], now = Date.now()): Game[] {
  const today = new Date(now).toISOString().slice(0, 10);
  const opening = games.filter(game => !game.isProvisional && game.releaseDate && game.releaseDate <= today).slice(0, 3);
  if (opening.length < 2) return games;
  const lead = opening[Math.floor(now / 86_400_000) % opening.length];
  return [lead, ...games.filter(game => game.id !== lead.id)];
}

function prioritizeById<T extends { id: string }>(primary: T[], fallback: T[], limit: number): T[] {
  const ids = new Set<string>();
  const result: T[] = [];
  for (const item of [...primary, ...fallback]) {
    if (result.length === limit) break;
    if (ids.has(item.id)) continue;
    ids.add(item.id);
    result.push(item);
  }
  return result;
}
