"use client";

import { hasRealScore } from '@/lib/utils/display-score';
import { Gamepad2 } from "lucide-react";
import type { GameCardData } from "@/lib/types";
import { verdictConfidencePercent } from "@/lib/utils/scoring";
import { scoreColor, cn, sourceLabel, scoreGlowClass, getStableYear } from "@/lib/utils";
import VerdictBadge from "@/components/ui/VerdictBadge";
import { PlatformMarks } from "@/components/ui/PlatformIcon";
import SafeImage from "@/components/ui/SafeImage";
import { OrientedCardImage } from "@/components/CatalogueCardArtwork";
import { artworkKind, catalogueGameHref, upcomingGameHref } from "@/lib/utils/artwork";
import CatalogueCardDestination from "@/components/CatalogueCardDestination";
import { formatReleaseTiming } from '@/lib/utils/release-timing';
import { growthCaption } from '@/lib/utils/growth-caption';
import SteamObservationTime from "@/components/SteamObservationTime";

type RenderedGameCard = Omit<GameCardData, "verdictSummary"> & Partial<Pick<GameCardData, "verdictSummary">>;

interface GameCardProps {
  game: RenderedGameCard & { reviewCount?: number; currentPlayers?: number; steamReviewCount?: number };
  priority?: boolean;
  prefetch?: boolean;
  className?: string;
  variant?: "default" | "spotlight" | "compact";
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

function isUnreleased(game: RenderedGameCard): boolean {
  return game.isProvisional || game.verdictLabel === "COMING SOON";
}

const compactPlayers = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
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

function BlurImage({ src, alt, sizes, priority, className }: {
  src: string; alt: string; sizes?: string; priority?: boolean; className?: string;
}) {
  sizes ??= "(max-width: 640px) 44vw, (max-width: 768px) 208px, (max-width: 1024px) 224px, 240px";
  if (artworkKind(src) === 'artwork') return <OrientedCardImage image={src} alt={alt} layout="portrait" sizes={sizes} priority={priority} />;
  return (
    <>
      <div
        className="absolute inset-0 bg-gradient-to-br from-accent/20 via-surface-2 to-pixel-cyan/10 flex items-center justify-center"
      >
        <Gamepad2 className="w-7 h-7 text-accent/30" />
      </div>
      <SafeImage
        src={src}
        alt={alt}
        fill
        sizes={sizes}
        priority={priority}
        quality={75}
        className={cn(
          "object-cover transition-transform duration-300",
          className
        )}
        fallback={<Gamepad2 className="w-7 h-7 text-accent/30" />}
        fallbackClassName="flex items-center justify-center bg-surface-2"
      />
    </>
  );
}

export default function GameCard({
  game,
  priority = false,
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
  const growth = measured ? growthCaption(game) : null;
  const signal = measured && (
    <>
      <span className="block">{game.trendingReason}</span>
      {growth && <span className="block font-medium text-foreground">{growth}</span>}
      <span className="block text-[11px] leading-4">Observed <SteamObservationTime observedAt={game.playersUpdatedAt} /></span>
    </>
  );
  const label = [
    game.title,
    measured && `${game.currentPlayers?.toLocaleString('en-US')} Steam players`,
    measured && game.trendingReason,
    growth,
    measured && `Observed ${new Date(game.playersUpdatedAt!).toUTCString()}`,
    position != null && `Result ${position}`,
    status,
    status !== "Date TBA" && yearFromGame(game),
    rated && `${ratingLabel} ${game.score} out of 100`,
    rated && game.confidence != null && game.confidence < 0.3 && "Limited rating evidence",
  ].filter(Boolean).join(", ");
  if (variant === "compact") {
    const confidence = rated && !game.isPreview ? verdictConfidencePercent(game) : undefined;
    const count = game.reviewCount;
    const established = game.trendingReason === 'Established Popularity'
      && Number.isSafeInteger(game.steamReviewCount) && (game.steamReviewCount ?? 0) > 0;
    return (
      <CatalogueCardDestination href={href} label={label} prefetch={prefetch}
        className="group flex items-center gap-2 rounded-xl px-2 py-3 hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-accent sm:gap-4 sm:px-4 sm:py-2">
        {position != null && <span className="w-7 shrink-0 text-center text-xs tabular-nums text-secondary">
          <span className="sr-only">Result </span>{position}
        </span>}
        <div className="relative grid h-16 w-12 shrink-0 place-items-center overflow-hidden rounded-md bg-surface-2">
          {game.coverImage ? <BlurImage src={game.coverImage} alt="" sizes="48px" priority={priority} />
            : <Gamepad2 aria-hidden className="size-5 text-secondary" />}
        </div>
        <span className="grid min-w-0 flex-1 items-center gap-1 text-xs text-secondary md:grid-cols-[minmax(0,1fr)_12rem_9rem] md:gap-x-4">
          <span className="block text-sm font-semibold text-foreground [overflow-wrap:anywhere] group-hover:underline sm:text-base">{game.title}</span>
          <span className="flex flex-wrap items-center gap-2 md:col-start-1 md:row-start-2">
            {status && <span>{status}</span>}
            {status !== "Date TBA" && yearFromGame(game)}
            <PlatformMarks platforms={game.platforms} />
          </span>
          {rated && !game.isPreview && (
            <span className="block tabular-nums md:col-start-2 md:row-span-2 md:row-start-1">
              {count != null && Number.isSafeInteger(count) && count > 0
                ? `${count.toLocaleString("en-US")} scoring review${count === 1 ? "" : "s"}` : "Review count unavailable"}
              {confidence != null && ` · ${confidence}% confidence`}
              {confidence != null && (game.confidence ?? 0) < 0.3 && " · Limited evidence"}
            </span>
          )}
          {game.trendingReason && <span className="grid min-w-0 gap-1 tabular-nums md:col-start-3 md:row-span-2 md:row-start-1">
            {measured ? <>
              <span className="font-semibold text-foreground">{game.currentPlayers?.toLocaleString('en-US')} Steam players</span>
              {signal}
            </> : established ? <span>{game.steamReviewCount?.toLocaleString('en-US')} Steam reviews</span>
              : <span className="w-fit">{game.trendingReason}</span>}
          </span>}
        </span>
        <span className="w-14 shrink-0 text-center text-xs text-secondary sm:w-20">
          {rated ? <><span className="block text-xl font-bold tabular-nums text-foreground">{game.score}</span>{ratingLabel}</> : "Unrated"}
        </span>
      </CatalogueCardDestination>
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
              <BlurImage
                key={game.coverImage}
                src={game.coverImage}
                alt=""
                sizes="(max-width: 640px) 88vw, (max-width: 1024px) 320px, 360px"
                className="object-cover motion-safe:group-hover:scale-[1.03]"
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
    <CatalogueCardDestination href={href} label={label} prefetch={prefetch} className={cn("block group rounded-2xl focus-visible:outline-2 focus-visible:outline-accent", className)}>
      <article
        className={cn(
          "relative rounded-2xl border border-border bg-surface overflow-hidden signal-card h-full hover:border-border-hover",
          hasRealScore(game) ? scoreGlowBorder(game.score) : "hover:shadow-[0_0_20px_-8px_rgba(168,85,247,0.1)]"
        )}
      >
        <div className="relative catalogue-poster-frame overflow-hidden">
          {game.coverImage ? (
            <BlurImage
              key={game.coverImage}
              src={game.coverImage}
              alt=""
              sizes="(max-width: 640px) 44vw, (max-width: 768px) 208px, (max-width: 1024px) 224px, 240px"
              className="object-cover motion-safe:group-hover:scale-[1.03]"
              priority={priority}
            />
          ) : (
            <div className="absolute inset-0 bg-gradient-to-br from-accent/20 via-surface-2 to-pixel-cyan/10 flex items-center justify-center">
              <Gamepad2 className="w-8 h-8 text-accent/35" />
            </div>
          )}

          <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/20 to-transparent opacity-60 group-hover:opacity-80 transition-opacity duration-300" />

          <div className="absolute inset-x-2.5 top-2.5 flex flex-row-reverse flex-wrap items-start gap-1">
            {hasRealScore(game) && (
              <div
                className={cn(
                  "rounded-xl px-2 py-1 flex items-center gap-1",
                  "hero-score-palette bg-[#050509] border border-white/15 text-base font-bold tabular-nums",
                  scoreColor(game.score),
                  "transition-colors duration-150"
                )}
                title={ratingTitle}
              >
                {game.score}
                <span className="text-[10px] text-white/80 font-medium uppercase">{ratingLabel}</span>
              </div>
            )}
            {isUnreleased(game) && (
              <div className="rounded-xl px-2 py-1 bg-accent/70 backdrop-blur-md border border-white/10 text-[10px] font-bold text-white">
                {game.verdictLabel === 'CANCELLED' ? 'Cancelled' : game.releaseStatus === 'early-access' ? 'Early Access' : game.releaseDateTba ? 'Date TBA' : 'Coming Soon'}
              </div>
            )}
            {!isUnreleased(game) && game.verdictLabel === "JUST RELEASED" && (
              <div className="rounded-xl px-2 py-1 bg-pixel-cyan/70 backdrop-blur-md border border-white/10 text-[10px] font-bold text-white">
                Just Released
              </div>
            )}

            {yearFromGame(game) && (
              <div className="mr-auto">
                <span className="text-[10px] text-white/70 bg-black/50 backdrop-blur-md px-2 py-0.5 rounded-lg font-medium border border-white/5">
                  {yearFromGame(game)}
                </span>
              </div>
            )}
          </div>

          <PlatformMarks platforms={game.platforms}
            className="platform-on-art absolute bottom-2.5 left-2.5 rounded-md bg-black/80 px-1.5 py-1 text-white" />

        </div>

        <div className="p-3 sm:p-3.5 space-y-1.5">
          <h3 className="catalogue-card-title break-words text-sm font-semibold leading-5 text-foreground line-clamp-2 group-hover:text-accent transition-colors">
            {game.title}
          </h3>

          {game.verdictLabel === 'NOT YET RATED' && <VerdictBadge label={game.verdictLabel} size="sm" />}
          {hasRealScore(game) && game.confidence != null && game.confidence < 0.3 && <p className="text-xs text-secondary">Limited rating evidence</p>}
          {measured ? (
            <div className="text-xs leading-4 text-secondary tabular-nums">
              <p className="font-medium text-foreground">{compactPlayers.format(game.currentPlayers!)} Steam players</p>
              {signal}
            </div>
          ) : <div className="flex flex-wrap items-center gap-1 text-xs text-secondary font-medium min-h-[16px]">
            {game.releaseStatus === 'early-access' && !isUnreleased(game) ? <span className="font-semibold text-accent">Early Access</span> : game.genres.length > 0 ? game.genres.slice(0, 2).map((g, i) => (
              <span key={g}>
                {i > 0 && <span className="mx-0.5 opacity-40">&middot;</span>}
                {g}
              </span>
            )) : <span className="opacity-0">—</span>}
          </div>}
        </div>
      </article>
    </CatalogueCardDestination>
  );
}
