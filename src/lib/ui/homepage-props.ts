import type { Game, GameCardData } from "@/lib/types";
import { getHeroSummary } from "@/lib/utils/homepageHero";

// Only the spotlight variant of GameCard renders a verdict summary.
export type RailCard = Omit<GameCardData, "verdictSummary">;
export type BrowseCard = RailCard & Pick<Game, "developer" | "publisher" | "reviewCount" | "steamReviewCount">;

// React Flight encodes explicit undefined values, even for optional props.
// Only trim newly allocated transport objects, never a cached game record.
function omitUndefined<T extends object>(props: T): T {
  for (const key in props) {
    if (props[key] === undefined) delete props[key];
  }
  return props;
}

export function toHomepageCard(game: Game, activity = false): RailCard {
  const { id, slug, title, coverImage, platforms, genres, releaseDate, releaseDateTba, score,
    verdictLabel, confidence, scoreSource, isPreview, rawgId, isProvisional,
    releaseStatus, releaseTiming, trendingReason, playersUpdatedAt } = game;
  return omitUndefined({ id, slug, title, coverImage, platforms, genres, releaseDate, releaseDateTba, score,
    verdictLabel, confidence, scoreSource, isPreview, rawgId, isProvisional,
    releaseStatus, releaseTiming, trendingReason: activity ? trendingReason : undefined,
    ...(activity && ['Past Momentum', 'Popular Now', 'Trending Up'].includes(trendingReason ?? '') ? { playersUpdatedAt, currentPlayers: game.currentPlayers, momentum: game.momentum } : {}),
  });
}

export function toBrowseCard(game: Game, trending: boolean): BrowseCard {
  const { developer, publisher, reviewCount, steamReviewCount } = game;
  return omitUndefined({ ...toHomepageCard(game, trending), developer, publisher, reviewCount, steamReviewCount });
}

type HeroFields = Pick<Game,
  "id" | "slug" | "title" | "coverImage" | "headerImage" | "heroArtworkFallback" | "heroArtworkMobileFocalPoint" |
  "score" | "confidence" | "verdictLabel" | "releaseStatus" | "releaseDate" | "releaseTiming" |
  "originalEarlyAccessDay" | "isProvisional" | "platforms" | "trailerUrl" | "spotlightReason" | "isFeaturedManual" | "isFree">;
export type SpotlightGame = HeroFields & (Pick<Game, "description" | "steamAppId"> | { summary: string | null });

export function toSpotlightGame(game: Game): SpotlightGame {
  const { id, slug, title, coverImage, headerImage, heroArtworkFallback, heroArtworkMobileFocalPoint,
    score, confidence, verdictLabel, releaseStatus, releaseDate, releaseTiming, originalEarlyAccessDay, isProvisional,
    platforms, trailerUrl, spotlightReason, isFeaturedManual, isFree } = game;
  return omitUndefined({ id, slug, title, coverImage, headerImage, heroArtworkFallback, heroArtworkMobileFocalPoint,
    score, confidence, verdictLabel, releaseStatus, releaseDate, releaseTiming, originalEarlyAccessDay, isProvisional,
    platforms, trailerUrl, spotlightReason, isFeaturedManual, isFree, summary: getHeroSummary(game) ?? null });
}
