"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { ChevronLeft, ChevronRight, Pause, Play } from "lucide-react";
import { motion } from "framer-motion";
import HeroImage from "@/components/ui/HeroImage";
import { PlatformMarks } from "@/components/ui/PlatformIcon";
import ScoreRing from "@/components/ui/ScoreRing";
import VerdictBadge from "@/components/ui/VerdictBadge";
import type { SpotlightGame } from "@/lib/ui/homepage-props";
import { cn } from "@/lib/utils";
import { getHeroReason, getHeroSummary } from "@/lib/utils/homepageHero";
import { formatReleaseTiming } from "@/lib/utils/release-timing";

const motionPreference = "(prefers-reduced-motion: reduce)";
const desktopPlayback = "(min-width: 1024px) and (hover: hover) and (pointer: fine)";
const buttonStyle = "inline-flex size-11 shrink-0 items-center justify-center rounded-full border border-border text-foreground hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";

function subscribeMotion(callback: () => void) {
  const media = window.matchMedia(motionPreference);
  media.addEventListener("change", callback);
  return () => media.removeEventListener("change", callback);
}

function subscribeDesktop(callback: () => void) {
  const media = window.matchMedia(desktopPlayback);
  media.addEventListener("change", callback);
  return () => media.removeEventListener("change", callback);
}

function subscribeVisibility(callback: () => void) {
  document.addEventListener('visibilitychange', callback);
  return () => document.removeEventListener('visibilitychange', callback);
}

function releaseLabel(game: SpotlightGame) {
  if (game.originalEarlyAccessDay && game.releaseDate) {
    return `Full release ${game.releaseDate.slice(0, 4)} · Early Access ${game.originalEarlyAccessDay.slice(0, 4)}`;
  }
  if (game.releaseTiming) return formatReleaseTiming(game.releaseTiming);
  if (/^\d{4}-\d{2}-\d{2}$/.test(game.releaseDate)) {
    return game.releaseStatus === 'early-access'
      ? `Since ${game.releaseDate.slice(0, 4)}`
      : formatReleaseTiming({ precision: "day", value: game.releaseDate });
  }
}

