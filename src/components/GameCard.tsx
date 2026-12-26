"use client";

import { hasRealScore } from '@/lib/utils/display-score';
import { ArrowRight, Gamepad2 } from "lucide-react";
import type { GameCardData } from "@/lib/types";
import { verdictConfidencePercent } from "@/lib/utils/scoring";
import { scoreColor, cn, sourceLabel, scoreGlowClass, getStableYear } from "@/lib/utils";
import VerdictBadge from "@/components/ui/VerdictBadge";
import { PlatformMarks } from "@/components/ui/PlatformIcon";
import { OrientedCardImage } from "@/components/CatalogueCardArtwork";
import { catalogueGameHref, upcomingGameHref } from "@/lib/utils/artwork";
import CatalogueCardDestination from "@/components/CatalogueCardDestination";
import { formatReleaseTiming } from '@/lib/utils/release-timing';
import { growthEvidence } from '@/lib/utils/growth-caption';
import CardActivity from "./CardActivity";

type RenderedGameCard = Omit<GameCardData, "verdictSummary"> & Partial<Pick<GameCardData, "verdictSummary">>;

interface GameCardProps {
  game: RenderedGameCard & { reviewCount?: number; currentPlayers?: number; steamReviewCount?: number };
  priority?: boolean;
  belowHero?: boolean;
  prefetch?: boolean;
  className?: string;
  variant?: "default" | "spotlight" | "compact" | "studio";
  position?: number;
}

function yearFromGame(game: RenderedGameCard): string | null {
  if (game.releaseStatus === 'early-access' && /^\d{4}-\d{2}-\d{2}$/.test(game.releaseDate)) {
    return getStableYear(game.releaseDate);
  }
  if (game.releaseTiming?.precision==='day') return formatReleaseTiming(game.releaseTiming);
  return game.releaseTiming ? game.releaseTiming.precision === 'tba' ? null : game.releaseTiming.value.slice(0, 4)
    : getStableYear(game.releaseDate);
}

/** One or two facts that help someone choose. Release state comes first. */
function cardFacts(game: RenderedGameCard): string[] {
  const year = yearFromGame(game);
  if (game.verdictLabel === 'CANCELLED') return ['Cancelled'];
  if (isUnreleased(game)) return [game.releaseStatus === 'early-access' ? 'Early Access' : game.releaseDateTba ? 'Date TBA' : year ? 'Coming ' + year : 'Coming soon'];
  const state = game.releaseStatus === 'early-access' ? 'Early Access' : game.verdictLabel === 'JUST RELEASED' ? 'Just released'
    : game.verdictLabel === 'NOT YET RATED' ? 'Not yet rated' : null;
  return [state, year, state ? null : game.genres[0]].filter((fact): fact is string => Boolean(fact));
}

function isUnreleased(game: RenderedGameCard): boolean {
  return game.isProvisional || game.verdictLabel === "COMING SOON";
}

// The activity button must never be nested in the game's link. Stretch the
// linked title over these cards while leaving the evidence control above it.
function CardFrame({ measured, ...props }: React.ComponentProps<typeof CatalogueCardDestination> & { measured: boolean }) {
  return measured ? <div className={cn("relative", props.className)}>{props.children}</div>
    : <CatalogueCardDestination {...props} />;
}

const momentumDateFormat = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", timeZone: "UTC" });

function TrendingEvidence({ game }: { game: RenderedGameCard }) {
  if (!game.trendingReason) return null;
  const observed = game.trendingReason === "Past Momentum" ? Date.parse(game.playersUpdatedAt ?? "") : NaN;
  return (
    <span className="block text-[9px] font-bold text-white bg-black/75 px-2 py-0.5 rounded-lg border border-white/20 whitespace-nowrap">
      {game.trendingReason}
      {Number.isFinite(observed) && <time dateTime={game.playersUpdatedAt}> · {momentumDateFormat.format(observed)}</time>}
    </span>
  );
}

function scoreGlowBorder(score: number): string {
  if (score >= 80) return "hover:shadow-[0_0_20px_-8px_rgba(74,222,128,0.15)]";
  if (score >= 65) return "hover:shadow-[0_0_20px_-8px_rgba(163,230,53,0.15)]";
  if (score >= 45) return "hover:shadow-[0_0_20px_-8px_rgba(250,204,21,0.15)]";
  return "hover:shadow-[0_0_20px_-8px_rgba(248,113,113,0.15)]";
}

