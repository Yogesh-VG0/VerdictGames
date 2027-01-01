"use client";

import { restoringHistory } from '@/components/GameLinkScroll';
import { rawgRatingEvidence } from "@/lib/utils/preview-evidence";
import { steamPanelApp, matchingSteamPanel } from "@/lib/services/steam-panel";
import { detailPlayerObservation, reconcileDetailObservations } from "@/lib/services/game-detail-observations";

import { useState, useCallback, useRef, useEffect, useLayoutEffect, useSyncExternalStore } from "react";
import Link from "next/link";
import Form from "next/form";
import { usesCatalogueDocuments } from "@/lib/catalogue-navigation";
import PCPriceCheck from '@/components/PCPriceCheck';
import { useQuery } from "@tanstack/react-query";
import {
  refreshGameDetail,
  getGameReviews,
  type GameReviewsPage,
  getGamePanels,
  getGameNews,
  getGameAchievements,
  getSystemRequirements,
  editorialReadState,
  getEditorialReviews,
  type EditorialReview,
  type SteamNewsData,
  type SteamAchievementsData,
  type SystemRequirementsData,
  type SteamReviewsData,
} from "@/lib/api";
import dynamic from "next/dynamic";

// Only mounted with secondary query results. Keep interactive modules out
// of the initial server render and the first browser chunk.
const loadingSecondary = () => <span role="status" className="text-secondary">Loading…</span>;
const ReviewCard = dynamic(() => import("@/components/ReviewCard"), { loading: loadingSecondary });
const CommentThread = dynamic(() => import("@/components/CommentThread"), { loading: loadingSecondary });
const GameGrid = dynamic(() => import("@/components/GameGrid").then(module => module.default<Game>), { loading: loadingSecondary });
import SteamObservationTime from "@/components/SteamObservationTime";
import type { SteamNewsArticle, SteamAchievementItem } from "@/lib/api";
import type { Game } from "@/lib/types";
import { formatDate, scoreColor, cn, scoreGlowClass, formatTimeAgo } from "@/lib/utils";
import { displaySteamReviewEvidence, verdictConfidencePercent } from '@/lib/utils/scoring';
import { formatReviewedSteamModes } from '@/lib/utils/reviewed-discovery-modes.mjs';
import PlatformIcon, { PlatformMarks } from "@/components/ui/PlatformIcon";
import HeroImage from "@/components/ui/HeroImage";
import SafeImage from "@/components/ui/SafeImage";
import ScoreRing from "@/components/ui/ScoreRing";
import VerdictBadge from "@/components/ui/VerdictBadge";
import PixelButton from "@/components/ui/PixelButton";
import MediaCarousel from "@/components/MediaCarousel";


import SectionHeader from "@/components/SectionHeader";
import FadeInSection from "@/components/FadeInSection";
import ScoreChips from "@/components/ScoreChips";
import { Skeleton } from "@/components/ui/Skeleton";
import LibraryStatusSelector from "@/components/LibraryStatusSelector";
import ReviewForm from "@/components/ReviewForm";

import AuthModal from "@/components/AuthModal";
import { getGameNotices } from "@/lib/utils/gameNotices";
import { useAuth } from "@/hooks/useAuth";
import { validChartFilters } from "@/lib/utils/chart-filters.mjs";
import { slugify } from "@/lib/utils/slugify";
import RelatedContent from './RelatedContent';
import { formatReleaseTiming, resolveReleaseTiming } from '@/lib/utils/release-timing';
import { aWayOutDeveloper, valheimDeveloper } from '@/lib/utils/reviewed-game-metadata.mjs';
import {
  Zap, Trophy, Newspaper, MessageSquare, Clock,
  BarChart3, Target, ThumbsUp, ThumbsDown, Gamepad2, Rocket,
  Smartphone, Tag, Globe, ChevronLeft, ChevronRight, Monitor, Share2, Home, Copy, Check,
  ArrowUpRight, Building2,
} from "lucide-react";

interface GameDetailClientPageProps {
  slug: string;
  rawgId?: number | null;
  initialGame: Game;
  refreshInitialGame?: boolean;
  publishedDeveloperSlug?: string | null;
  initialReviewsData?: GameReviewsPage;
  deferredActivity?: boolean;
  initialRelated?: Game[];
  initialNewsData?: SteamNewsData;
  initialAchievementsData?: SteamAchievementsData;
  initialSystemRequirements?: SystemRequirementsData;
  initialEditorialReviews?: EditorialReview[];
  initialSteamReviewsData?: SteamReviewsData;
}

// Keep chunk loading local to excerpts. Suspending the entire route can
// detach other active query observers and restart their reads on reveal.
const SteamReviews = dynamic(() => import('@/components/SteamReviews'), {
  loading: () => <Skeleton className="h-24 rounded-xl" />,
});

/** Visual stat bar component */
function StatBar({ value, max, label, color }: { value: number; max: number; label: string; color: string }) {
  const pct = Math.min((value / max) * 100, 100);
  return (
    <div className="space-y-1">
      <div className="flex justify-between text-xs">
        <span className="text-secondary">{label}</span>
        <span className={cn("font-bold tabular-nums", color)}>{value}</span>
      </div>
      <div className="h-1.5 bg-surface-2 rounded-full overflow-hidden">
        <div
          className={cn("h-full rounded-full stat-bar-fill", color === "text-score-great" ? "bg-score-great" : color === "text-score-good" ? "bg-score-good" : color === "text-score-mixed" ? "bg-score-mixed" : "bg-score-bad")}
          style={{ "--fill-width": `${pct}%` } as React.CSSProperties}
        />
      </div>
    </div>
  );
}

function PanelRetry({ label, retry }: { label: string; retry: () => void }) {
  return <button type="button" onClick={retry} className="flex min-h-11 w-full flex-wrap items-center gap-x-2 text-left text-sm text-secondary">
    {label} temporarily unavailable. <span className="font-medium text-accent underline underline-offset-4">Try again</span>
  </button>;
}

const LIVE_PLAYER_FRESHNESS_MS = 8 * 60 * 60 * 1000;
const playerCountFormat = new Intl.NumberFormat('en');
const serverObservationFreshness = () => false;

function PlayerObservation({ count, observedAt }: { count: number; observedAt?: string }) {
  const observed = Date.parse(observedAt ?? '');
  const expiresAt = observed + LIVE_PLAYER_FRESHNESS_MS;
  const getFreshness = useCallback(() => {
    const now = Date.now();
    return observed <= now && now < expiresAt;
  }, [expiresAt, observed]);
  const subscribe = useCallback((update: () => void) => {
    if (!getFreshness()) return () => {};
    const timeout = window.setTimeout(update, Math.max(0, expiresAt - Date.now()));
    return () => window.clearTimeout(timeout);
  }, [expiresAt, getFreshness]);
  const isFresh = useSyncExternalStore(subscribe, getFreshness, serverObservationFreshness);

  return (
    <div className="pt-3 border-t border-border/50">
      <div className="flex items-baseline justify-between">
        <span className="text-xs text-tertiary">{isFresh ? 'Playing Now' : 'Last Steam observation'}</span>
        <span className="text-lg font-bold text-accent tabular-nums">{playerCountFormat.format(count)}</span>
      </div>
      {Number.isFinite(observed) && (
        <p className="text-[10px] text-tertiary mt-0.5">
          Observed <SteamObservationTime observedAt={observedAt} />
        </p>
      )}
    </div>
  );
}

// A game can have both mobile and desktop anchors for the same panel.
// Each mounted anchor owns its observer. The first visible one admits the
// query once for this slug, including after a responsive layout change.
function useNearbyPanel(slug: string, enabled: boolean, margin = 240) {
  const [seen, setSeen] = useState<string | null>(null);
  const ready = enabled && seen === slug;
  const anchor = useCallback((node: HTMLElement | null) => {
    if (!node || !enabled || ready) return;
    if (typeof IntersectionObserver === "undefined") {
      const frame = requestAnimationFrame(() => setSeen(slug));
      return () => cancelAnimationFrame(frame);
    }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        observer.disconnect();
        setSeen(slug);
      }
    }, { rootMargin: margin + "px 0px" });
    observer.observe(node);
    return () => observer.disconnect();
  }, [enabled, margin, ready, slug]);
  return [anchor, ready] as const;
}