export default function HeroCarousel({ games, interval = 7000 }: { games: SpotlightGame[]; interval?: number }) {
  const [page, setPage] = useState(0);
  const [playback, setPlayback] = useState<'default' | 'playing' | 'paused'>('default');
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const touch = useRef<{ x: number; y: number } | undefined>(undefined);
  const reducedMotion = useSyncExternalStore(subscribeMotion, () => window.matchMedia(motionPreference).matches, () => false);
  const desktop = useSyncExternalStore(subscribeDesktop, () => window.matchMedia(desktopPlayback).matches, () => false);
  const hidden = useSyncExternalStore(subscribeVisibility, () => document.hidden, () => false);
  const playing = playback === 'playing' || playback === 'default' && desktop;
  const rotating = playing && !hovered && !focused && !hidden && !reducedMotion && games.length > 1;
  const index = ((page % games.length) + games.length) % games.length;
  const game = games[index];

  useEffect(() => {
    if (!rotating) return;
    const timeout = window.setTimeout(() => setPage(value => value + 1), interval);
    return () => window.clearTimeout(timeout);
  }, [page, interval, rotating]);

  function moveBy(offset: number) {
    setPlayback('paused');
    setPage(value => value + offset);
  }

  if (!game) return null;
  const showVerdict = !game.isProvisional && game.score > 0 && (game.confidence ?? 0) >= 0.3;
  const summary = getHeroSummary(game);
  const release = releaseLabel(game);

  return (
    <section
      aria-roledescription="carousel"
      aria-label="Featured games"
      role="region"
      tabIndex={0}
      className="mx-auto max-w-[1400px] touch-pan-y px-3 pt-3 outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent sm:px-6 sm:pt-5"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false); }}
      onKeyDown={event => {
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || games.length < 2) return;
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          event.preventDefault();
          moveBy(event.key === 'ArrowRight' ? 1 : -1);
        }
      }}
      onTouchStart={event => {
        if (event.touches.length !== 1) { touch.current = undefined; return; }
        const point = event.touches[0];
        touch.current = { x: point.clientX, y: point.clientY };
      }}
      onTouchCancel={() => { touch.current = undefined; }}
      onTouchEnd={event => {
        const start = touch.current;
        touch.current = undefined;
        if (!start || games.length < 2 || !event.changedTouches.length) return;
        const dx = event.changedTouches[0].clientX - start.x;
        const dy = event.changedTouches[0].clientY - start.y;
        if (Math.abs(dx) >= 45 && Math.abs(dx) > Math.abs(dy)) moveBy(dx < 0 ? 1 : -1);
      }}
    >
      <div className="overflow-hidden rounded-2xl border border-border bg-surface lg:relative lg:isolate lg:min-h-[min(36vw,520px)] lg:bg-[#15101d]">
        <motion.div
          key={game.id}
          initial={reducedMotion ? false : { opacity: 0.7 }}
          animate={{ opacity: 1 }}
          transition={{ duration: reducedMotion ? 0 : 0.22 }}
          className="relative aspect-[2/1] overflow-hidden bg-[#15101d] sm:aspect-[5/2] lg:absolute lg:inset-y-0 lg:right-0 lg:w-[78%] lg:aspect-auto"
        >
          <HeroImage
            src={game.headerImage ?? ""}
            alt=""
            alternate={game.heroArtworkFallback}
            sizes="(min-width: 1440px) 1055px, (min-width: 1024px) 78vw, 100vw"
            priority={page === 0 && index === 0}
            className={game.heroArtworkMobileFocalPoint === 'right' ? 'object-[72%_center] lg:object-[66%_center]' : 'object-center'}
          />
          <div aria-hidden="true" className="pointer-events-none absolute inset-y-0 left-0 hidden w-3/4 bg-gradient-to-r from-[#15101d] via-[#15101d]/75 to-transparent lg:block" />
        </motion.div>
        <div className="relative flex min-h-[255px] flex-col justify-end px-5 py-5 sm:min-h-[230px] sm:px-8 lg:min-h-[min(36vw,520px)] lg:px-10 lg:py-10 xl:px-12">
          <div className="flex max-w-[36rem] flex-col items-start gap-3">
            <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-semibold text-accent lg:text-[#e0caff]">
              {getHeroReason(game)}
              {release && <span className="border-l border-border pl-2 font-medium text-secondary lg:border-white/30 lg:text-[#e0dbe7]">{release}</span>}
            </p>
            <h1 className="line-clamp-2 text-balance text-[clamp(1.75rem,4vw,4.25rem)] font-bold leading-[1.04] tracking-[-0.035em] text-foreground lg:text-white">{game.title}</h1>
            {summary && <p className="line-clamp-3 max-w-[29rem] text-sm leading-relaxed text-secondary sm:line-clamp-2 sm:text-base lg:text-[#e0dbe7]">{summary}</p>}
            <div className="flex min-h-9 flex-wrap items-center gap-x-3 gap-y-2 text-secondary lg:text-[#e0dbe7]">
              {showVerdict && <div className="flex items-center gap-2">
                <ScoreRing score={game.score} size={34} strokeWidth={2.5} />
                <VerdictBadge label={game.verdictLabel} size="sm" />
              </div>}
              {!game.isProvisional && game.score > 0 && !showVerdict && <span className="text-xs">Limited rating evidence</span>}
              <PlatformMarks platforms={game.platforms} size={16} className="rounded-md bg-black/80 px-2 py-1 text-white platform-on-art" />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Link href={`/game/${game.slug}`} prefetch={false}
                className="inline-flex min-h-10 items-center rounded-lg bg-[#7444bd] px-4 text-sm font-semibold text-white hover:bg-[#6236a5] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
                {showVerdict ? 'Read verdict' : 'View game'}
              </Link>
              {game.trailerUrl && <a href={game.trailerUrl} target="_blank" rel="noopener noreferrer"
                className="inline-flex min-h-10 items-center gap-2 rounded-lg px-3 text-sm font-semibold text-foreground hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent lg:text-white lg:hover:bg-white/10">
                <Play size={15} aria-hidden="true" /> Trailer
              </a>}
            </div>
          </div>
        </div>
      </div>
      {games.length > 1 && <div className="flex min-h-14 flex-wrap items-center justify-between gap-x-2 gap-y-0.5 px-1 sm:gap-x-3">
        <div className="flex items-center gap-1 sm:gap-2">
          {!reducedMotion && <button type="button" className={buttonStyle} onClick={() => setPlayback(playing ? 'paused' : 'playing')}
            aria-label={playing ? 'Pause slideshow' : 'Play slideshow'}>
            {playing ? <Pause size={16} /> : <Play size={16} />}
          </button>}
          <button type="button" className={buttonStyle} aria-label="Previous game" onClick={() => moveBy(-1)}><ChevronLeft size={19} /></button>
          <button type="button" className={buttonStyle} aria-label="Next game" onClick={() => moveBy(1)}><ChevronRight size={19} /></button>
          <span className="hidden text-xs tabular-nums text-secondary sm:inline" aria-hidden="true">{index + 1} / {games.length}</span>
        </div>
        <div className="flex min-w-0 items-center" aria-label="Select a featured game">
          {games.map((entry, position) => (
            <button type="button" key={entry.id} onClick={() => { setPlayback('paused'); setPage(position); }}
              aria-label={`Go to slide ${position + 1}: ${entry.title}`} aria-current={position === index ? 'true' : undefined} title={entry.title}
              className="grid h-11 w-8 shrink-0 place-items-center rounded-md focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent sm:w-10">
              <span aria-hidden="true" className={cn("h-1.5 rounded-full", position === index ? 'w-4 bg-accent' : 'w-1.5 bg-secondary')} />
            </button>
          ))}
        </div>
        <p className="sr-only" aria-live={rotating ? 'off' : 'polite'}>{game.title}, {index + 1} of {games.length}</p>
      </div>}
      {reducedMotion && <span className="sr-only">Autoplay off · reduced motion</span>}
    </section>
  );
}
