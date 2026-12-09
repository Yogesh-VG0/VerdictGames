"use client";

import { useEffect, useRef, useState, useSyncExternalStore, type PointerEvent } from "react";
import CatalogueCardDestination from "@/components/CatalogueCardDestination";
import { motion, useSpring, useTransform } from "framer-motion";
import { ArrowRight, ChevronLeft, ChevronRight, Pause, Play } from "lucide-react";
import HeroImage from "@/components/ui/HeroImage";
import SafeImage from "@/components/ui/SafeImage";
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
const artworkPositions = { left: 'object-[20%_center]', right: 'object-[80%_center]' };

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
  if (game.releaseStatus === 'early-access' && /^\d{4}-\d{2}-\d{2}$/.test(game.releaseDate)) {
    return `Since ${formatReleaseTiming({ precision: 'day', value: game.releaseDate })}`;
  }
  if (game.releaseTiming) return formatReleaseTiming(game.releaseTiming);
  if (/^\d{4}-\d{2}-\d{2}$/.test(game.releaseDate)) {
    return formatReleaseTiming({ precision: "day", value: game.releaseDate });
  }
}

export default function HeroCarousel({ games, interval = 7000 }: { games: SpotlightGame[]; interval?: number }) {
  const [page, setPage] = useState(0);
  const [playback, setPlayback] = useState<'default' | 'playing' | 'paused'>('default');
  const [hovered, setHovered] = useState(false);
  const [resumeUnderPointer, setResumeUnderPointer] = useState(false);
  const playbackOutline = useRef<SVGRectElement>(null);
  const clock = useRef({ page: 0, interval, remaining: interval });
  const touch = useRef<{ x: number; y: number } | undefined>(undefined);
  const swiped = useRef(false);
  const scrub = useRef<{ pointerId: number; x: number; y: number; index: number; dragging: boolean } | undefined>(undefined);
  const suppressIndicatorClick = useRef(false);
  const [scrubbing, setScrubbing] = useState(false);
  const indicatorPosition = useSpring(0, { stiffness: 510, damping: 38 });
  const indicatorOffset = useTransform(indicatorPosition, value => `${value * 100}%`);
  const reducedMotion = useSyncExternalStore(subscribeMotion, () => window.matchMedia(motionPreference).matches, () => false);
  const desktop = useSyncExternalStore(subscribeDesktop, () => window.matchMedia(desktopPlayback).matches, () => false);
  const hidden = useSyncExternalStore(subscribeVisibility, () => document.hidden, () => false);
  const playing = playback === 'playing' || playback === 'default' && desktop;
  const rotating = playing && (!hovered || resumeUnderPointer) && !hidden && !reducedMotion && !scrubbing && games.length > 1;
  const index = games.length ? ((page % games.length) + games.length) % games.length : 0;
  const game = games[index];

  useEffect(() => {
    if (scrubbing) return;
    // Wrapping from the last slide should not sweep through every indicator.
    if (reducedMotion || Math.abs(indicatorPosition.get() - index) > 2) indicatorPosition.jump(index);
    else indicatorPosition.set(index);
  }, [index, indicatorPosition, reducedMotion, scrubbing]);

  useEffect(() => {
    if (clock.current.page !== page || clock.current.interval !== interval) {
      clock.current = { page, interval, remaining: interval };
    }
    const { remaining } = clock.current;
    const outline = playbackOutline.current;
    const offset = String(100 * remaining / interval);
    if (outline) outline.style.strokeDashoffset = offset;
    if (!rotating) return;

    const started = performance.now();
    const progress = outline?.animate([{ strokeDashoffset: offset }, { strokeDashoffset: '0' }], {
      duration: remaining, fill: 'forwards',
    });
    const timeout = window.setTimeout(() => setPage(value => value + 1), remaining);
    return () => {
      clock.current.remaining = Math.max(0, remaining - (performance.now() - started));
      window.clearTimeout(timeout);
      progress?.cancel();
    };
  }, [page, interval, reducedMotion, rotating]);

  function moveBy(offset: number) {
    setPage(value => value + offset);
  }

  function startScrub(event: PointerEvent<HTMLDivElement>) {
    suppressIndicatorClick.current = false;
    if (event.pointerType !== 'touch' || !event.isPrimary || !window.matchMedia('(width < 640px)').matches) return;
    scrub.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, index, dragging: false };
  }

  function moveScrub(event: PointerEvent<HTMLDivElement>) {
    const gesture = scrub.current;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    if (!gesture.dragging) {
      const dx = Math.abs(event.clientX - gesture.x);
      const dy = Math.abs(event.clientY - gesture.y);
      if (dy > dx && dy >= 6) { scrub.current = undefined; return; }
      if (dx < 6 || dx <= dy) return;
      gesture.dragging = true;
      suppressIndicatorClick.current = true;
      event.currentTarget.setPointerCapture(event.pointerId);
      setScrubbing(true);
    }
    const { left, width } = event.currentTarget.getBoundingClientRect();
    const position = Math.max(0, Math.min(games.length - 1, (event.clientX - left) * games.length / width - 0.5));
    const selected = Math.round(position);
    if (gesture.index !== selected) {
      gesture.index = selected;
      setPage(selected);
    }
    if (reducedMotion) indicatorPosition.jump(selected);
    else indicatorPosition.set(position);
  }

  function finishScrub(event: PointerEvent<HTMLDivElement>) {
    if (scrub.current?.pointerId !== event.pointerId) return;
    const { dragging } = scrub.current;
    scrub.current = undefined;
    if (dragging) {
      setScrubbing(false);
    } else if (event.type === 'pointerup') {
      // Some touch browsers suppress the synthesized click after a drag.
      const button = event.target instanceof Element && event.target.closest<HTMLButtonElement>('button[data-slide-index]');
      if (button) setPage(Number(button.dataset.slideIndex));
    }
  }

  function togglePlayback() {
    setPlayback(playing ? 'paused' : 'playing');
    setResumeUnderPointer(!playing && hovered);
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
      className="mx-auto max-w-[1400px] px-3 pt-3 outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent sm:px-6 sm:pt-5"
      onFocus={event => {
        if (event.target.matches(':focus-visible')) setPlayback('paused');
      }}
      onKeyDown={event => {
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || games.length < 2) return;
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          event.preventDefault();
          moveBy(event.key === 'ArrowRight' ? 1 : -1);
        }
      }}
    >
      <div role="group" aria-roledescription="slide" aria-label={`${index + 1} of ${games.length}`}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => { setHovered(false); setResumeUnderPointer(false); }}
        onPointerDown={() => { swiped.current = false; }}
        onClick={event => {
          if (!reducedMotion && games.length > 1 && !swiped.current && event.detail > 0 &&
              !(event.target instanceof Element && event.target.closest('a,button')) && !window.getSelection()?.toString()) {
            togglePlayback();
          }
        }}
        className="touch-pan-y overflow-hidden rounded-[1.35rem] border border-border bg-surface lg:grid lg:h-[27rem] lg:grid-cols-[minmax(20rem,1fr)_minmax(0,2fr)] lg:grid-rows-[minmax(0,1fr)] xl:h-[29rem]"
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
          if (Math.abs(dx) >= 45 && Math.abs(dx) > Math.abs(dy)) {
            swiped.current = true;
            moveBy(dx < 0 ? 1 : -1);
          }
        }}
      >
        <div className={cn("relative aspect-[2.35/1] overflow-hidden bg-[#15101d] sm:aspect-[2.7/1] lg:col-start-2 lg:row-start-1 lg:aspect-auto",
          !reducedMotion && games.length > 1 && "cursor-pointer")}>
          <div key={game.id} className={cn('absolute inset-0', scrubbing
            ? 'motion-safe:animate-[hero-scrub-in_180ms_ease-out]' : 'motion-safe:animate-[hero-art-in_260ms_ease-out]')}>
            <HeroImage
              src={game.headerImage ?? ""}
              alt=""
              alternate={game.heroArtworkFallback}
              sizes="(min-width: 1400px) 902px, (min-width: 1024px) 66vw, (min-width: 640px) calc(100vw - 48px), calc(100vw - 24px)"
              priority={page === 0 && index === 0}
              className={game.heroArtworkMobileFocalPoint ? artworkPositions[game.heroArtworkMobileFocalPoint] : 'object-center'}
            />
          </div>
        </div>
        <div className="flex h-[18.5rem] min-w-0 flex-col justify-center border-t border-border px-5 py-4 sm:h-[22rem] sm:px-8 lg:col-start-1 lg:row-start-1 lg:h-full lg:border-r lg:border-t-0 lg:py-7 xl:px-10">
          <div key={game.id} className="flex max-w-[34rem] flex-col items-start gap-2.5 motion-safe:animate-[hero-copy-in_220ms_ease-out] sm:gap-3">
            <p className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-xs">
              <span className="rounded-full border border-accent/25 bg-accent/8 px-2.5 py-1 font-semibold text-accent">{getHeroReason(game)}</span>
              {release && <span className="font-medium text-secondary">{release}</span>}
            </p>
            <h1 className="line-clamp-2 break-words text-pretty text-[clamp(1.75rem,3.2vw,3.25rem)] font-bold leading-[1.04] tracking-[-0.04em] text-foreground">{game.title}</h1>
            {summary && <p className="line-clamp-3 max-w-[37ch] text-sm leading-relaxed text-secondary sm:text-base lg:line-clamp-4">{summary}</p>}
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-secondary">
              {showVerdict && <div className="flex items-center gap-2" aria-label={`Verdict score ${game.score} out of 100`}>
                <ScoreRing score={game.score} size={38} strokeWidth={2.5} />
                <span className="grid gap-0.5 text-[10px] font-semibold">Verdict <VerdictBadge label={game.verdictLabel} size="sm" /></span>
              </div>}
              {!game.isProvisional && game.score > 0 && !showVerdict && <span className="text-xs">Limited rating evidence</span>}
              <PlatformMarks platforms={game.platforms} size={17} className="sm:rounded-md sm:border sm:border-border sm:px-2 sm:py-1.5" />
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-2">
              <CatalogueCardDestination href={`/game/${game.slug}`}
                className="inline-flex min-h-11 items-center gap-2.5 rounded-lg bg-[#7444bd] px-4 text-sm font-semibold text-white hover:bg-[#6236a5] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
                {showVerdict ? 'Read verdict' : 'View game'}<ArrowRight size={16} aria-hidden="true" />
              </CatalogueCardDestination>
              {game.trailerUrl && <a href={game.trailerUrl} target="_blank" rel="noopener noreferrer"
                className="inline-flex min-h-11 items-center gap-2 rounded-lg px-3 text-sm font-semibold text-foreground hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
                <Play size={15} aria-hidden="true" /> Trailer
              </a>}
            </div>
          </div>
        </div>
      </div>
      {games.length > 1 && <div className="mt-1 flex flex-col items-stretch justify-between gap-1 sm:mt-2.5 sm:gap-2 lg:flex-row lg:items-center lg:gap-3">
        <div className="flex shrink-0 items-center justify-end gap-1.5 sm:gap-2 lg:order-2">
          <span className="mr-auto text-xs font-medium tabular-nums text-secondary lg:mr-1" aria-hidden="true">{index + 1} / {games.length}</span>
          {!reducedMotion && <button type="button"
            className={cn(buttonStyle, "relative w-[5.75rem] gap-1.5 text-xs font-semibold")}
            onClick={togglePlayback}
            aria-label={playing ? 'Pause slideshow' : 'Play slideshow'}>
            <svg aria-hidden="true" viewBox="0 0 92 44" className="pointer-events-none absolute inset-0 size-full overflow-visible text-accent">
              <rect ref={playbackOutline} x="1" y="1" width="90" height="42" rx="21" pathLength="100"
                fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeDasharray="100" strokeDashoffset="100" />
            </svg>
            {playing ? <Pause size={15} aria-hidden="true" /> : <Play size={15} aria-hidden="true" />}
            {playing ? 'Pause' : 'Play'}
          </button>}
          <button type="button" className={buttonStyle} aria-label="Previous game" onClick={() => moveBy(-1)}><ChevronLeft size={19} /></button>
          <button type="button" className={buttonStyle} aria-label="Next game" onClick={() => moveBy(1)}><ChevronRight size={19} /></button>
        </div>
        <div role="group" style={{ gridTemplateColumns: `repeat(${games.length}, minmax(0, 1fr))` }}
          className="relative order-first grid min-w-0 flex-1 touch-pan-y select-none sm:gap-1.5"
          onPointerDown={startScrub} onPointerMove={moveScrub} onPointerUp={finishScrub}
          onPointerCancel={finishScrub}
          onLostPointerCapture={event => {
            // Implicit touch capture starts on the individual button. Its
            // bubbling loss does not end the rail's new capture.
            if (event.target === event.currentTarget) finishScrub(event);
          }}
          onClickCapture={event => {
            if (suppressIndicatorClick.current && event.detail !== 0) {
              suppressIndicatorClick.current = false;
              event.stopPropagation();
            }
          }}
          aria-label="Select a featured game">
          {games.map((entry, position) => (
            <button type="button" key={entry.id} data-slide-index={position} onClick={() => setPage(position)}
              aria-label={`Go to slide ${position + 1}: ${entry.title}`} aria-current={position === index ? 'true' : undefined} title={entry.title}
              className={cn('relative flex h-8 min-w-0 items-center overflow-hidden rounded-md px-0.5 focus-visible:outline-2 focus-visible:outline-accent sm:h-11 sm:rounded-lg sm:border-2 sm:bg-surface-2 sm:px-0',
                position === index ? 'sm:border-accent' : 'sm:border-border sm:hover:border-secondary')}>
              <span aria-hidden="true" className="h-1 w-full rounded-full bg-border sm:hidden" />
              <span className="absolute inset-0 hidden sm:block">
                <SafeImage src={entry.coverImage || entry.headerImage || ''} alt="" fill sizes="88px" quality={75}
                  className="object-cover object-[50%_35%]" fallback={<span className="text-sm font-semibold text-secondary">{position + 1}</span>} />
              </span>
            </button>
          ))}
          <motion.span aria-hidden="true" style={{ width: `${100 / games.length}%`, x: indicatorOffset }}
            className="pointer-events-none absolute inset-y-0 left-0 flex items-center px-0.5 sm:hidden">
            <span className={cn('h-1 w-full rounded-full bg-accent motion-safe:transition-transform', scrubbing && 'motion-safe:scale-x-[1.28]')} />
          </motion.span>
        </div>
        <p className="sr-only" aria-live={rotating ? 'off' : 'polite'}>{game.title}, {index + 1} of {games.length}</p>
      </div>}
      {reducedMotion && <span className="sr-only">Autoplay off · reduced motion</span>}
    </section>
  );
}