export default function GameDetailClientPage({
  slug,
  rawgId = null,
  initialGame,
  refreshInitialGame = false,
  deferredActivity = false,
  publishedDeveloperSlug,
  initialReviewsData,
  initialRelated,
  initialNewsData,
  initialAchievementsData,
  initialSystemRequirements,
  initialEditorialReviews,
  initialSteamReviewsData,
}: GameDetailClientPageProps) {
  const { user } = useAuth();
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [playingTrailer, setPlayingTrailer] = useState<string | null>(null);
  const [achievementsPage, setAchievementsPage] = useState(1);
  const [shareOpen, setShareOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const shareRef = useRef<HTMLDivElement>(null);
  const relatedSection = useRef<HTMLDivElement>(null);
  const [relatedSlug, setRelatedSlug] = useState<string | null>(null);
  const [secondarySlug, setSecondarySlug] = useState<string | null>(null);
  const loadSecondary = secondarySlug === slug;

  useLayoutEffect(() => {
    if (window.location.hash || restoringHistory()) return;
    window.scrollTo({ top: 0, left: 0, behavior: "auto" });

    const frameId = window.requestAnimationFrame(() => {
      window.scrollTo({ top: 0, left: 0, behavior: "auto" });
    });

    return () => window.cancelAnimationFrame(frameId);
  }, [slug]);

  useEffect(() => {
    if (initialGame.isPreview) return;
    let start: number | undefined;
    let fallback: number | undefined;
    const afterLoad = () => {
      if (start !== undefined) return;
      start = window.requestAnimationFrame(() => setSecondarySlug(slug));
    };
    if (document.readyState === 'complete') afterLoad();
    else {
      window.addEventListener('load', afterLoad, { once: true });
      // A slow or unavailable subresource must not hide reviews or news.
      fallback = window.setTimeout(afterLoad, 1500);
    }
    return () => {
      window.removeEventListener('load', afterLoad);
      if (start !== undefined) window.cancelAnimationFrame(start);
      if (fallback !== undefined) window.clearTimeout(fallback);
    };
  }, [initialGame.isPreview, slug]);

  // Close share dropdown on outside click or Escape
  useEffect(() => {
    if (!shareOpen) return;
    function handleClick(e: MouseEvent) {
      if (shareRef.current && !shareRef.current.contains(e.target as Node)) {
        setShareOpen(false);
      }
    }
    function handleKey(e: KeyboardEvent) {
      if (e.key === "Escape") setShareOpen(false);
    }
    document.addEventListener("mousedown", handleClick);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("mousedown", handleClick);
      document.removeEventListener("keydown", handleKey);
    };
  }, [shareOpen]);

  const { data: game, isLoading, isFetching: fetchingDetail, isRefetchError, refetch: refetchGame } = useQuery({
    queryKey: ["game", slug, rawgId ?? null],
    queryFn: async ({ signal, client, queryKey }) => {
      const incoming = await refreshGameDetail(initialGame, undefined, signal);
      return reconcileDetailObservations(client.getQueryData<Game | null>(queryKey), incoming);
    },
    select: snapshot => reconcileDetailObservations(initialGame, snapshot),
    initialData: initialGame,
    initialDataUpdatedAt: refreshInitialGame ? 0 : undefined,
    refetchOnMount: query => {
      const snapshot = query.state.data;
      if (!snapshot?.steamAppId || (deferredActivity && !snapshot.playersUpdatedAt)) return true;
      // A successful detail read may legitimately have no player sample.
      // Keep the initial lookup and error retries, then use the normal
      // 60-second stale window on Back. Never treat absence as zero players.
      if (!snapshot.playersUpdatedAt && query.state.status === "success" &&
          query.state.dataUpdateCount > 0 && snapshot.id === initialGame.id &&
          snapshot.slug === slug && snapshot.steamAppId === initialGame.steamAppId) return true;
      const age = Date.now() - Date.parse(snapshot.playersUpdatedAt ?? '');
      return Number.isFinite(age) && age >= 0 && age < LIVE_PLAYER_FRESHNESS_MS ? true : 'always';
    },
    enabled: !initialGame.isPreview,
    staleTime: 60 * 1000,
    retry: false,
  });

  // This single public read supplies the editorial hint, activity and reviews.
  // A section link can land at any of the three without passing the others.
  const enabled = loadSecondary && !initialGame.isPreview;
  const [editorialAnchor, loadEditorial] = useNearbyPanel(slug, enabled, 100);
  const [activityAnchor, loadActivity] = useNearbyPanel(slug, enabled && !!game?.steamAppId, 100);
  const [reviewsAnchor, loadReviews] = useNearbyPanel(slug, enabled);
  const loadPublicReviews = loadEditorial || loadActivity || loadReviews;
  const publicReviews = useQuery({
    queryKey: ["publicGameReviews", slug],
    queryFn: ({ signal }) => getGameReviews(slug, { sort: "helpful", publicOnly: true, signal }),
    enabled: !!game && loadPublicReviews,
    initialData: initialReviewsData,
    staleTime: 60 * 1000,
    retry: false,
  });
  const privateReviews = useQuery({
    queryKey: ["gameReviews", slug, user?.id ?? null],
    queryFn: ({ signal }) => getGameReviews(slug, { sort: "helpful", signal }),
    enabled: !!game && loadReviews && !!user && !!publicReviews.data?.items?.length,
    staleTime: 60 * 1000,
    retry: false,
  });
  const reviewsData = privateReviews.data ?? publicReviews.data;
  const isReviewsLoading = publicReviews.isLoading || (!loadPublicReviews && !reviewsData);

  useEffect(() => {
    const section = relatedSection.current;
    if (!section || initialGame.isPreview || relatedSlug === slug) return;
    if (typeof IntersectionObserver === 'undefined') {
      const frame = requestAnimationFrame(() => setRelatedSlug(slug));
      return () => cancelAnimationFrame(frame);
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) {
        setRelatedSlug(slug);
        observer.disconnect();
      }
    }, { rootMargin: '480px' });
    observer.observe(section);
    return () => observer.disconnect();
  }, [initialGame.isPreview, relatedSlug, slug]);

  const relatedQuery = useQuery<import("@/lib/utils/game-families").Panels>({
    queryKey: ["gamePanels", slug],
    refetchInterval: query => query.state.data?.familyPending && query.state.dataUpdateCount < 3 ? 2000 : false,
    staleTime: query => query.state.data?.familyPending ? 0 : 600000,
    queryFn: ({ signal }) => getGamePanels(slug, signal),
    enabled: !!game && relatedSlug === slug && !initialGame.isPreview,
    placeholderData: initialRelated ? {similar:initialRelated,family:[]} : undefined,
    retry: false,
  });
  const related = relatedQuery.data?.similar;

  // Steam-only calls cannot resolve a missing or shared listing. A fresh
  // detail response can change the mapping while the page is mounted.
  const steamApp = steamPanelApp(game);
  const steamEnabled = enabled && steamApp !== null;
  const [requirementsAnchor, loadRequirements] = useNearbyPanel(slug, steamEnabled);
  const [achievementsAnchor, loadAchievements] = useNearbyPanel(slug, steamEnabled);
  const [newsAnchor, loadNews] = useNearbyPanel(slug, steamEnabled);
  const [steamReviewsAnchor, loadSteamReviews] = useNearbyPanel(slug, steamEnabled);
  const newsQuery = useQuery({
    queryKey: ["gameNews", slug, steamApp],
    queryFn: ({ signal }) => getGameNews(slug, 5, signal).then(data => matchingSteamPanel(steamApp, data)),
    enabled: loadNews,
    initialData: steamApp !== null && initialNewsData?.steamAppId === steamApp ? initialNewsData : undefined,
    staleTime: 10 * 60 * 1000,
    retry: false,
  });
  const newsData = newsQuery.data;

  const achievementsQuery = useQuery({
    queryKey: ["gameAchievements", slug, steamApp],
    queryFn: ({ signal }) => getGameAchievements(slug, 50, signal).then(data => matchingSteamPanel(steamApp, data)),
    enabled: loadAchievements,
    initialData: steamApp !== null && initialAchievementsData?.steamAppId === steamApp ? initialAchievementsData : undefined,
    staleTime: 10 * 60 * 1000,
    retry: false,
  });
  const achievementsResponse = achievementsQuery.data;
  const achievementsData = Array.isArray(achievementsResponse?.achievements) ? achievementsResponse : undefined;

  const { data: sysReqData, isLoading: isSystemRequirementsLoading, isError: hasSystemRequirementsError, refetch: refetchSystemRequirements } = useQuery({
    queryKey: ["systemRequirements", slug, steamApp],
    queryFn: ({ signal }) => getSystemRequirements(slug, signal).then(data => matchingSteamPanel(steamApp, data)),
    enabled: loadRequirements && !!game?.platforms?.includes("PC"),
    initialData: steamApp !== null && initialSystemRequirements?.steamAppId === steamApp ? initialSystemRequirements : undefined,
    staleTime: 60 * 60 * 1000,
    retry: false,
  });

  const editorialState = editorialReadState(publicReviews);
  const editorialQuery = useQuery({
    queryKey: ["editorialReviews", slug],
    queryFn: ({ signal }) => getEditorialReviews(slug, signal),
    enabled: !!game && loadEditorial && editorialState === "read",
    initialData: initialEditorialReviews,
    staleTime: 60 * 60 * 1000,
    retry: false,
  });
  const editorialReviews = editorialState === "absent" ? [] : editorialQuery.data;

  const ACHIEVEMENTS_PER_PAGE = 10;

  const renderAchievements = useCallback(() => {
    if (!achievementsData || achievementsData.achievements.length === 0) return null;
    const totalAchPages = Math.ceil(achievementsData.achievements.length / ACHIEVEMENTS_PER_PAGE);
    const pageItems = achievementsData.achievements.slice(
      (achievementsPage - 1) * ACHIEVEMENTS_PER_PAGE,
      achievementsPage * ACHIEVEMENTS_PER_PAGE
    );

    const getAchPageNumbers = () => {
      const pages: (number | "...")[] = [];
      if (totalAchPages <= 7) {
        for (let i = 1; i <= totalAchPages; i++) pages.push(i);
      } else {
        pages.push(1);
        if (achievementsPage > 3) pages.push("...");
        for (let i = Math.max(2, achievementsPage - 1); i <= Math.min(totalAchPages - 1, achievementsPage + 1); i++) {
          pages.push(i);
        }
        if (achievementsPage < totalAchPages - 2) pages.push("...");
        pages.push(totalAchPages);
      }
      return pages;
    };

    return (
      <section className="rounded-2xl border border-border bg-surface p-5 space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-bold text-foreground uppercase tracking-wider section-title-line flex items-center gap-2">
            <Trophy className="w-4 h-4 text-accent" />
            Achievements
          </h3>
          <span className="text-[10px] font-medium text-tertiary bg-surface-2 border border-border rounded-full px-2 py-0.5 shrink-0">
            {achievementsData.total} total
          </span>
        </div>
        <div className="space-y-2">
          {pageItems.map((ach: SteamAchievementItem) => (
            <div
              key={ach.name}
              className="flex items-center gap-3 p-2 rounded-xl bg-surface-2 border border-border hover:border-accent/30 transition-colors"
            >
              <SafeImage
                src={ach.icon}
                alt=""
                width={36}
                height={36}
                unoptimized
                className="size-9 shrink-0 rounded-lg object-cover"
                fallback={<Trophy aria-hidden="true" className="size-4 text-tertiary" />}
                fallbackClassName="grid size-9 shrink-0 place-items-center rounded-lg bg-surface"
              />
              <div className="flex-1 min-w-0">
                <p className="text-xs font-medium text-foreground truncate">{ach.name}</p>
                {ach.description && (
                  <p className="text-[10px] text-tertiary truncate">{ach.description}</p>
                )}
              </div>
              <div className="shrink-0 text-right">
                <p className={cn(
                  "text-xs font-bold tabular-nums",
                  ach.globalUnlockPercent === null ? "text-tertiary" :
                  ach.globalUnlockPercent >= 50 ? "text-score-great" :
                  ach.globalUnlockPercent >= 20 ? "text-score-good" :
                  ach.globalUnlockPercent >= 5 ? "text-score-mixed" : "text-score-bad"
                )}>
                  {ach.globalUnlockPercent === null ? "Unknown" : `${ach.globalUnlockPercent}%`}
                </p>
                <p className="text-[9px] text-tertiary">unlocked</p>
              </div>
            </div>
          ))}
        </div>
        {/* Numbered pagination */}
        {totalAchPages > 1 && (
          <div className="flex items-center justify-center gap-1.5 pt-1">
            <button
              aria-label="Previous achievements page"
              onClick={() => setAchievementsPage((p) => Math.max(1, p - 1))}
              disabled={achievementsPage === 1}
              className="p-1.5 rounded-lg border border-border text-secondary hover:text-foreground hover:bg-surface-2 transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
            >
              <ChevronLeft className="w-3 h-3" />
            </button>
            {getAchPageNumbers().map((pg, i) =>
              pg === "..." ? (
                <span key={`ach-ellipsis-${i}`} className="px-1 text-[10px] text-tertiary">…</span>
              ) : (
                <button
                  key={pg}
                  onClick={() => setAchievementsPage(pg)}
                  className={cn(
                    "min-w-[26px] h-[26px] rounded-lg text-[10px] font-medium transition-colors",
                    pg === achievementsPage
                      ? "bg-accent text-accent-foreground"
                      : "text-secondary hover:text-foreground hover:bg-surface-2 border border-border"
                  )}
                >
                  {pg}
                </button>
              )
            )}
            <button
              aria-label="Next achievements page"
              onClick={() => setAchievementsPage((p) => Math.min(totalAchPages, p + 1))}
              disabled={achievementsPage === totalAchPages}
              className="p-1.5 rounded-lg border border-border text-secondary hover:text-foreground hover:bg-surface-2 transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
            >
              <ChevronRight className="w-3 h-3" />
            </button>
          </div>
        )}
      </section>
    );
  }, [achievementsData, achievementsPage]);

  if (isLoading) {
    return (
      <div className="space-y-0">
        <section className="relative">
          <Skeleton className="w-full h-[17.5rem] md:h-[clamp(20rem,48vh,32rem)] rounded-none" />
          <div className="absolute bottom-0 left-0 right-0">
            <div className="max-w-[1400px] mx-auto px-4 pb-4 md:pb-8 space-y-3">
              <div className="flex gap-2">
                <Skeleton className="h-7 w-20 rounded-lg" />
                <Skeleton className="h-7 w-20 rounded-lg" />
              </div>
              <Skeleton className="h-10 md:h-14 w-80 max-w-full rounded-xl" />
              <Skeleton className="h-4 w-64 rounded-lg" />
            </div>
          </div>
        </section>
        <div className="max-w-[1400px] mx-auto px-4 py-8">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
            <div className="lg:col-span-8 space-y-8">
              <div className="rounded-2xl border border-border bg-surface overflow-hidden">
                <div className="p-5 md:p-6">
                  <div className="flex items-start gap-5">
                    <Skeleton className="w-[72px] h-[72px] sm:w-[88px] sm:h-[88px] rounded-xl shrink-0" />
                    <div className="flex-1 space-y-2">
                      <Skeleton className="h-6 w-28 rounded-full" />
                      <Skeleton className="h-4 w-full rounded-lg" />
                      <Skeleton className="h-4 w-3/4 rounded-lg" />
                    </div>
                  </div>
                </div>
                <div className="grid grid-cols-2 divide-x divide-border/30">
                  {[0, 1].map((col) => (
                    <div key={col} className="p-5 space-y-2.5">
                      <Skeleton className="h-4 w-24 rounded-lg" />
                      <Skeleton className="h-3 w-full rounded" />
                      <Skeleton className="h-3 w-5/6 rounded" />
                    </div>
                  ))}
                </div>
              </div>
              <div className="rounded-2xl border border-border bg-surface p-5 space-y-3">
                <Skeleton className="h-4 w-24 rounded-lg" />
                <Skeleton className="h-3 w-full rounded" />
                <Skeleton className="h-3 w-full rounded" />
                <Skeleton className="h-3 w-3/4 rounded" />
              </div>
              <div className="rounded-2xl border border-border bg-surface p-5 space-y-3">
                <Skeleton className="h-4 w-16 rounded-lg" />
                <Skeleton className="aspect-video w-full rounded-xl" />
              </div>
            </div>
            <div className="lg:col-span-4 space-y-6">
              <Skeleton className="h-12 w-full rounded-xl" />
              <div className="rounded-2xl border border-border bg-surface p-5 space-y-3">
                <Skeleton className="h-4 w-28 rounded-lg" />
                <Skeleton className="h-12 w-full rounded-xl" />
                <Skeleton className="h-12 w-full rounded-xl" />
              </div>
              <div className="rounded-2xl border border-border bg-surface p-5 space-y-3">
                <Skeleton className="h-4 w-16 rounded-lg" />
                {Array.from({ length: 5 }).map((_, i) => (
                  <div key={i} className="flex justify-between">
                    <Skeleton className="h-3 w-20 rounded" />
                    <Skeleton className="h-3 w-24 rounded" />
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (!game) {
    return (
      <div className="min-h-[60vh] flex flex-col items-center justify-center text-center space-y-4">
        <div className="text-5xl">🕹️</div>
        <h2 className="text-xl font-bold text-foreground">Game not found</h2>
        <p className="text-sm text-secondary">
          The game you&apos;re looking for doesn&apos;t exist or has been removed.
        </p>
        <Link href="/" prefetch={false}>
          <PixelButton as="span" variant="secondary">Back to Home</PixelButton>
        </Link>
      </div>
    );
  }


  const isPreviewGame = game.isPreview === true;
  const hasRequirements = !!game.performanceNotes || (steamApp !== null && game.platforms.includes("PC"));
  const priceApp = !isPreviewGame && !game.isFree && !game.steamOfferRemoved ? game.steamAppId : undefined;
  const hasStores = !!(game.steamUrl || game.playStoreUrl || game.appStoreUrl || game.websiteUrl || game.steamOfferRemoved || priceApp);
  const previewRating = isPreviewGame && !game.isProvisional && game.previewSource === 'rawg'
    ? rawgRatingEvidence(game.rawgRating, game.reviewCount) : null;
  const isProvisional = game.isProvisional || /^(upcoming|unreleased|announced|tba|coming[ _-]soon)$/i.test(game.releaseStatus || "") || game.verdictLabel === "COMING SOON" || futureRelease(game.releaseDate);
  const notices = getGameNotices(game);
  const developerName = game.developer?.trim() || null;
  const developerSlug = game.id === valheimDeveloper.id && developerName === valheimDeveloper.name
    ? valheimDeveloper.legacySlug : game.id === aWayOutDeveloper.id && developerName === aWayOutDeveloper.name
      ? aWayOutDeveloper.slug : developerName && slugify(developerName);
  const hubSlug = publishedDeveloperSlug === undefined ? developerSlug : publishedDeveloperSlug;
  const developerHref = hubSlug ? `/developers/${encodeURIComponent(hubSlug)}` : null;
  const observation = detailPlayerObservation(game, publicReviews.data?.observation);
  const observedPlayerCount = observation?.currentPlayers;
  const missingObservation = deferredActivity && observedPlayerCount === undefined;
  const steamReviewSummary = game.steamReviewSummary;
  const hero = game.headerImage || game.heroArtworkFallback || game.coverImage;
  const alternateHero = [game.heroArtworkFallback, game.coverImage].find(image => image && image !== hero);
  const reviewConfidence = verdictConfidencePercent(game);
  const reviewedSteamModes = formatReviewedSteamModes(game);
  const steamEvidence = displaySteamReviewEvidence(game);
  const steamReviewCount = steamEvidence?.count ?? 0;
  const steamRatingLabel = steamEvidence?.label;
  const steamPositivePercent = steamEvidence?.percent;

  return (
    <div className="space-y-0">
      {isRefetchError && <div role="status" className="px-4 py-2">
        <div className="mx-auto max-w-[1400px] px-4"><PanelRetry label="Updated game details" retry={() => void refetchGame()} /></div>
      </div>}
      {/* ═══════════════ HERO ═══════════════ */}
      <section className="relative isolate flex min-h-[17.5rem] flex-col justify-end bg-slate-950 pt-16 md:min-h-[clamp(20rem,48vh,32rem)]">
        <div className="absolute inset-0 -z-10 overflow-hidden">
          {hero ? (
            <HeroImage
              detail
              src={hero}
              alt=""
              alternate={alternateHero}
              alternateFit={alternateHero === game.coverImage ? 'contain' : 'cover'}
              priority
            />
          ) : (
            <div className="w-full h-full bg-gradient-to-br from-accent/20 via-surface to-pixel-cyan/10 flex items-center justify-center">
              <Gamepad2 aria-hidden="true" className="size-16 text-accent/30" />
            </div>
          )}
          {/* Multi-layer gradients — always dark so images stay vibrant */}
          <div className="absolute inset-0 hero-gradient-bottom" />
          <div className="absolute inset-0 hero-gradient-right" />
          <div className="absolute inset-0 hero-gradient-vignette" />
        </div>

        {/* Hero content overlaid at bottom */}
        <div className="relative bg-gradient-to-t from-slate-950/85 via-slate-950/50 to-transparent pt-8">
          <div className="mx-auto flex max-w-[1400px] items-end gap-6 px-4 pb-4 md:pb-8 [overflow-wrap:anywhere]">
            {game.coverImage && game.coverImage !== hero && <div className="game-poster catalogue-poster-frame relative hidden w-36 shrink-0 overflow-hidden rounded-xl border border-white/15 bg-slate-900 shadow-2xl md:block lg:w-44">
              <SafeImage src={game.coverImage} alt="" fill sizes="240px" className="object-cover" />
            </div>}
            <div
              className="min-w-0 space-y-2 md:space-y-3"
            >
              {/* Platform + Year */}
              <div className="flex flex-wrap gap-2 items-center">
                <PlatformMarks platforms={game.platforms} limit={6} size={16} className="rounded-md bg-black/70 px-2 py-1.5 md:hidden [&_span]:!text-white" />
                {game.platforms.map((p) => (
                  <span key={p} className="hidden md:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-black/40 backdrop-blur-sm border border-white/15 text-xs font-medium text-white/90">
                    <PlatformIcon platform={p} size={14} />
                    {p}
                  </span>
                ))}
                {game.isFree && (
                  <span className="rounded-lg bg-emerald-950 px-2.5 py-1 text-xs font-semibold text-emerald-100">Free to Play</span>
                )}
                {(game.releaseDate || game.releaseTiming?.precision !== 'tba' && game.releaseTiming) && (
                  <span className="text-xs text-white font-medium rounded-md bg-black/60 px-2 py-1">
                    {game.originalEarlyAccessDay ? "Full release · " : ""}
                    {formatReleaseTiming(game.releaseTiming ?? resolveReleaseTiming(game.releaseDate))}
                  </span>
                )}
              </div>

              {/* Title */}
              <h1 className="text-3xl sm:text-4xl md:text-5xl lg:text-6xl font-bold hero-overlay-text leading-[1.1] max-w-3xl drop-shadow-lg">
                {game.title}
              </h1>
              {game.subtitle && (
                <p className="text-sm md:text-base hero-overlay-text-secondary max-w-2xl">{game.subtitle}</p>
              )}

              {/* Quick info chips */}
              <div className="flex flex-wrap items-center gap-2 text-xs hero-overlay-text-muted">
                {developerName && developerHref ? (
                  <Link
                    href={developerHref}
                    prefetch={false}
                    className="group inline-flex items-center gap-2 rounded-full border border-white/30 bg-black/60 px-3 py-1.5 text-white transition-all hover:border-accent hover:bg-black/80 hover:shadow-[0_0_20px_-10px_rgba(34,211,238,0.65)]"
                  >
                    <Building2 aria-hidden="true" className="w-3.5 h-3.5 text-white" />
                    <span className="font-semibold text-white">{developerName}</span>
                    <ArrowUpRight aria-hidden="true" className="w-3.5 h-3.5 text-white transition-transform duration-200 group-hover:-translate-y-0.5 group-hover:translate-x-0.5" />
                  </Link>
                ) : developerName ? (
                  <span className="bg-black/40 backdrop-blur-sm px-2.5 py-1 rounded-full border border-white/15">
                    {developerName}
                  </span>
                ) : null}
                {game.genres.slice(0, 3).map((g, index) => (
                  <Link key={g} href={`/search?genre=${encodeURIComponent(g)}`} prefetch={false}
                    className={cn("inline-flex min-h-7 items-center rounded-full border border-white/15 bg-black/40 px-2.5 text-white/90 backdrop-blur-sm hover:border-accent hover:text-white focus-visible:outline-2 focus-visible:outline-white", index > 1 && "max-sm:hidden")}>
                    {g}
                  </Link>
                ))}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ═══════════════ MAIN CONTENT ═══════════════ */}
      <div className="max-w-[1400px] mx-auto px-4 py-3 sm:py-5 [overflow-wrap:anywhere]">
        {/* Breadcrumbs + Share. Saving a game is the first action on a phone. */}
        <div className="mb-2 flex flex-wrap items-start justify-between gap-2">
          {!isPreviewGame && <div className="min-w-[8.5rem] flex-1 sm:max-w-60">
            <LibraryStatusSelector gameId={game.id} title={game.title} onAuthRequired={() => setAuthModalOpen(true)} />
          </div>}
          <nav aria-label="Breadcrumb" className="order-first hidden min-h-11 min-w-0 flex-1 items-center gap-1.5 overflow-hidden text-sm text-secondary md:flex">
            <Link prefetch={false} href="/" className="flex min-h-8 min-w-6 items-center gap-1 hover:text-foreground transition-colors shrink-0">
              <Home aria-hidden="true" className="w-3.5 h-3.5" />
              <span className="sr-only sm:not-sr-only">Home</span>
            </Link>
            <ChevronRight className="w-3 h-3 shrink-0" />
            {game.genres[0] && (
              <>
                <Link href={`/search?genre=${encodeURIComponent(game.genres[0])}`} prefetch={false} className="inline-flex min-h-8 items-center hover:text-foreground transition-colors shrink-0">
                  {game.genres[0]}
                </Link>
                <ChevronRight className="w-3 h-3 shrink-0" />
              </>
            )}
            <span className="text-foreground font-medium truncate">{game.title}</span>
          </nav>
          <div className="flex items-center gap-2 shrink-0">
          {/* A selection is a GET form so crawlers see one Compare page, not a URL per title. */}
          {!isPreviewGame && (
            <Form action="/compare" prefetch={false} onSubmit={event => {
              if (!usesCatalogueDocuments()) return;
              event.preventDefault();
              event.currentTarget.submit();
            }}>
              <input type="hidden" name="g1" value={game.slug} />
              <button type="submit" className="inline-flex min-h-11 items-center rounded-xl border border-border bg-surface px-3 text-sm font-medium text-foreground hover:bg-elevated transition-colors">
                Compare
              </button>
            </Form>
          )}
          <div className="relative" ref={shareRef}>
            <button
              onClick={() => { setCopyFailed(false); setShareOpen(!shareOpen); }}
              aria-expanded={shareOpen}
              aria-label="Share"
              className="flex min-h-11 min-w-11 items-center justify-center gap-1.5 px-3 rounded-xl text-xs font-medium text-secondary hover:text-foreground border border-border hover:border-accent/30 bg-surface transition-colors"
            >
              <Share2 className="size-4 sm:size-3.5" />
              <span className="hidden sm:inline">Share</span>
            </button>
            {shareOpen && (
              <div className="absolute right-0 top-full mt-2 w-56 rounded-xl bg-surface border border-border shadow-2xl z-50 overflow-hidden animate-scale-in">
                <button
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(window.location.href);
                      setCopyFailed(false);
                      setCopied(true);
                      setTimeout(() => { setCopied(false); setShareOpen(false); }, 1500);
                    } catch {
                      setCopyFailed(true);
                    }
                  }}
                  className="flex items-center gap-2.5 w-full px-4 py-3 text-sm text-secondary hover:text-foreground hover:bg-surface-2 transition-colors"
                >
                  {copied ? <Check className="w-4 h-4 text-success" /> : <Copy className="w-4 h-4" />}
                  <span role="status">{copyFailed ? "Use your browser to copy the link" : copied ? "Copied!" : "Copy link"}</span>
                </button>
                <a
                  href={`https://twitter.com/intent/tweet?text=${encodeURIComponent(`Check out ${game.title} on verdict.games`)}&url=${encodeURIComponent(typeof window !== 'undefined' ? window.location.href : '')}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center gap-2.5 w-full px-4 py-3 text-sm text-secondary hover:text-foreground hover:bg-surface-2 transition-colors"
                >
                  <Globe className="w-4 h-4" />
                  Share on X
                </a>
                <a
                  href={`https://reddit.com/submit?url=${encodeURIComponent(typeof window !== 'undefined' ? window.location.href : '')}&title=${encodeURIComponent(game.title)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center gap-2.5 w-full px-4 py-3 text-sm text-secondary hover:text-foreground hover:bg-surface-2 transition-colors"
                >
                  <MessageSquare className="w-4 h-4" />
                  Share on Reddit
                </a>
              </div>
            )}
          </div>
          </div>
        </div>
        <GameAnchors className="mb-4 flex overflow-x-auto whitespace-nowrap items-center gap-x-4 border-b border-border sm:mb-6 sm:gap-x-6">
          {[
            { id: "game-verdict", label: "Verdict" },
            { id: "game-overview", label: "Overview" },
            { id: "game-details", label: "Details" },
            ...(game.screenshots.length || game.trailerUrl ? [{ id: "game-media", label: "Media" }] : []),
            ...(hasStores ? [{ id: "game-stores", label: "Stores" }] : []),
            ...(hasRequirements ? [{ id: "game-requirements", label: "Specs" }] : []),
            ...(!isPreviewGame ? [{ id: "game-reviews", label: "Reviews" }] : []),
            ...(relatedQuery.data?.family.length ? [{id:"game-related",label:"Related"}] : []),
          ].map(({ id, label }) => (
            <a key={id} href={`#${id}`} className="inline-flex min-h-11 items-center text-sm font-medium text-secondary hover:text-accent focus-visible:outline-2 focus-visible:outline-accent">
              {label}
            </a>
          ))}
        </GameAnchors>
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">

          {/* ─── MAIN CONTENT (ABOVE REVIEWS) ─── */}
          <div className="order-1 min-w-0 space-y-6 lg:col-span-8">

            <h2 className="sr-only">Verdict and game information</h2>
            <FadeInSection>
              {isProvisional || isPreviewGame || game.verdictLabel === 'NOT YET RATED' ? (
                <section
                  id="game-verdict"
                  className="scroll-mt-24 rounded-2xl border border-accent/20 bg-surface overflow-hidden"
                >
                  <div className="p-6 md:p-8 text-center space-y-4">
                    {isProvisional && <Rocket aria-hidden="true" className="mx-auto size-8 text-accent" />}
                    <div className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-accent/10 border border-accent/20">
                      <span className="w-2 h-2 rounded-full bg-accent" aria-hidden="true" />
                      <span className="text-sm font-bold text-accent uppercase tracking-wider">
                        {game.verdictLabel === 'CANCELLED' ? 'Cancelled' : game.releaseStatus?.replace('_','-') === 'early-access' ? 'Available in Early Access' : !isPreviewGame && game.verdictLabel === 'NOT YET RATED' ? 'Not yet rated' : isPreviewGame
                          ? "Preview"
                          : game.releaseStatus === "tba"
                            ? "To Be Announced"
                            : game.releaseStatus === "announced"
                              ? "Announced"
                              : "Coming Soon"}
                      </span>
                    </div>
                    <p className="text-sm text-secondary max-w-md mx-auto leading-relaxed">
                      {game.verdictLabel === 'CANCELLED' ? 'Development has been cancelled. Previous release estimates no longer apply.' : game.releaseStatus?.replace('_','-') === 'early-access' ? 'Playable now in Early Access. The full release is still pending; its date may change.' : !isPreviewGame && game.verdictLabel === 'NOT YET RATED' ? 'There is not enough rating evidence for a Verdict yet.' : isPreviewGame
                        ? "Details come from RAWG. This game doesn’t have a Verdict yet."
                        : "There’s no Verdict yet. Scores and reviews appear once the game is out and has enough ratings."}
                    </p>
                    {previewRating && (
                      <p className="text-sm text-secondary">
                        RAWG community rating <strong className="text-foreground">{previewRating.rating} / 5</strong>
                        {' · '}{previewRating.count.toLocaleString('en-US')} {previewRating.count === 1 ? 'rating' : 'ratings'}
                        {previewRating.limited && ' · Limited evidence'}. No Verdict score yet.
                      </p>
                    )}
                    {(game.releaseDate || game.releaseTiming) && game.verdictLabel !== 'CANCELLED' && (
                      <p className="text-xs text-tertiary">
                        {game.releaseStatus === "early-access" ? "Full release: " : !isProvisional ? "Release date: " : "Expected release: "}
                        <span className="text-foreground font-medium">{formatReleaseTiming(game.releaseTiming ?? resolveReleaseTiming(game.releaseDate))}</span>
                      </p>
                    )}
                  </div>
                </section>
              ) : (
              <section
                id="game-verdict"
                className="scroll-mt-24 rounded-2xl border border-border bg-surface overflow-hidden"
              >
                {/* Score header band */}
                <div className="relative p-4 sm:p-5 md:p-6 mesh-gradient">
                  <div className="flex items-start gap-4 sm:gap-5 md:gap-6">
                    <div className={cn("shrink-0 rounded-xl", scoreGlowClass(game.score))}>
                      <ScoreRing score={game.score} size={72} strokeWidth={4} className="relative sm:hidden" />
                      <ScoreRing score={game.score} size={88} strokeWidth={5} className="relative hidden sm:block" />
                    </div>
                    <div className="flex-1 space-y-2 min-w-0">
                      <div className="flex items-center gap-3 flex-wrap">
                        <VerdictBadge label={game.verdictLabel} size="lg" />
                      </div>
                      <p className="text-sm md:text-base text-secondary leading-relaxed">
                        {game.verdictSummary.startsWith("Verdict " + game.score + "/100, based on")
                          ? <span className="font-medium">Verdict score{game.reviewCount > 0 && ` · ${game.reviewCount.toLocaleString("en-US")} scoring review${game.reviewCount === 1 ? "" : "s"}`}</span>
                          : game.verdictSummary}
                      </p>
                    </div>
                  </div>

                  {/* Rating breakdown */}
                  <div className="mt-5 pt-4 border-t border-border/50 space-y-3">
                    {(steamPositivePercent != null || game.igdbRating != null || game.rawgMetacritic != null) &&
                      <ScoreChips game={game} variant="full" />}
                    <p className="text-xs text-secondary">
                      <span className="block font-medium text-foreground">
                        {reviewConfidence != null ? `Review confidence ${reviewConfidence}%` : "Review confidence unavailable"}
                      </span>
                      {game.confidence != null && game.confidence < 0.3
                        ? "Limited rating evidence. Verdict labels are capped until confidence improves."
                        : "Confidence reflects the volume and source coverage of available ratings."}
                      {' '}
                      <Link href="/about#scoring" prefetch={false} className="text-accent underline underline-offset-2">How Verdict scores work</Link>
                    </p>
                  </div>
                </div>

                {/* Pros & Cons. Two empty columns say nothing about the game. */}
                {(game.pros.length > 0 || game.cons.length > 0) && <div className="grid grid-cols-1 sm:grid-cols-2 divide-y sm:divide-y-0 sm:divide-x divide-white/[0.06]">
                  <div className="p-5 space-y-2.5">
                    <h3 className="text-xs font-bold text-success uppercase tracking-wider flex items-center gap-1.5">
                      <svg className="w-3.5 h-3.5" fill="currentColor" viewBox="0 0 20 20"><path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clipRule="evenodd" /></svg>
                      What works
                    </h3>
                    {!game.pros.length && <p className="text-sm text-secondary">No specific strengths have been verified yet.</p>}
                    {game.pros.map((pro, i) => (
                      <p key={i} className="text-sm text-secondary pl-3 border-l-2 border-success/30">
                        {pro}
                      </p>
                    ))}
                  </div>
                  <div className="p-5 space-y-2.5">
                    <h3 className="text-xs font-bold text-danger uppercase tracking-wider flex items-center gap-1.5">
                      <svg className="w-3.5 h-3.5" fill="currentColor" viewBox="0 0 20 20"><path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zM8.707 7.293a1 1 0 00-1.414 1.414L8.586 10l-1.293 1.293a1 1 0 101.414 1.414L10 11.414l1.293 1.293a1 1 0 001.414-1.414L11.414 10l1.293-1.293a1 1 0 00-1.414-1.414L10 8.586 8.707 7.293z" clipRule="evenodd" /></svg>
                      What doesn&apos;t
                    </h3>
                    {game.cons.map((con, i) => (
                      <p key={i} className="text-sm text-secondary pl-3 border-l-2 border-danger/30">
                        {con}
                      </p>
                    ))}
                    {game.cons.length === 0 && <p className="text-sm text-secondary">No specific drawbacks have been verified yet.</p>}
                  </div>
                </div>}
              </section>
              )}
            </FadeInSection>

            {notices.map((notice) => (
              <FadeInSection key={notice.id}>
                <section className="rounded-2xl border border-amber-500/25 bg-amber-500/5 p-5 md:p-6">
                  <div className="flex items-start gap-3">
                    <Tag className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
                    <div className="space-y-2">
                      <h3 className="text-sm font-bold text-foreground uppercase tracking-wider">
                        {notice.title}
                      </h3>
                      <p className="text-sm text-secondary leading-relaxed">{notice.body}</p>
                      {notice.ctaHref && notice.ctaLabel && (
                        <Link prefetch={false}
                          href={notice.ctaHref}
                          className="inline-flex items-center gap-1.5 text-sm font-medium text-accent hover:text-accent/80 transition-colors"
                        >
                          {notice.ctaLabel}
                          <ChevronRight className="w-4 h-4" />
                        </Link>
                      )}
                    </div>
                  </div>
                </section>
              </FadeInSection>
            ))}

            {/* ── Overview / Description ── */}
            <FadeInSection>
              <section id="game-overview" className="scroll-mt-24 space-y-3 px-1">
                <h3 className="text-xl font-bold">
                  Overview
                </h3>
                <p className="max-w-[75ch] text-base leading-relaxed text-secondary">{game.description?.trim() || "A verified description is not available yet."}</p>

                {/* Tags */}
                {game.tags.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 pt-2">
                    {Array.from(new Set(game.tags.map(tag => /^co[- ]?op(?:erative)?$/i.test(tag.trim()) ? 'Co-op' : tag))).map((tag) => (
                      <span
                        key={tag}
                        className="rounded-md bg-surface-2 px-2 py-1 text-xs text-secondary"
                      >
                        {tag}
                      </span>
                    ))}
                  </div>
                )}
              </section>
            </FadeInSection>

            {/* ── Verdict Review (Editorial) ── */}
            <div ref={editorialAnchor} aria-hidden="true" className="h-0" />
            {editorialQuery.isError && !editorialReviews &&
              <PanelRetry label="Editorial reviews" retry={() => void editorialQuery.refetch()} />}
            {editorialReviews && editorialReviews.length > 0 && (
              <FadeInSection>
                <section className="rounded-2xl border border-accent/30 bg-gradient-to-br from-accent/5 to-transparent p-5 md:p-6 space-y-4">
                  <h3 className="text-sm font-bold text-foreground uppercase tracking-wider section-title-line flex items-center gap-2">
                    <svg className="w-4 h-4 text-accent" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M16.862 4.487l1.687-1.688a1.875 1.875 0 112.652 2.652L10.582 16.07a4.5 4.5 0 01-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 011.13-1.897l8.932-8.931zm0 0L19.5 7.125M18 14v4.75A2.25 2.25 0 0115.75 21H5.25A2.25 2.25 0 013 18.75V8.25A2.25 2.25 0 015.25 6H10" />
                    </svg>
                    Verdict Review
                  </h3>
                  {editorialReviews.map((review) => (
                    <div key={review.id} className="space-y-4">
                      {/* Author & Meta */}
                      <div className="flex items-center gap-3">
                        <div className="w-10 h-10 rounded-full bg-accent/20 flex items-center justify-center overflow-hidden">
                          {review.profiles.avatar_url ? (
                            <SafeImage src={review.profiles.avatar_url} alt="" width={40} height={40} className="object-cover" />
                          ) : (
                            <span className="text-accent font-bold text-sm">
                              {(review.profiles.display_name || review.profiles.username).charAt(0).toUpperCase()}
                            </span>
                          )}
                        </div>
                        <div>
                          <p className="text-sm font-medium text-foreground">
                            {review.profiles.display_name || review.profiles.username}
                            <span className="ml-2 text-[10px] bg-accent/20 text-accent px-1.5 py-0.5 rounded-full font-medium">Editor</span>
                          </p>
                          <p className="text-xs text-tertiary">
                            {review.playtime_hours && `${review.playtime_hours}h played`}
                            {review.playtime_hours && review.platform_played && " • "}
                            {review.platform_played && `on ${review.platform_played}`}
                            {(review.playtime_hours || review.platform_played) && review.published_at && " • "}
                            {review.published_at && formatTimeAgo(review.published_at)}
                          </p>
                        </div>
                      </div>

                      {/* Title */}
                      {review.title && (
                        <h4 className="text-lg font-bold text-foreground">{review.title}</h4>
                      )}

                      {/* Content */}
                      <div className="text-secondary text-sm leading-relaxed whitespace-pre-wrap">
                        {review.content}
                      </div>

                      {/* Pros/Cons */}
                      {(review.pros.length > 0 || review.cons.length > 0) && (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2">
                          {review.pros.length > 0 && (
                            <div className="space-y-2">
                              <h5 className="text-xs font-bold text-pixel-green uppercase tracking-wider flex items-center gap-1.5">
                                <ThumbsUp className="w-3.5 h-3.5" />
                                What works
                              </h5>
                              {review.pros.map((pro, i) => (
                                <p key={i} className="text-sm text-secondary pl-3 border-l-2 border-pixel-green/30">
                                  {pro}
                                </p>
                              ))}
                            </div>
                          )}
                          {review.cons.length > 0 && (
                            <div className="space-y-2">
                              <h5 className="text-xs font-bold text-danger uppercase tracking-wider flex items-center gap-1.5">
                                <ThumbsDown className="w-3.5 h-3.5" />
                                What doesn&apos;t
                              </h5>
                              {review.cons.map((con, i) => (
                                <p key={i} className="text-sm text-secondary pl-3 border-l-2 border-danger/30">
                                  {con}
                                </p>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  ))}
                </section>
              </FadeInSection>
            )}

            {/* ── Media ── */}
            <FadeInSection>
              {(game.screenshots.length > 0 || game.trailerUrl) && (
                <section id="game-media" className="scroll-mt-24 rounded-2xl border border-border bg-surface p-5 md:p-6 space-y-4">
                  <h3 className="text-sm font-bold text-foreground uppercase tracking-wider section-title-line">
                    Media
                  </h3>

                  {/* Trailer — embedded YouTube player */}
                  {game.trailerUrl && (() => {
                    const videoId = game.trailerUrl.match(/(?:v=|\/embed\/|youtu\.be\/)([^&?#]+)/)?.[1];
                    if (!videoId) return null;
                    return (
                      <div className="relative aspect-video rounded-xl overflow-hidden border border-border">
                        {playingTrailer === videoId ? <iframe
                          src={`https://www.youtube-nocookie.com/embed/${videoId}?rel=0&autoplay=1`}
                          title={`${game.title} trailer`}
                          allow="autoplay; encrypted-media; picture-in-picture"
                          allowFullScreen
                          loading="lazy"
                          className="absolute inset-0 w-full h-full"
                        /> : <button
                          type="button"
                          onClick={() => setPlayingTrailer(videoId)}
                          className="absolute inset-0 w-full h-full flex items-center justify-center bg-surface-2 text-foreground font-semibold hover:bg-surface transition-colors"
                          aria-label={`Play ${game.title} trailer`}
                        >
                          <HeroImage src={game.trailerThumbnail || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`} alt={`${game.title} trailer preview`} sizes="(min-width: 1024px) 720px, 100vw"
                            fallback={<HeroImage src={game.headerImage || game.coverImage} alt={`${game.title} artwork`} sizes="(min-width: 1024px) 720px, 100vw" />} />
                          <span className="absolute inset-0 bg-black/30" />
                          <span className="relative flex items-center gap-3 rounded-full bg-black/75 border border-white/25 px-5 py-3 text-white shadow-lg">
                            <svg aria-hidden="true" className="w-6 h-6" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z" /></svg>
                            Watch trailer
                          </span>
                        </button>}
                      </div>
                    );
                  })()}

                  {/* Screenshots carousel */}
                  {game.screenshots.length > 0 && (
                    <MediaCarousel images={game.screenshots} alt={game.title} />
                  )}
                </section>
              )}
            </FadeInSection>

            {/* ── Performance & System Requirements ── */}
            {hasRequirements && <FadeInSection>
              <section ref={requirementsAnchor} id="game-requirements" className="scroll-mt-24 rounded-2xl border border-border bg-surface p-5 md:p-6 space-y-4">
                <h3 className="text-sm font-bold text-foreground uppercase tracking-wider section-title-line flex items-center gap-2">
                  {game.performanceNotes ? <><Zap className="w-4 h-4 text-accent" /> Performance</> : <><Monitor className="w-4 h-4 text-accent" /> System requirements</>}
                </h3>
                {game.performanceNotes && <p className="text-secondary text-sm leading-relaxed">{game.performanceNotes}</p>}
                {/* A panel stays in place while Steam answers, so later sections do not jump. */}
                {!game.performanceNotes && !sysReqData?.requirements?.pc && !hasSystemRequirementsError && (
                  <p className="text-sm text-secondary">{steamApp && (isSystemRequirementsLoading || !loadRequirements) ? 'Loading requirements…' : 'The store doesn’t list PC requirements for this game.'}</p>
                )}
                {/* System requirements from Steam API — side-by-side on desktop */}
                {sysReqData?.requirements?.pc && (
                  <div className={cn("space-y-3", game.performanceNotes && "border-t border-border pt-4")}>
                    {game.performanceNotes && <p className="text-xs font-semibold text-secondary">System requirements</p>}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      {sysReqData.requirements.pc.minimum && (
                        <div className="space-y-2">
                          <p className="text-xs font-semibold text-foreground">Minimum</p>
                          <div className="grid gap-1.5">
                            {Object.entries(sysReqData.requirements.pc.minimum).map(([key, val]) => (
                              <div key={key} className="text-xs">
                                <span className="text-tertiary font-medium block">{key}</span>
                                <span className="text-secondary">{val}</span>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                      {sysReqData.requirements.pc.recommended && (
                        <div className="space-y-2">
                          <p className="text-xs font-semibold text-foreground">Recommended</p>
                          <div className="grid gap-1.5">
                            {Object.entries(sysReqData.requirements.pc.recommended).map(([key, val]) => (
                              <div key={key} className="text-xs">
                                <span className="text-tertiary font-medium block">{key}</span>
                                <span className="text-secondary">{val}</span>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                )}
                {/* Fallback link to Steam */}
                {hasSystemRequirementsError && !sysReqData &&
                  <PanelRetry label="System requirements" retry={() => void refetchSystemRequirements()} />}
                {loadRequirements && !isSystemRequirementsLoading && !hasSystemRequirementsError && !sysReqData?.requirements?.pc && game.platforms.includes("PC") && steamApp && game.steamUrl && (
                  <a
                    href={`${game.steamUrl}#sysreq_content`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 text-xs text-pixel-cyan hover:text-pixel-cyan/80 transition-colors font-medium"
                  >
                    <Smartphone className="w-3.5 h-3.5" />
                    View system requirements on Steam →
                  </a>
                )}
              </section>
            </FadeInSection>}

            <span aria-hidden="true" ref={achievementsAnchor} className="absolute pointer-events-none lg:hidden" />
            {/* ── Steam Achievements (mobile only — desktop renders in sidebar) ── */}
            {achievementsQuery.isError && !achievementsData &&
              <PanelRetry label="Achievements" retry={() => void achievementsQuery.refetch()} />}
            {achievementsData && achievementsData.achievements.length > 0 && (
              <div className="lg:hidden">
                <FadeInSection>
                  {renderAchievements()}
                </FadeInSection>
              </div>
            )}

            <span aria-hidden="true" ref={newsAnchor} className="absolute pointer-events-none" />
            {/* ── Latest Steam News ── */}
            {newsQuery.isError && !newsData && <PanelRetry label="Steam news" retry={() => void newsQuery.refetch()} />}
            {newsData && newsData.news.length > 0 && (
              <FadeInSection>
                <section className="rounded-2xl border border-border bg-surface p-5 md:p-6 space-y-4">
                  <h3 className="text-sm font-bold text-foreground uppercase tracking-wider section-title-line flex items-center gap-2">
                    <Newspaper className="w-4 h-4 text-accent" />
                    Latest News
                  </h3>
                  <div className="space-y-3">
                    {newsData.news.map((article: SteamNewsArticle) => (
                      <a
                        key={article.id}
                        href={article.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="block p-3 rounded-xl bg-surface-2 border border-border hover:border-accent/40 hover:bg-accent/5 transition-all group"
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0 flex-1">
                            <p className="text-sm font-medium text-foreground group-hover:text-accent transition-colors line-clamp-2">
                              {article.title}
                            </p>
                            <p className="text-xs text-tertiary mt-1 line-clamp-2">
                              {article.contents.replace(/<[^>]*>/g, "").replace(/\{[^}]*\}/g, "").substring(0, 150)}
                            </p>
                          </div>
                          <span className="text-xs text-tertiary group-hover:text-accent shrink-0 transition-colors">→</span>
                        </div>
                        <div className="flex items-center gap-2 mt-2 text-[10px] text-tertiary">
                          {article.feedLabel && (
                            <span className="bg-surface px-1.5 py-0.5 rounded-full border border-border">
                              {article.feedLabel}
                            </span>
                          )}
                          {article.author && <span>by {article.author}</span>}
                          <span>{formatDate(article.date)}</span>
                        </div>
                      </a>
                    ))}
                  </div>
                </section>
              </FadeInSection>
            )}

          </div>

          {/* ─── RIGHT COLUMN (SIDEBAR) ─── */}
          <div className="order-2 min-w-0 lg:col-span-4 lg:row-span-2 space-y-6">
            <div className="space-y-6">

              {initialGame.playTimes && !game.isPreview && initialGame.id === game.id && (
                <FadeInSection>
                  <section className="rounded-2xl border border-border bg-surface p-5 space-y-3">
                    <h3 className="text-sm font-bold uppercase flex items-center gap-2">
                      <Clock className="w-4 h-4 text-accent" aria-hidden />Time to beat
                    </h3>
                    <dl className="flex flex-wrap gap-2 text-center">
                      {([['Main story',initialGame.playTimes.main],['Main + extras',initialGame.playTimes.extra],['Completionist',initialGame.playTimes.complete]] as const).map(([label,h]) =>
                        h != null && h > 0 ? (
                          <div key={label} className="flex-1 rounded-xl bg-surface-2 border border-border p-3">
                            <dt className="text-xs text-secondary">{label}</dt>
                            <dd className="text-lg font-bold tabular-nums">{h < 0.1 ? '<0.1' : Number(h.toFixed(1))} h</dd>
                          </div>
                        ) : null)}
                    </dl>
                    <p className="text-xs text-secondary">IGDB · {initialGame.playTimes.count} submissions</p>
                  </section>
                </FadeInSection>
              )}

              {/* ── Where to Play ── */}
              <FadeInSection>
                {hasStores && (
                  <section id="game-stores" className="scroll-mt-24 rounded-2xl border border-border bg-surface p-5 space-y-4">
                    <h3 className="text-sm font-bold text-foreground uppercase tracking-wider section-title-line">
                      Where to Play
                    </h3>
                    {game.steamOfferRemoved && (
                      <p className="text-sm leading-relaxed text-secondary">
                        The original Steam listing is no longer available.
                        {game.slug === 'knockout-city' && game.steamAppId === 1301210 && (
                          <> The developer offers a separate{' '}
                            <a href="https://www.knockoutcity.com/private-server-edition" target="_blank"
                              rel="noopener noreferrer" className="text-accent underline underline-offset-4">
                              Private Server Edition
                            </a>.</>
                        )}
                      </p>
                    )}
                    <div className="space-y-2.5">
                      {game.steamUrl && (
                        <a
                          href={game.steamUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="flex items-center gap-3 px-4 py-3 text-sm font-medium rounded-xl border border-border bg-surface-2 text-foreground hover:border-accent hover:bg-accent/5 transition-all group w-full"
                        >
                          <Gamepad2 className="w-4 h-4 text-accent" />
                          <span className="flex-1">Steam</span>
                          <span className="text-xs text-tertiary group-hover:text-accent transition-colors">→</span>
                        </a>
                      )}
                      {game.playStoreUrl && (
                        <a
                          href={game.playStoreUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="flex items-center gap-3 px-4 py-3 text-sm font-medium rounded-xl border border-border bg-surface-2 text-foreground hover:border-success hover:bg-success/5 transition-all group w-full"
                        >
                          <Smartphone className="w-4 h-4 text-success" />
                          <span className="flex-1">Google Play</span>
                          <span className="text-xs text-tertiary group-hover:text-success transition-colors">→</span>
                        </a>
                      )}
                      {game.appStoreUrl && (
                        <a
                          href={game.appStoreUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="flex items-center gap-3 px-4 py-3 text-sm font-medium rounded-xl border border-border bg-surface-2 text-foreground hover:border-secondary hover:bg-elevated transition-all group w-full"
                        >
                          <Smartphone className="w-4 h-4 text-secondary" />
                          <span className="flex-1">App Store</span>
                          <span className="text-xs text-tertiary group-hover:text-secondary transition-colors">→</span>
                        </a>
                      )}
                      {game.websiteUrl && (
                        <a
                          href={game.websiteUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="flex items-center gap-3 px-4 py-3 text-sm font-medium rounded-xl border border-border bg-surface-2 text-foreground hover:border-secondary hover:bg-elevated transition-all group w-full"
                        >
                          <Globe className="w-4 h-4 text-secondary" />
                          <span className="flex-1">Official Site</span>
                          <span className="text-xs text-tertiary group-hover:text-secondary transition-colors">→</span>
                        </a>
                      )}
                    </div>
                    {priceApp && <PCPriceCheck slug={game.slug} app={priceApp} />}
                  </section>
                )}
              </FadeInSection>

              {/* ── Game Details ── */}
              <FadeInSection>
                <section id="game-details" className="scroll-mt-24 rounded-2xl border border-border bg-surface p-5 space-y-4">
                  <h3 className="text-sm font-bold text-foreground uppercase tracking-wider section-title-line">
                    Details
                  </h3>
                  <dl className="space-y-3 text-sm">
                    <div className="flex items-start justify-between gap-4">
                      <dt className="text-tertiary">Developer</dt>
                      <dd className="text-right">
                        {developerName && developerHref ? (
                          <Link
                            href={developerHref}
                            prefetch={false}
                            className="inline-flex min-h-6 items-center font-medium text-accent underline-offset-4 hover:underline"
                          >
                            {developerName}
                          </Link>
                        ) : developerName || "—"}
                      </dd>
                    </div>
                    <div className="flex justify-between">
                      <dt className="text-tertiary">Publisher</dt>
                      <dd className="text-foreground font-medium text-right">{game.publisher && validChartFilters({ publisher: game.publisher }, undefined) ?
                        <Link prefetch={false} href={`/search?sort=most-reviewed&publisher=${encodeURIComponent(game.publisher)}`}
                          aria-label={`Games published by ${game.publisher}`} className="inline-flex min-h-6 text-accent hover:underline">{game.publisher}</Link>
                        : game.publisher || "—"}</dd>
                    </div>
                    <div className="flex justify-between">
                      <dt className="text-tertiary">{game.originalEarlyAccessDay || game.releaseStatus === "early-access" ? "Full release" : isProvisional ? "Expected release" : "Released"}</dt>
                      <dd className="text-foreground font-medium">{formatReleaseTiming(game.releaseTiming ?? resolveReleaseTiming(game.releaseDate))}</dd>
                    </div>
                    {game.originalEarlyAccessDay && <div className="flex justify-between">
                      <dt className="text-tertiary">Originally in Early Access</dt>
                      <dd className="text-foreground font-medium">{formatReleaseTiming(resolveReleaseTiming(game.originalEarlyAccessDay))}</dd>
                    </div>}
                    <div className="flex justify-between gap-4">
                      <dt className="shrink-0 text-tertiary">Platforms</dt>
                      <dd className="text-right font-medium">{game.platforms.length ? game.platforms.map(value=><Link key={value} href={"/search?platform="+encodeURIComponent(value)} prefetch={false} className="ml-2 inline-flex min-h-11 items-center hover:text-accent">{value}</Link>) : "—"}</dd>
                    </div>
                    <div className="flex justify-between">
                      <dt className="text-tertiary">Genres</dt>
                      <dd className="text-foreground font-medium text-right max-w-[60%]">{game.genres.length ? game.genres.map(value=><Link key={value} href={"/search?genre="+encodeURIComponent(value)} prefetch={false} className="ml-2 inline-flex min-h-11 items-center hover:text-accent">{value}</Link>) : "—"}</dd>
                    </div>
                    {game.discovery?.closed && <div className="flex justify-between"><dt>Status</dt><dd>{game.discovery.closed}</dd></div>}
                    {game.discovery && ([
                      ["Modes", game.discovery.modes], ["Themes", game.discovery.themes],
                      ["Perspective",game.discovery.perspectives], ["Series",game.discovery.series]
                    ] as const).map(([label,values])=>values.length ? (
                      <div key={label} className="flex justify-between gap-4">
                        <dt className="text-tertiary">{label}</dt>
                        <dd className="text-right font-medium">{values.map((value,i)=>{
                          const mode=label==="Modes" ? ({"Co-operative":"co-op","Multiplayer":"multiplayer"} as Record<string,string>)[value] : null;
                          return <span key={value}>{i>0?", ":null}{mode?<Link href={"/search?mode="+mode} prefetch={false} className="inline-flex min-h-11 items-center hover:text-accent">{value}</Link>:value}</span>;
                        })}</dd>
                      </div>
                    ) : null)}
                    {!!game.discovery?.languages?.length && <div><dt className="mb-2 font-semibold">Languages</dt><dd>
                      <LanguageTable entries={game.discovery.languages} />
                    </dd></div>}
                    {game.discovery?.stores.map(url=>(
                      <div className="flex justify-between gap-4" key={url}>
                        <dt>Store</dt><dd><a href={url} rel="noreferrer" className="underline">{new URL(url).hostname.replace(/^www\./,"")}</a></dd>
                      </div>
                    ))}
                    {reviewedSteamModes && (
                      <div className="flex justify-between gap-4">
                        <dt className="text-tertiary">Verified Steam modes</dt>
                        <dd className="text-foreground font-medium text-right">{reviewedSteamModes}</dd>
                      </div>
                    )}
                    {game.monetization !== "Unknown" && <div className="flex justify-between">
                      <dt className="text-tertiary">Price</dt>
                      <dd className="font-medium text-foreground">{game.monetization}</dd>
                    </div>}
                  </dl>
                </section>
              </FadeInSection>

              {/* ── Live Stats ── */}
              <FadeInSection>
                <div ref={activityAnchor} data-game-activity aria-hidden="true" className="h-0" />
                {!isPreviewGame && (missingObservation || observedPlayerCount !== undefined || steamReviewCount > 0 || game.score > 0 || game.communityScore != null || game.criticScore != null) && (
                  <section className="rounded-2xl border border-border bg-surface p-5 space-y-4">
                    <h3 className="text-sm font-bold text-foreground uppercase tracking-wider section-title-line flex items-center gap-2">
                      <BarChart3 className="w-4 h-4 text-accent" /> Live Stats
                    </h3>
                    <div className="space-y-3">
                      {game.score > 0 && (
                        <StatBar
                          value={game.score}
                          max={100}
                          label="Verdict Score"
                          color={game.score >= 80 ? "text-score-great" : game.score >= 65 ? "text-score-good" : game.score >= 45 ? "text-score-mixed" : "text-score-bad"}
                        />
                      )}
                      {game.communityScore != null && (
                        <StatBar
                          value={game.communityScore}
                          max={100}
                          label="Community Score"
                          color={scoreColor(game.communityScore)}
                        />
                      )}
                      {game.criticScore != null && (
                        <StatBar
                          value={game.criticScore}
                          max={100}
                          label="Verdict critic score"
                          color={scoreColor(game.criticScore)}
                        />
                      )}
                    </div>

                    {/* Player counts */}
                    {missingObservation && (
                      <div data-steam-activity="deferred" className="min-h-16 border-t border-border/50 pt-3 text-xs text-secondary" role="status">
                        {publicReviews.isPending || publicReviews.isFetching || fetchingDetail ? 'Loading Steam activity…' : (
                          <button type="button" className="min-h-11 text-accent underline underline-offset-4"
                            onClick={() => {
                              if (publicReviews.isError) void publicReviews.refetch({ cancelRefetch: false });
                              else void refetchGame({ cancelRefetch: false });
                            }}>
                            Steam activity unavailable. Try again
                          </button>
                        )}
                      </div>
                    )}
                    {observedPlayerCount !== undefined && (
                      <PlayerObservation count={observedPlayerCount} observedAt={observation?.playersUpdatedAt} />
                    )}
                    {steamReviewCount > 0 && (
                      <div className="flex items-baseline justify-between text-sm">
                        <span className="text-xs text-tertiary">{steamReviewSummary ? 'Steam Reviews' : 'Steam review snapshot'}</span>
                        <span className="font-bold text-foreground tabular-nums">
                          {steamReviewCount.toLocaleString()}
                        </span>
                      </div>
                    )}
                  </section>
                )}
              </FadeInSection>

              {/* ── External Links ── */}
              <FadeInSection>
                {(game.igdbUrl || game.wikipediaUrl || game.metacriticUrl || game.redditUrl) && (
                  <section className="rounded-2xl border border-border bg-surface p-5 space-y-3">
                    <h3 className="text-sm font-bold text-foreground uppercase tracking-wider section-title-line">
                      More Info
                    </h3>
                    <div className="grid grid-cols-2 gap-2">
                      {game.igdbUrl && (
                        <a href={game.igdbUrl} target="_blank" rel="noopener noreferrer"
                          className="px-3 py-2 text-xs font-medium rounded-xl border border-border bg-surface-2 text-secondary hover:text-accent hover:border-accent text-center transition-colors">
                          IGDB
                        </a>
                      )}
                      {game.wikipediaUrl && (
                        <a href={game.wikipediaUrl} target="_blank" rel="noopener noreferrer"
                          className="px-3 py-2 text-xs font-medium rounded-xl border border-border bg-surface-2 text-secondary hover:text-accent hover:border-accent text-center transition-colors">
                          Wikipedia
                        </a>
                      )}
                      {game.metacriticUrl && (
                        <a href={game.metacriticUrl} target="_blank" rel="noopener noreferrer"
                          className="px-3 py-2 text-xs font-medium rounded-xl border border-border bg-surface-2 text-secondary hover:text-accent hover:border-accent text-center transition-colors">
                          Metacritic
                        </a>
                      )}
                      {game.redditUrl && (
                        <a href={game.redditUrl} target="_blank" rel="noopener noreferrer"
                          className="px-3 py-2 text-xs font-medium rounded-xl border border-border bg-surface-2 text-secondary hover:text-accent hover:border-accent text-center transition-colors">
                          Reddit
                        </a>
                      )}
                    </div>
                  </section>
                )}
              </FadeInSection>

              <span aria-hidden="true" ref={achievementsAnchor} className="absolute pointer-events-none hidden lg:block" />
              {/* ── Achievements (desktop only — mobile renders in main column) ── */}
              {achievementsData && achievementsData.achievements.length > 0 && (
                <div className="hidden lg:block">
                  <FadeInSection>
                    {renderAchievements()}
                  </FadeInSection>
                </div>
              )}
            </div>
          </div>

          {/* ─── MAIN CONTENT (REVIEWS & COMMENTS) ─── */}
          <div ref={reviewsAnchor} id="game-reviews" className="order-3 min-w-0 scroll-mt-24 lg:col-span-8 space-y-8">

            {/* ── Player Thoughts ── */}
            {!isPreviewGame && (
              <FadeInSection>
                <section className="rounded-2xl border border-border bg-surface p-5 md:p-6 space-y-4">
                  <h3 className="text-sm font-bold text-foreground uppercase tracking-wider section-title-line flex items-center gap-2">
                    <MessageSquare className="w-4 h-4 text-accent" />
                    Player Thoughts
                  </h3>

                  {(steamReviewCount > 0 || steamRatingLabel) && (
                    <div className="rounded-xl border border-border bg-surface-2 p-4 space-y-3">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          <Gamepad2 className="w-4 h-4 text-accent" />
                          <span className="text-sm font-semibold text-foreground">Steam Reviews</span>
                        </div>
                        {steamRatingLabel && (
                          <span className={cn(
                            "text-xs font-bold px-2 py-0.5 rounded-full border",
                            (steamPositivePercent ?? 0) >= 80
                              ? "bg-score-great/15 text-score-great border-score-great/25"
                              : (steamPositivePercent ?? 0) >= 70
                                ? "bg-score-good/15 text-score-good border-score-good/25"
                              : (steamPositivePercent ?? 0) >= 50
                                  ? "bg-score-mixed/15 text-score-mixed border-score-mixed/25"
                                  : "bg-score-bad/15 text-score-bad border-score-bad/25"
                          )}>
                            {steamRatingLabel}
                          </span>
                        )}
                      </div>

                      {steamPositivePercent != null && (
                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between text-xs">
                            <span className="text-secondary">
                              <span className="text-score-great font-semibold">{steamPositivePercent}%</span> positive
                            </span>
                            <span className="text-tertiary">
                              {steamReviewCount.toLocaleString()} reviews
                            </span>
                          </div>
                          <div
                            className="steam-review-bar"
                            style={{ "--positive-pct": `${steamPositivePercent}%` } as React.CSSProperties}
                          />
                          {steamReviewSummary && (
                            <div className="flex items-center justify-between gap-2 text-[10px] text-tertiary">
                              <span className="flex items-center gap-1"><ThumbsUp className="w-3 h-3" /> {steamReviewSummary.positive.toLocaleString()} positive</span>
                              <span className="flex items-center gap-1"><ThumbsDown className="w-3 h-3" /> {steamReviewSummary.negative.toLocaleString()} negative</span>
                            </div>
                          )}
                        </div>
                      )}

                      {game.steamUrl && (
                        <a
                          href={game.steamUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="flex min-h-8 items-center justify-center text-xs text-accent hover:text-accent-hover font-medium transition-colors"
                        >
                          View all reviews on Steam →
                        </a>
                      )}
                    </div>
                  )}

                  {isReviewsLoading ? (
                    <div className="space-y-3">
                      <h4 className="text-xs font-semibold text-secondary uppercase tracking-wider">
                        Verdict.games Community
                      </h4>
                      <div className="space-y-3">
                        {Array.from({ length: 2 }).map((_, index) => (
                          <div key={index} className="rounded-xl border border-border bg-surface-2 p-4 space-y-3">
                            <div className="flex items-center gap-3">
                              <Skeleton className="h-10 w-10 rounded-full" />
                              <div className="space-y-2 flex-1">
                                <Skeleton className="h-4 w-40 rounded-lg" />
                                <Skeleton className="h-3 w-28 rounded-lg" />
                              </div>
                            </div>
                            <Skeleton className="h-4 w-full rounded-lg" />
                            <Skeleton className="h-4 w-5/6 rounded-lg" />
                            <Skeleton className="h-20 w-full rounded-xl" />
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : publicReviews.isError && !reviewsData ? (
                    <button type="button" className="text-accent" onClick={() => void publicReviews.refetch()}>Community reviews are temporarily unavailable. Try again</button>
                  ) : reviewsData?.items && reviewsData.items.length > 0 ? (
                    <div className="space-y-3">
                      <h4 className="text-xs font-semibold text-secondary uppercase tracking-wider">
                        Verdict.games Community
                      </h4>
                      {reviewsData.items.map((review) => (
                        <div key={review.id} className="space-y-2">
                          <ReviewCard
                            review={review}
                            showGame={false}
                            onAuthRequired={() => setAuthModalOpen(true)}
                          />
                          <CommentThread
                            reviewId={review.id}
                            onAuthRequired={() => setAuthModalOpen(true)}
                          />
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="rounded-xl border border-dashed border-border bg-surface-2 p-6 text-center space-y-2">
                      <p className="text-secondary text-sm font-medium">
                        Be the first to share your thoughts on Verdict.games!
                      </p>
                      <p className="text-tertiary text-xs">
                        Player thoughts from Verdict.games members will appear here.
                      </p>
                    </div>
                  )}

                  <ReviewForm
                    gameId={game.id}
                    gameSlug={slug}
                    onAuthRequired={() => setAuthModalOpen(true)}
                  />
                </section>
              </FadeInSection>
            )}

            {/* ── Steam Player Reviews ── */}
            <span aria-hidden="true" ref={steamReviewsAnchor} className="absolute pointer-events-none" />
            {!isPreviewGame && steamApp !== null && (
              <FadeInSection>
                <section className="empty:hidden rounded-2xl border border-border bg-surface p-5 md:p-6">
                  {steamReviewSummary && (
                    <p className="mb-3 text-sm text-secondary">
                      {steamReviewSummary.label} on Steam · {steamReviewSummary.positive.toLocaleString()} positive
                      {' out of '}{steamReviewSummary.total.toLocaleString()} reviews from Steam purchasers across all languages
                    </p>
                  )}
                  {(loadSteamReviews || initialSteamReviewsData) && <SteamReviews key={steamApp} appId={steamApp} slug={slug} initialData={initialSteamReviewsData} />}
                </section>
              </FadeInSection>
            )}
          </div>
        </div>

        {/* ═══════════════ FULL-WIDTH SECTIONS ═══════════════ */}

        {/* Observe a stable anchor even before related games have loaded. */}
        <div id="game-related" ref={relatedSection} data-related-anchor className="min-h-px">
          {!!relatedQuery.data?.family.length && <RelatedContent key={slug} cards={relatedQuery.data.family} title={game.title} />}
          {!!relatedQuery.data?.lists?.length && <section className="my-6" aria-label="In lists">
            <h2 className="text-xl font-bold">In lists</h2>
            {relatedQuery.data.lists.map(list=><Link key={list.slug} href={'/lists/'+encodeURIComponent(list.slug)} prefetch={false} className="mr-4 inline-flex min-h-11 items-center text-accent hover:underline">{list.title}</Link>)}
          </section>}
          {relatedQuery.isError && !related && <PanelRetry label="Related games" retry={() => void relatedQuery.refetch()} />}
          <FadeInSection>
            {related && related.length > 0 && (
              <section className="mt-12 pt-8 border-t border-border">
                <SectionHeader title="Similar Games" icon={<Target className="w-5 h-5" />} />
                <GameGrid games={related} columns={4} className="vg-panel-grid max-md:flex max-md:snap-x max-md:overflow-x-auto max-md:pb-3 max-md:[&>*]:w-40 max-md:[&>*]:shrink-0 max-md:[&>*]:snap-start" prioritizeImages={false} />
              </section>
            )}
          </FadeInSection>
        </div>

        {/* ── Attribution ── */}
        <FadeInSection>
          <div className="text-[10px] text-tertiary border-t border-border pt-4 mt-8 space-y-1">
            <p>
              {game.enrichmentSources?.length
                ? <>Catalogue sources include {game.enrichmentSources.join(", ")}.</>
                : <>Catalogue data from Verdict Games.</>}
            </p>
            <p>
              All game titles, trademarks, and copyrights belong to their respective owners.
            </p>
          </div>
        </FadeInSection>
      </div>

      {/* Auth Modal */}
      <AuthModal isOpen={authModalOpen} onClose={() => setAuthModalOpen(false)} />
    </div>
  );
}

function futureRelease(value?:string|null) { return !!value && Date.parse(value)>Date.now(); }


function GameAnchors({children,className}:{children:React.ReactNode;className:string}){
  const links=useRef<HTMLElement>(null);
  useEffect(()=>{
    const nav=links.current;
    if(!nav)return;
    const anchors=Array.from(nav.querySelectorAll('a'));
    const targets=anchors.map(link=>document.getElementById(link.hash.slice(1)));
    const sync=()=>{
      const top=window.innerHeight*.3;
      let active=0,closest=-Infinity;
      targets.forEach((target,i)=>{
        if(!target)return;
        const y=target.getBoundingClientRect().top;
        if(y<=top && y>closest){active=i;closest=y;}
      });
      if(anchors[active]?.hasAttribute('aria-current'))return;
      anchors.forEach((link,i)=>{
        if(i===active){
          link.setAttribute('aria-current','location');
          if(nav.scrollWidth>nav.clientWidth)nav.scrollLeft=link.offsetLeft-(nav.clientWidth-link.offsetWidth)/2;
        } else link.removeAttribute('aria-current');
      });
    };
    const observer=new IntersectionObserver(sync,{rootMargin:'-25% 0px -65% 0px'});
    targets.forEach(el=>{if(el)observer.observe(el)});
    sync();
    return ()=>observer.disconnect();
  },[children]);
  return <nav ref={links} aria-label="On this game page" className={'relative [&_a]:shrink-0 [&_a]:min-w-11 [&_a[aria-current]]:text-accent [&_a[aria-current]]:underline '+className}>{children}</nav>;
}

function LanguageTable({entries}:{entries:[string,number][]}) {
  const [all,setAll]=useState(false);
  return <>
    <table className="w-full text-left text-xs"><thead><tr>
      {['Language','Interface','Subtitles','Audio'].map(label=><th key={label} className="py-2 font-medium">{label}</th>)}
    </tr></thead>
    <tbody>{entries.slice(0,all?undefined:6).map(([name,bits])=><tr key={name} className="border-t border-border">
      <th scope="row" className="py-2 font-normal">{name}</th>
      {[1,2,4].map(bit=><td key={bit}>{bits&bit?'Yes':'—'}</td>)}
    </tr>)}</tbody></table>
    {entries.length>6 && <button type="button" className="min-h-11 text-accent" aria-expanded={all} onClick={()=>setAll(!all)}>{all?'Show fewer':'Show all'}</button>}
  </>;
}
