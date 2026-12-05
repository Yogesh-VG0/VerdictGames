"use client";

import { useState, useEffect, useCallback, useRef, useSyncExternalStore } from "react";
import Link from "next/link";
import { motion, AnimatePresence, type Variants } from "framer-motion";
import type { SpotlightGame } from "@/lib/ui/homepage-props";
import VerdictBadge from "@/components/ui/VerdictBadge";
import ScoreRing from "@/components/ui/ScoreRing";
import PixelButton from "@/components/ui/PixelButton";
import PlatformIcon from "@/components/ui/PlatformIcon";
import { OrientedCardImage } from "@/components/CatalogueCardArtwork";
import { collapsePlatforms } from "@/lib/utils/platform";
import { cn, getStableYear } from "@/lib/utils";
import {getHeroSummary} from '@/lib/utils/homepageHero';
import { getFreshPlayerSignals } from '@/lib/utils/trending';

interface HeroCarouselProps {
  games: SpotlightGame[];
  /** Auto-advance interval in ms (default: 6000) */
  interval?: number;
}

const slideVariants: Variants = {
  enter: {
    opacity: 0,
  },
  center: {
    opacity: 1,
    transition: {
      opacity: { duration: 0.24, ease: [0.23, 1, 0.32, 1] as [number, number, number, number] },
    },
  },
  exit: {
    opacity: 0,
    transition: {
      opacity: { duration: 0.18, ease: [0.23, 1, 0.32, 1] as [number, number, number, number] },
    },
  },
};

const SWIPE_THRESHOLD = 40;
const SWIPE_VELOCITY = 300;
const reducedMotionQuery = "(prefers-reduced-motion: reduce)";

function subscribeToReducedMotion(callback: () => void) {
  const media = window.matchMedia(reducedMotionQuery);
  media.addEventListener("change", callback);
  return () => media.removeEventListener("change", callback);
}

const readReducedMotion = () => window.matchMedia(reducedMotionQuery).matches;
const readServerReducedMotion = () => false;

