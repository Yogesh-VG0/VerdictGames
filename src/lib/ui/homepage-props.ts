import type { Game, GameCardData } from "@/lib/types";

export type SpotlightGame = Pick<Game,
  "id" | "slug" | "title" | "coverImage" | "headerImage" | "heroArtworkFallback" | "heroArtworkMobileFocalPoint" |
  "description" | "verdictSummary" | "score" | "confidence" | "verdictLabel" | "releaseStatus" | "steamAppId" |
  "releaseDate" | "releaseTiming" | "originalEarlyAccessDay" | "isProvisional" | "platforms" | "genres" | "hltbMain" | "trailerUrl" |
  "currentPlayers" | "playersUpdatedAt" | "spotlightReason" | "isFeaturedManual" | "featured" |
  "priceCurrent" | "priceLowest" | "isFree">;

export function toHomepageCard(game: Game, activity = false): GameCardData {
  const { id, slug, title, coverImage, platforms, genres, releaseDate, releaseDateTba, score,
    verdictLabel, verdictSummary, confidence, scoreSource, isPreview, rawgId, isProvisional,
    releaseStatus, releaseTiming, trendingReason, playersUpdatedAt } = game;
  return { id, slug, title, coverImage, platforms, genres, releaseDate, releaseDateTba, score,
    verdictLabel, verdictSummary, confidence, scoreSource, isPreview, rawgId, isProvisional,
    releaseStatus, releaseTiming, trendingReason: activity ? trendingReason : undefined,
    ...(activity && ['Past Momentum', 'Popular Now', 'Trending Up'].includes(trendingReason ?? '') ? { playersUpdatedAt, currentPlayers: game.currentPlayers, momentum: game.momentum } : {}),
  };
}

export function toSpotlightGame(game: Game): SpotlightGame {
  const { id, slug, title, coverImage, headerImage, heroArtworkFallback, heroArtworkMobileFocalPoint, description,
    verdictSummary, score, confidence, verdictLabel, releaseStatus, releaseDate, releaseTiming, originalEarlyAccessDay, isProvisional,
    platforms, genres, hltbMain, trailerUrl, currentPlayers, playersUpdatedAt, spotlightReason,
    isFeaturedManual, featured, priceCurrent, priceLowest, isFree, steamAppId } = game;
  return { id, slug, title, coverImage, headerImage, heroArtworkFallback, heroArtworkMobileFocalPoint, description,
    verdictSummary, score, confidence, verdictLabel, releaseStatus, releaseDate, releaseTiming, originalEarlyAccessDay, isProvisional,
    platforms, genres, hltbMain, trailerUrl, currentPlayers, playersUpdatedAt, spotlightReason,
    isFeaturedManual, featured, priceCurrent, priceLowest, isFree, steamAppId };
}