export function GameListHeading({ numbered }: { numbered: boolean }) {
  return (
    <div className="game-row game-row-heading bg-surface-2 text-xs font-semibold text-secondary" aria-hidden="true">
      {numbered && <span className="text-center">#</span>}
      <span className="col-span-2">Game</span>
      <span>Release</span>
      <span>Platforms</span>
      <span className="text-right">Scoring reviews</span>
      <span className="text-center">Score</span>
    </div>
  );
}

export default function GameCard({
  game,
  priority = false,
  belowHero = false,
  prefetch = false,
  className,
  variant = "default",
  position,
}: GameCardProps) {
  const identity = { slug: game.slug, rawgId: game.rawgId ?? 0, catalogueId: game.isPreview ? undefined : game.id };
  const href = game.isPreview && isUnreleased(game)
    ? upcomingGameHref({ ...identity, name: game.title, released: game.releaseDate }) : catalogueGameHref(identity);
  const ratingLabel = game.isPreview ? sourceLabel(game.scoreSource) || 'Provider' : 'Verdict';
  const ratingTitle = game.isPreview
    ? `${ratingLabel} rating: ${game.score}`
    : `Verdict score: ${game.score}. Provider ratings are separate; this score accounts for review confidence.`;
  const status = game.verdictLabel === "CANCELLED" ? "Cancelled"
    : game.releaseStatus === "early-access" ? "Early Access"
    : isUnreleased(game) ? game.releaseDateTba ? "Date TBA" : "Upcoming"
    : game.verdictLabel === "JUST RELEASED" ? "Just released" : null;
  // Chromium excludes nested articles from a link's computed name. Give
  // every variant a title-first name independent of artwork and hydration.
  const rated = hasRealScore(game);
  const measured = ['Trending Up', 'Popular Now', 'Past Momentum'].includes(game.trendingReason ?? '')
      && Number.isSafeInteger(game.currentPlayers) && (game.currentPlayers ?? 0) > 0
      && Number.isFinite(Date.parse(game.playersUpdatedAt ?? ''));
  const growth = measured ? growthEvidence(game) : null;
  const signal = measured && <CardActivity title={game.title} count={game.currentPlayers!}
    observedAt={game.playersUpdatedAt!} historical={game.trendingReason === 'Past Momentum'} growth={growth} />;
  const showEvidence = variant === "compact" && rated && !game.isPreview;
  const confidence = showEvidence ? verdictConfidencePercent(game) : undefined;
  const count = game.reviewCount;
  const reviews = showEvidence && count != null && Number.isSafeInteger(count) && count > 0 ? count.toLocaleString('en-US') : null;
  const label = [
    game.title,
    position != null && `Result ${position}`,
    game.isPreview && 'Preview',
    (variant === 'compact' || variant === 'studio') && game.platforms.join(', '),
    showEvidence && (reviews ? `${reviews} scoring review${count === 1 ? '' : 's'}` : 'Review count unavailable'),
    confidence != null && `${confidence}% confidence`,
    status,
    status !== "Date TBA" && yearFromGame(game),
    rated && `${ratingLabel} ${game.score} out of 100`,
    rated && game.confidence != null && game.confidence < 0.3 && "Limited rating evidence",
  ].filter(Boolean).join(", ");
  const title = measured ? <CatalogueCardDestination href={href} label={label} prefetch={prefetch}
    className="after:absolute after:inset-0 after:z-10 after:rounded-xl focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-accent">
    {game.title}
  </CatalogueCardDestination> : game.title;
  if (variant === "studio") {
    const year = status === 'Date TBA' ? null : yearFromGame(game);
    return (
      <CatalogueCardDestination href={href} label={label} prefetch={prefetch}
        className="group block rounded-2xl focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent">
        <article className="grid items-center gap-5 overflow-hidden rounded-2xl border border-border bg-surface transition-colors group-hover:border-accent sm:grid-cols-[40%_1fr] sm:gap-0">
          <div className="catalogue-poster-frame relative mx-auto w-full overflow-hidden">
            {game.coverImage ? (
              <OrientedCardImage layout="portrait" image={game.coverImage} alt="" priority={priority}
                sizes="(min-width: 896px) 346px, (min-width: 640px) 40vw, (min-width: 320px) 286px, 92vw" />
            ) : <Gamepad2 aria-hidden="true" className="absolute inset-0 m-auto size-12 text-secondary" />}
          </div>
          <div className="flex min-w-0 flex-col items-start gap-3 px-5 pb-4 sm:gap-5 sm:p-7 md:gap-6 md:p-10">
            {rated && <div title={ratingTitle} className="flex items-center gap-2 text-sm font-semibold">
              <span className={cn("score-stamp text-xl", scoreColor(game.score))}>{game.score}</span>
              {ratingLabel}
              {game.confidence != null && game.confidence < 0.3 && <span className="text-xs text-secondary">Limited evidence</span>}
            </div>}
            <div className="space-y-2">
              <h2 className="text-2xl font-bold leading-tight tracking-tight text-foreground [overflow-wrap:anywhere] md:text-4xl">{game.title}</h2>
              <p className="text-sm leading-relaxed text-secondary [overflow-wrap:anywhere]">
                {[game.isPreview && 'Preview', status, year, ...game.genres.slice(0,3)].filter(Boolean).join(' · ')}
              </p>
            </div>
            <PlatformMarks platforms={game.platforms} size={18} limit={6} className="flex-wrap" />
            <span className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-accent/10 px-4 text-sm font-semibold text-accent group-hover:bg-accent/20">
              View game <ArrowRight aria-hidden="true" className="size-4 motion-safe:transition-transform motion-safe:group-hover:translate-x-1" />
            </span>
          </div>
        </article>
      </CatalogueCardDestination>
    );
  }
  if (variant === "compact") {
    const established = game.trendingReason === 'Established Popularity'
      && Number.isSafeInteger(game.steamReviewCount) && (game.steamReviewCount ?? 0) > 0;
    const date = status !== "Date TBA" && yearFromGame(game);
    return (
      <CardFrame measured={measured} href={href} label={label} prefetch={prefetch}
        className="group game-row text-xs tabular-nums text-secondary hover:bg-surface-2 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent">
        {position != null && <span className="result-index text-center">{position}</span>}
        <div className="result-cover catalogue-poster-frame relative overflow-hidden rounded-md bg-surface-2">
          <OrientedCardImage image={game.coverImage} layout="portrait" sizes="48px" priority={priority} />
        </div>
        <span className="result-title min-w-0">
          <span className="block text-sm font-semibold text-foreground [overflow-wrap:anywhere] group-hover:underline sm:text-base">{title}</span>
          {game.isPreview && <span className="text-accent">Preview</span>}
          {game.trendingReason && <span className="@container/activity block">
            {measured ? signal : established ? <span>{game.steamReviewCount?.toLocaleString('en-US')} Steam reviews</span>
              : game.trendingReason}
          </span>}
        </span>
        <span className="result-release">{[status, date].filter(Boolean).join(' · ') || '—'}</span>
        <span className="result-platforms"><PlatformMarks platforms={game.platforms} limit={4} /></span>
        <span className="result-evidence">
          {showEvidence ? <>
            <span className="result-count font-semibold text-foreground">{reviews ?? 'Unavailable'}</span>
            <span className="result-caption">{reviews ? count === 1 ? ' review' : ' reviews' : ' review count'}</span>
            {confidence != null && <span className="result-confidence">{confidence}% confidence</span>}
            {confidence != null && (game.confidence ?? 0) < 0.3 && <span> · Limited evidence</span>}
          </> : <span className="result-empty">—</span>}
        </span>
        <span className="result-score text-center">
          {rated ? <>
            <span className={cn("score-stamp", scoreColor(game.score))} title={ratingTitle}>{game.score}</span>
            {game.isPreview && <span className="block [overflow-wrap:anywhere]">{ratingLabel}</span>}
          </> : "Unrated"}
        </span>
      </CardFrame>
    );
  }
  if (variant === "spotlight") {
    return (
      <CatalogueCardDestination href={href} label={label} prefetch={prefetch} className={cn("block group rounded-2xl focus-visible:outline-2 focus-visible:outline-accent", className)}>
        <article
          className={cn(
            "relative rounded-2xl border border-border bg-surface overflow-hidden signal-card h-full hover:border-border-hover",
            hasRealScore(game) ? scoreGlowBorder(game.score) : "hover:shadow-[0_0_20px_-8px_rgba(168,85,247,0.12)]"
          )}
        >
          <div className="relative catalogue-poster-frame overflow-hidden">
            {game.coverImage ? (
              <OrientedCardImage layout="portrait" belowHero={belowHero} image={game.coverImage}
                alt=""
                sizes="(max-width: 640px) 88vw, (max-width: 1024px) 320px, 360px"
                priority={priority}
              />
            ) : (
              <div className="absolute inset-0 bg-gradient-to-br from-accent/20 via-surface-2 to-pixel-cyan/10 flex items-center justify-center">
                <Gamepad2 className="w-8 h-8 text-accent/35" />
              </div>
            )}
            <div className="absolute inset-0 card-image-gradient" />
            {hasRealScore(game) ? (
              <div
                className={cn(
                  "absolute top-3 right-3 rounded-xl px-2.5 py-1 flex items-center gap-1.5",
                  "hero-score-palette bg-[#050509] border border-white/15 text-lg font-bold tabular-nums",
                  scoreColor(game.score),
                  "group-hover:" + scoreGlowClass(game.score),
                  "transition-colors duration-150"
                )}
                title={ratingTitle}
              >
                {game.score}
                <span className="text-[10px] text-white/80 font-medium uppercase">{ratingLabel}</span>
              </div>
            ) : isUnreleased(game) ? (
              <div className="absolute top-3 right-3 rounded-xl px-2.5 py-1 bg-accent/70 backdrop-blur-md border border-white/10 text-[10px] font-bold text-white">
                {game.verdictLabel === 'CANCELLED' ? 'Cancelled' : game.releaseStatus === 'early-access' ? 'Early Access' : game.releaseDateTba ? 'Date TBA' : 'Coming Soon'}
              </div>
            ) : game.verdictLabel === "JUST RELEASED" ? (
              <div className="absolute top-3 right-3 rounded-xl px-2.5 py-1 bg-pixel-cyan/70 backdrop-blur-md border border-white/10 text-[10px] font-bold text-white">
                Just Released
              </div>
              ) : null}

              {game.trendingReason && (
                <div className="absolute bottom-3 right-3 z-[1]">
                  <TrendingEvidence game={game} />
                </div>
              )}
            </div>

          <div className="absolute bottom-0 left-0 right-0 p-4 space-y-2 z-[1]">
            <div className="flex flex-wrap items-center gap-1.5">
              <PlatformMarks platforms={game.platforms} className="platform-on-art rounded-md bg-black/80 px-1.5 py-1 text-white" />
              {yearFromGame(game) && <span className="ml-auto text-[10px] font-medium text-white/70">{yearFromGame(game)}</span>}
            </div>
            <h3 className="text-base font-bold text-white leading-tight line-clamp-2 group-hover:text-accent transition-colors drop-shadow-md">
              {game.title}
            </h3>
            {game.releaseStatus === 'early-access' && !isUnreleased(game) && <p className="text-xs font-medium text-white/80">Early Access</p>}
            {(hasRealScore(game) || game.verdictLabel === 'NOT YET RATED') && <VerdictBadge label={game.verdictLabel} size="sm" />}
            {hasRealScore(game) && game.confidence != null && game.confidence < 0.3 && <p className="text-[10px] text-white/70">Limited rating evidence</p>}
            {game.verdictSummary && (
              <p className="text-xs text-white/60 line-clamp-2 leading-relaxed">
                {game.verdictSummary}
              </p>
            )}
          </div>
        </article>
      </CatalogueCardDestination>
    );
  }

  return (
    <CardFrame measured={measured} href={href} label={label} prefetch={prefetch} className={cn("block group rounded-2xl focus-visible:outline-2 focus-visible:outline-accent", className)}>
      <article
        className={cn(
          "relative flex flex-col rounded-2xl border border-border bg-surface overflow-hidden signal-card h-full hover:border-border-hover",
          hasRealScore(game) ? scoreGlowBorder(game.score) : "hover:shadow-[0_0_20px_-8px_rgba(168,85,247,0.1)]"
        )}
      >
        <div className="relative catalogue-poster-frame overflow-hidden">
          {game.coverImage ? (
            <OrientedCardImage layout="portrait" belowHero={belowHero} image={game.coverImage}
              alt=""
              sizes={belowHero
                ? "(min-width: 1024px) 240px, (min-width: 768px) 224px, (min-width: 640px) 208px, 176px"
                : "(max-width: 640px) 44vw, (max-width: 768px) 208px, (max-width: 1024px) 224px, 240px"}
              priority={priority}
            />
          ) : (
            <div className="absolute inset-0 bg-gradient-to-br from-accent/20 via-surface-2 to-pixel-cyan/10 flex items-center justify-center">
              <Gamepad2 className="w-8 h-8 text-accent/35" />
            </div>
          )}

        </div>

        <div className={cn("flex flex-1 flex-col gap-1.5 p-2.5 sm:p-3", measured && "@container/activity")}>
          <h3 title={game.title} className="catalogue-card-title break-words text-sm font-semibold leading-5 text-foreground group-hover:text-accent transition-colors">
            {title}
          </h3>
          <p className="catalogue-card-facts flex min-h-6 min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs font-medium text-secondary">
            {game.isPreview && <span className="font-semibold text-accent">Preview</span>}
            {hasRealScore(game) && <span className={cn("score-stamp", scoreColor(game.score))} title={ratingTitle}>
              {game.score}{game.isPreview && <span className="text-xs font-medium"> {ratingLabel}</span>}</span>}
            <span className="min-w-0 [overflow-wrap:anywhere]">{cardFacts(game).join(' · ')}</span>
          </p>
          {hasRealScore(game) && game.confidence != null && game.confidence < 0.3 && <p className="text-xs text-secondary">Limited evidence</p>}
          {measured && signal}
          <PlatformMarks platforms={game.platforms} limit={4} className="mt-auto pt-0.5 text-secondary" />
        </div>
      </article>
    </CardFrame>
  );
}