export default function HeroCarousel({ games, interval = 6000 }: HeroCarouselProps) {
  const [[page, direction], setPage] = useState([0, 0]);
  const [isPaused, setIsPaused] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const reducedMotion = useSyncExternalStore(subscribeToReducedMotion, readReducedMotion, readServerReducedMotion);
  const paused = isPaused || hovered || focused || Boolean(reducedMotion);
  const isSwiping = useRef(false);
  const isAnimating = useRef(false);
  const touchStart = useRef<{ x: number; y: number; time: number } | null>(null);
  const containerRef = useRef<HTMLElement>(null);

  const slideCount = games.length;
  const currentIndex = ((page % slideCount) + slideCount) % slideCount;
  const game = games[currentIndex];
  const prioritizeHeroImage = page === 0 && direction === 0 && currentIndex === 0;

  const paginate = useCallback(
    (newDirection: number) => {
      if (isAnimating.current) return;
      isAnimating.current = true;
      setPage(([p]) => [p + newDirection, newDirection]);
      setTimeout(() => { isAnimating.current = false; }, 240);
    },
    []
  );

  const goToSlide = useCallback(
    (targetIndex: number) => {
      if (isAnimating.current) return;
      isAnimating.current = true;
      setPage(([, ]) => [targetIndex, targetIndex > currentIndex ? 1 : -1]);
      setTimeout(() => { isAnimating.current = false; }, 240);
    },
    [currentIndex]
  );

  // Touch handlers for mobile swipe — applied to entire hero section
  const handleTouchStart = useCallback((e: React.TouchEvent) => {
    const touch = e.touches[0];
    touchStart.current = { x: touch.clientX, y: touch.clientY, time: Date.now() };
    isSwiping.current = false;
  }, []);

  const handleTouchMove = useCallback((e: React.TouchEvent) => {
    if (!touchStart.current) return;
    const dx = Math.abs(e.touches[0].clientX - touchStart.current.x);
    const dy = Math.abs(e.touches[0].clientY - touchStart.current.y);
    // Mark as swiping if horizontal movement dominates
    if (dx > 10 && dx > dy) {
      isSwiping.current = true;
    }
  }, []);

  const handleTouchEnd = useCallback((e: React.TouchEvent) => {
    if (!touchStart.current) return;
    const touch = e.changedTouches[0];
    const dx = touch.clientX - touchStart.current.x;
    const dy = Math.abs(touch.clientY - touchStart.current.y);
    const dt = Date.now() - touchStart.current.time;
    const velocity = Math.abs(dx) / (dt || 1) * 1000;

    // Only count horizontal swipes (not vertical scroll)
    if (Math.abs(dx) > dy && (Math.abs(dx) > SWIPE_THRESHOLD || velocity > SWIPE_VELOCITY)) {
      if (dx < 0) paginate(1);
      else paginate(-1);
    }
    touchStart.current = null;
    // Delay clearing swipe flag so click handlers can check it
    setTimeout(() => { isSwiping.current = false; }, 150);
  }, [paginate]);

  // Click-to-pause/play (for non-interactive areas)
  const handleHeroClick = useCallback((e: React.MouseEvent) => {
    // Don't toggle pause if user was swiping
    if (isSwiping.current) return;
    // Don't toggle if clicking a button, link, or interactive element
    const target = e.target as HTMLElement;
    if (target.closest("a, button, [role='button'], input, [data-interactive]")) return;
    setIsPaused((p) => !p);
  }, []);

  // Keyboard navigation (left/right arrows)
  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.target !== e.currentTarget && (e.target as Element).closest('a,button,input')) return;
    if (e.key === "ArrowLeft") {
      paginate(-1);
    } else if (e.key === "ArrowRight") {
      paginate(1);
    } else if (e.key === " " || e.key === "Spacebar") {
      e.preventDefault();
      setIsPaused((p) => !p);
    }
  }, [paginate]);

  // Auto-advance
  useEffect(() => {
    if (paused || slideCount <= 1) return;
    const timer = setInterval(() => paginate(1), interval);
    return () => clearInterval(timer);
  }, [paused, slideCount, interval, paginate]);

  if (!game) return null;
  const hasLimitedEvidence = game.score > 0 && game.confidence != null && game.confidence < 0.3;
  const showVerdict = !game.isProvisional && game.score > 0 && !hasLimitedEvidence;
  const { players: freshPlayers } = getFreshPlayerSignals({
    current_players: game.currentPlayers,
    players_updated_at: game.playersUpdatedAt,
  });

  // Context-aware reason label per slide
  const getReasonLabel = (g: SpotlightGame): string => {
    if (g.releaseStatus === 'early-access') return "Early Access";
    if (g.spotlightReason) return g.spotlightReason;
    if (g.isFeaturedManual) return "Editor's Pick";
    if (g.isProvisional || g.verdictLabel === "COMING SOON") return "Upcoming";
    if (g.verdictLabel === "JUST RELEASED") return "Recent Release";
    if (showVerdict && g.score >= 90) return "Top Rated";
    if (g.priceCurrent === 0 || g.isFree) return "Free to Play";
    if (g.priceLowest && g.priceCurrent && g.priceCurrent < g.priceLowest) return "On Sale";
    if (g.featured) return "Featured";
    return "Spotlight";
  };

  return (
    <section
      ref={containerRef}
      className="relative overflow-hidden group outline-none hero-score-palette"
      style={{ perspective: "1200px" }}
      tabIndex={0}
      role="region"
      aria-roledescription="carousel"
      aria-label="Featured games"
      onKeyDown={handleKeyDown}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      onClick={handleHeroClick}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocusCapture={() => setFocused(true)}
      onBlurCapture={event => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false); }}
    >

      {/* Background images */}
      <div
        className="relative h-[70vh] sm:h-[72vh] md:h-[75vh] min-h-[380px] max-h-[700px] sm:max-h-[800px] overflow-hidden"
      >
        <AnimatePresence initial={false} custom={direction} mode="sync">
          <motion.div
            key={page}
            custom={direction}
            variants={reducedMotion ? { enter: { opacity: 1 }, center: { opacity: 1 }, exit: { opacity: 1 } } : slideVariants}
            initial={reducedMotion ? false : 'enter'}
            animate="center"
            exit="exit"
            className="absolute inset-0"
            style={{ transformStyle: "preserve-3d" }}
          >
            {game.headerImage ? (
              <OrientedCardImage layout="landscape" sizes="100vw"
                image={game.headerImage}
                alternate={game.heroArtworkFallback}
                alt={game.title}
                className={game.heroArtworkMobileFocalPoint === 'right'
                  ? 'object-[69%_center] md:object-[56%_center]'
                  : 'object-center md:object-[56%_center]'}
                priority={prioritizeHeroImage}
              />
            ) : (
              <div className="w-full h-full bg-gradient-to-br from-accent/20 via-surface to-pixel-cyan/10" />
            )}
          </motion.div>
        </AnimatePresence>

        {/* Cinematic gradient overlay — stronger left-to-right + bottom-to-top for text readability */}
        <div className="absolute inset-0 bg-gradient-to-t from-black via-black/50 to-black/10 z-[1]" />
        <div className="absolute inset-0 bg-gradient-to-r from-black/65 via-black/10 to-transparent z-[1]" />
      </div>

      {/* Content overlay — receives touch events for swipe */}
      <div className="absolute bottom-0 left-0 right-0 z-[2]">
      <div className="max-w-[1400px] mx-auto px-4 sm:px-6 pb-20 sm:pb-8 md:pb-12">
          <div
            key={`content-${currentIndex}`}
            className="space-y-2.5 sm:space-y-3"
          >
            {/* Reason label */}
            <span className="inline-flex items-center gap-2 text-[10px] sm:text-xs font-bold uppercase tracking-[0.15em] text-accent">
              <span className="w-1.5 h-1.5 bg-accent rounded-full animate-pixel-pulse" />
              {getReasonLabel(game)}
              <span className="h-px w-6 bg-accent/40" />
            </span>

            {/* Title */}
            <h1 className="text-xl sm:text-3xl md:text-4xl lg:text-5xl font-bold hero-overlay-text leading-[1.1] max-w-2xl drop-shadow-lg">
              {game.title}
            </h1>

            {/* Score + Verdict + Platforms */}
            <div className="flex items-center gap-2 sm:gap-3 flex-wrap">
              {showVerdict && <div className="flex flex-col items-center gap-0.5">
                <ScoreRing score={game.score} size={40} strokeWidth={3} className="sm:hidden" />
                <ScoreRing score={game.score} size={56} strokeWidth={3} className="hidden sm:block" />
                <span className="text-[9px] font-medium hero-overlay-text-muted uppercase tracking-wider opacity-70">
                  Verdict
                </span>
              </div>}
              {!hasLimitedEvidence && <VerdictBadge label={game.verdictLabel} size="lg" />}
              <div className="hidden sm:flex items-center gap-2.5 flex-wrap">
                {(() => {
                  const { visible, overflow } = collapsePlatforms(game.platforms, 4);
                  return (
                    <>
                      {visible.map((p) => (
                        <PlatformIcon key={p} platform={p} size={18} className="drop-shadow-md brightness-0 invert opacity-90" />
                      ))}
                      {overflow > 0 && (
                        <span className="text-xs hero-overlay-text-muted">+{overflow}</span>
                      )}
                    </>
                  );
                })()}
                {game.releaseDate && (
                  <span className="text-xs hero-overlay-text-muted font-medium">
                    {game.originalEarlyAccessDay ? `Full release ${getStableYear(game.releaseDate)} · Early Access ${getStableYear(game.originalEarlyAccessDay)}`
                      : game.isProvisional ? new Date(`${game.releaseDate.slice(0,10)}T12:00:00Z`).toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric',timeZone:'UTC'}) : getStableYear(game.releaseDate)}
                  </span>
                )}
              </div>
            </div>

            {/* Summary - prefer actual description over template verdict summary */}
            {hasLimitedEvidence && (
              <p className="text-xs hero-overlay-text-muted">Limited rating evidence</p>
            )}
            <p className="text-xs sm:text-sm md:text-base hero-overlay-text-secondary max-w-2xl line-clamp-2">
              {getHeroSummary(game)}
            </p>

            {/* Metadata row */}
            <div className="hidden sm:flex items-center gap-2 text-xs hero-overlay-text-muted flex-wrap">
              {game.genres.slice(0, 2).map((g, i) => (
                <span key={g}>
                  {i > 0 && <span className="mr-2">·</span>}
                  {g}
                </span>
              ))}
              {game.hltbMain && (
                <>
                  <span>·</span>
                  <span>{Math.round(game.hltbMain)}h main story</span>
                </>
              )}
              {freshPlayers > 1000 && (
                <>
                  <span>·</span>
                  <span>{(freshPlayers / 1000).toFixed(1)}K playing</span>
                </>
              )}
            </div>

            {/* CTAs */}
            <div className="flex gap-3 pt-0.5 sm:pt-1 flex-wrap" data-interactive>
              <Link href={`/game/${game.slug}`} prefetch={false} onClick={(e) => { if (isSwiping.current) e.preventDefault(); }}>
                <PixelButton as="span" size="md">{showVerdict ? 'Read Verdict' : 'View game'}</PixelButton>
              </Link>
              {game.trailerUrl && (
                <a
                  href={game.trailerUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={(e) => { if (isSwiping.current) e.preventDefault(); }}
                  className="hidden sm:inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-medium bg-white/10 backdrop-blur-sm border border-white/20 text-white hover:bg-white/20 transition-all"
                >
                  <svg className="w-4 h-4" viewBox="0 0 24 24" fill="currentColor">
                    <path d="M8 5v14l11-7z" />
                  </svg>
                  Trailer
                </a>
              )}
            </div>
          </div>
      </div>
      </div>

      {/* Navigation arrows - hidden on mobile (use swipe instead) */}
      {slideCount > 1 && (
        <>
          <button
            onClick={() => paginate(-1)}
            className="hidden sm:flex absolute left-2 md:left-3 top-1/3 md:top-1/2 -translate-y-1/2 z-[3] w-9 h-9 md:w-10 md:h-10 rounded-full
                       bg-black/50 backdrop-blur-sm border border-white/20
                       items-center justify-center text-white
                       opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity duration-150
                       hover:bg-accent/30 hover:border-accent/50"
            aria-label="Previous game"
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" className="rotate-180">
              <path d="M6 3l5 5-5 5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
          <button
            onClick={() => paginate(1)}
            className="hidden sm:flex absolute right-2 md:right-3 top-1/3 md:top-1/2 -translate-y-1/2 z-[3] w-9 h-9 md:w-10 md:h-10 rounded-full
                       bg-black/50 backdrop-blur-sm border border-white/20
                       items-center justify-center text-white
                       opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity duration-150
                       hover:bg-accent/30 hover:border-accent/50"
            aria-label="Next game"
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
              <path d="M6 3l5 5-5 5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        </>
      )}

      {/* Dot indicators */}
      {slideCount > 1 && (
        <div className="absolute bottom-4 sm:bottom-5 left-1/2 -translate-x-1/2 sm:left-auto sm:translate-x-0 sm:right-6 md:right-10 z-[3] flex items-center gap-1.5 sm:gap-2 bg-black/30 backdrop-blur-sm rounded-full px-2 py-1.5" data-interactive>
          {!reducedMotion && <button type="button" onClick={() => setIsPaused(!isPaused)} aria-label={isPaused ? 'Resume slideshow' : 'Pause slideshow'} aria-pressed={isPaused} className="flex h-8 w-8 items-center justify-center rounded-full text-white text-xs motion-reduce:hidden">{isPaused ? '▶' : 'Ⅱ'}</button>}
          {games.map((_, i) => (
            <button
              key={i}
              onClick={() => goToSlide(i)}
              className={cn(
                "flex w-8 h-8 items-center justify-center rounded-full"
              )}
              aria-label={`Go to slide ${i + 1}`}
              aria-current={i === currentIndex ? 'true' : undefined}
              type="button"
            >
              <span className={cn('h-1.5 rounded-full transition-[width,background-color] duration-200', i === currentIndex ? 'w-6 bg-accent' : 'w-1.5 bg-white/60')} />
            </button>
          ))}
        </div>
      )}

      {/* Progress bar */}
      {slideCount > 1 && !paused && (
        <div className="absolute bottom-0 left-0 right-0 h-[2px] z-[3] motion-reduce:hidden">
          <motion.div
            key={`progress-${page}`}
            className="h-full bg-accent/70 origin-left"
            initial={{ scaleX: 0 }}
            animate={{ scaleX: 1 }}
            transition={{ duration: interval / 1000, ease: "linear" }}
          />
        </div>
      )}

      {slideCount > 1 && paused && <div className="absolute bottom-0 inset-x-0 h-[2px] bg-accent/50 z-[3]" aria-hidden="true" />}
      {reducedMotion && <span className="sr-only">Autoplay off · reduced motion</span>}

    </section>
  );
}
