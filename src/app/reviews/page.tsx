"use client";

import { useState, useEffect, useRef } from "react";
import Pagination from '@/components/ui/Pagination';
import { useCollectionLocation } from '@/hooks/useCollectionLocation';
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { getGlobalReviews, getTopRated, getSteamReviews, suggestGames, getAllEditorialReviews } from "@/lib/api";
import type { SteamPlayerReview } from "@/lib/api";
import ReviewCard from "@/components/ReviewCard";
import FilterChips from "@/components/ui/FilterChips";
import SortDropdown from "@/components/ui/SortDropdown";
import { ReviewCardSkeleton } from "@/components/ui/Skeleton";
import type { Game, Platform } from "@/lib/types";
import { PLATFORM_FILTER_OPTIONS, platformFilterIcon } from "@/components/ui/PlatformIcon";
import { PenLine, Star, ThumbsUp, ThumbsDown, Search, MessageSquare, ChevronLeft, ChevronRight, PenSquare } from "lucide-react";
import GradientText from "@/components/ui/GradientText";
import { GameSuggestion, exactTitlesFirst } from '@/components/GameSuggestion';
import { OrientedCardImage } from "@/components/CatalogueCardArtwork";
import { useAuth } from "@/hooks/useAuth";
import { cn, formatDate } from "@/lib/utils";

function formatPlaytime(minutes: number): string {
  const hours = Math.round(minutes / 60);
  if (hours < 1) return "<1 hr";
  if (hours >= 1000) return `${(hours / 1000).toFixed(1)}K hrs`;
  return `${hours} hrs`;
}

function SteamReviewCard({ review }: { review: SteamPlayerReview }) {
  return (
    <div className={cn(
      "rounded-xl border p-4 space-y-3",
      review.votedUp ? "border-pixel-green/20 bg-pixel-green/[0.03]" : "border-red-500/20 bg-red-500/[0.03]"
    )}>
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          {review.votedUp
            ? <ThumbsUp className="w-4 h-4 text-pixel-green" />
            : <ThumbsDown className="w-4 h-4 text-red-400" />}
          <span className={cn(
            "text-xs font-semibold uppercase tracking-wide",
            review.votedUp ? "text-pixel-green" : "text-red-400"
          )}>
            {review.votedUp ? "Recommended" : "Not Recommended"}
          </span>
        </div>
        <span className="text-[10px] text-tertiary">{formatPlaytime(review.playtimeAtReview)} at review</span>
      </div>
      <p className="text-sm text-secondary leading-relaxed line-clamp-6 min-h-[8.5rem]">{review.reviewText}</p>
      <div className="flex items-center gap-3 text-[10px] text-tertiary">
        {review.votesUp > 0 && <span>{review.votesUp} found helpful</span>}
        {review.authoredAt && (
          <span>{formatDate(review.authoredAt)}</span>
        )}
        {review.steamPurchase && <span className="text-pixel-cyan/70">Steam Purchase</span>}
      </div>
    </div>
  );
}

export default function ReviewsPage() {
  const { user } = useAuth();
  const { params, page, navigate } = useCollectionLocation();
  const tab = params.get('source');
  // Open on a source that has something to read. Editorial comes first once
  // reviews exist. An explicit choice in the address always wins.
  const editorialQuery = useQuery({
    queryKey: ["allEditorialReviews", tab && tab !== 'editorial' ? 1 : page],
    queryFn: () => getAllEditorialReviews(tab && tab !== 'editorial' ? 1 : page),
    staleTime: 60 * 60 * 1000,
  });
  const noEditorial = editorialQuery.isSuccess && editorialQuery.data.total === 0;
  const source = tab === 'community' || tab === 'steam' ? tab : noEditorial && !tab ? 'steam' : 'editorial';
  const sort = params.get('sort') === 'helpful' ? 'helpful' : 'newest';
  const platform: Platform | 'All' = PLATFORM_FILTER_OPTIONS.find(o=>o.value === params.get('platform'))?.value ?? 'All';
  const turnPage = (page: number) => navigate({ page },true);
  const [steamGameQuery, setSteamGameQuery] = useState("");
  const steamSearch = useRef<HTMLInputElement>(null);
  const [steamGameSlug, setSteamGameSlug] = useState<string | null>(null);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [resolveEdition, setResolveEdition] = useState(false);
  const [debouncedSteamQuery, setDebouncedSteamQuery] = useState("");
  const [steamReviewPage, setSteamReviewPage] = useState(1);
  const STEAM_REVIEWS_PER_PAGE = 5;

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSteamQuery(steamGameQuery.trim()), 300);
    return () => clearTimeout(timer);
  }, [steamGameQuery]);

  const suggest = source === "steam" && showSuggestions && debouncedSteamQuery.length >= 2
    && debouncedSteamQuery === steamGameQuery.trim();
  const suggestionsQuery = useQuery({
    queryKey: ["gameSuggestions", suggest ? debouncedSteamQuery : null],
    queryFn: ({ signal }) => suggestGames(debouncedSteamQuery, signal),
    retry: false,
    enabled: suggest,
    staleTime: 30_000,
  });

  const suggestions = suggest
    ? exactTitlesFirst(suggestionsQuery.data ?? [], debouncedSteamQuery) : [];

  function selectSteamGame(game: Game) {
    setSteamGameQuery(game.title);
    setSteamGameSlug(game.slug);
    setSteamReviewPage(1);
    setShowSuggestions(false);
    setResolveEdition(false);
  }

  const { data, isLoading, isError } = useQuery({
    queryKey: ["globalReviews", sort, platform, user?.id ?? null, page],
    queryFn: () =>
      getGlobalReviews({
        sort, page,
        platform: platform === "All" ? "All" : platform,
      }),
    enabled: source === "community",
  });

  const { data: topGames } = useQuery({
    queryKey: ["topRatedPicks"],
    queryFn: () => getTopRated(6),
    enabled: source === "steam" && !steamGameSlug || source === "community" && data?.items.length === 0,
    staleTime: 60_000,
  });

  const steamReviewsQuery = useQuery({
    queryKey: ["steamReviewsPage", steamGameSlug],
    queryFn: () => getSteamReviews(steamGameSlug!, 20),
    enabled: source === "steam" && !!steamGameSlug,
    staleTime: 30 * 60 * 1000,
  });

  return (
    <div className="max-w-[1400px] mx-auto px-4 py-6 space-y-6 overflow-x-hidden">
      <div className="space-y-1">
        <h1 className="text-2xl font-bold text-foreground flex items-center gap-3">
          <MessageSquare className="w-6 h-6 text-rose-500" />
          <GradientText text="Reviews" gradient="linear-gradient(90deg, #f43f5e 0%, #e879f9 25%, #c084fc 50%, #e879f9 75%, #f43f5e 100%)" />
        </h1>
        <p className="text-sm text-secondary">
          Read what players say on Steam, or share your own take.
        </p>
      </div>

      {/* Source tabs */}
      <div role="group" aria-label="Review sources" className="grid auto-cols-fr grid-flow-col gap-1 sm:flex sm:gap-2">
        {([
          ["editorial", "Verdict", "Verdict Reviews"],
          ["community", "Player", "Player Thoughts"],
          ["steam", "Steam", "Steam Player Reviews"],
        ] as const).filter(([key]) => key !== 'editorial' || !noEditorial).map(([key, short, label]) => (
          <button key={key} type="button" onClick={() => { if (key!==source) navigate({ source:key, page:1, sort:null, platform:null }); }} aria-label={label} aria-pressed={source === key}
            className={cn(
              "min-h-11 rounded-xl border px-1 text-sm font-medium transition-colors sm:px-4",
              source === key ? "bg-action text-action-foreground border-action"
                : "bg-surface-2 text-secondary hover:text-foreground border-border"
            )}>
            <span className="sm:hidden">{short}</span>
            <span className="hidden sm:inline">{label}</span>
          </button>
        ))}
      </div>

      {/* Editorial tab content */}
      {source === "editorial" && (
        <div className="space-y-4">

          {editorialQuery.isLoading && (
            <div role="status" aria-label="Loading editorial reviews" aria-busy="true" className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              {Array.from({ length: 3 }).map((_, i) => (
                <div key={i} className="rounded-xl border border-border bg-surface p-4 h-40 animate-pulse" />
              ))}
            </div>
          )}
          {!editorialQuery.isLoading && editorialQuery.data && editorialQuery.data.reviews.length > 0 && (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              {editorialQuery.data.reviews.map((review) => (
                <div key={review.id}>
                  <Link prefetch={false}
                    href={`/game/${review.games.slug}`}
                    className="group block h-full rounded-xl border border-border bg-surface p-3 transition-colors hover:border-accent/60 sm:p-5"
                  >
                    <div className="flex gap-3 sm:gap-4">
                      {/* Game Cover */}
                      <div className="w-16 sm:w-24 aspect-[3/4] self-start rounded-lg overflow-hidden bg-surface-2 shrink-0 relative">
                        <OrientedCardImage layout="portrait" image={review.games.cover_image ?? null}
                          title={review.games.title} sizes="(min-width: 640px) 96px, 64px" />
                      </div>

                      {/* Content */}
                      <div className="flex-1 min-w-0 space-y-2 [overflow-wrap:anywhere]">
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="min-w-0 break-words">
                            <h3 className="font-semibold text-foreground group-hover:text-accent transition-colors line-clamp-2">
                              {review.games.title}
                            </h3>
                            <p className="text-xs text-tertiary">
                              {[review.games.developer, review.games.release_date?.split("-")[0]].filter(Boolean).join(" · ")}
                            </p>
                          </div>
                          {review.is_featured && (
                            <span className="text-xs bg-amber-500/15 text-foreground px-2 py-0.5 rounded-full font-medium flex items-center gap-1 shrink-0">
                              <Star className="w-3 h-3" />
                              Featured
                            </span>
                          )}
                        </div>

                        {/* Title */}
                        {review.title && (
                          <p className="text-sm font-medium text-foreground">{review.title}</p>
                        )}

                        {/* Content preview */}
                        <p className="text-sm leading-relaxed text-secondary line-clamp-3">
                          {review.content}
                        </p>

                        {/* Meta */}
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-secondary">
                          <span className="flex min-w-0 items-center gap-1">
                            <PenSquare className="w-3 h-3 text-accent" />
                            {review.profiles.display_name || review.profiles.username}
                          </span>
                          {review.content.includes("AI-assisted editorial assessment") && (
                            <span className="font-medium text-accent">AI-assisted</span>
                          )}
                          {review.playtime_hours != null && <span>{review.playtime_hours}h played</span>}
                          {review.platform_played && <span>on {review.platform_played}</span>}
                          {review.published_at && (
                            <span>{formatDate(review.published_at)}</span>
                          )}
                        </div>
                      </div>
                    </div>
                  </Link>
                </div>
              ))}
            </div>
          )}
          {editorialQuery.data && <Pagination currentPage={page}
            totalPages={Math.ceil(editorialQuery.data.total/editorialQuery.data.pageSize)} onPageChange={turnPage} />}
          {editorialQuery.isError && (
            <div className="flex flex-wrap items-center gap-3 text-sm text-secondary">
              <p role="status">{editorialQuery.data?.reviews.length
                ? "Showing saved reviews. Newer reviews could not be loaded."
                : "Editorial reviews are temporarily unavailable."}</p>
              <button type="button" className="min-h-11 font-medium text-foreground underline underline-offset-4"
                disabled={editorialQuery.isFetching} onClick={() => void editorialQuery.refetch()}>
                {editorialQuery.isFetching ? "Retrying…" : "Try again"}
              </button>
            </div>
          )}
          {editorialQuery.isSuccess && editorialQuery.data.reviews.length === 0 && (
            <div className="rounded-xl border border-dashed border-border bg-surface-2 p-8 text-center space-y-2">
              <PenSquare className="w-8 h-8 text-tertiary mx-auto" />
              <p className="text-secondary text-sm font-medium">{page>1?'No reviews on this page':'No editorial reviews yet'}</p>
              {page > 1 && <button className="min-h-11 px-3 text-accent" onClick={() => turnPage(1)}>Show latest reviews</button>}
            </div>
          )}
        </div>
      )}

      {/* Steam tab content */}
      {source === "steam" && (
        <div className="space-y-4">
          <p className="text-xs text-tertiary">
            Choose a game and edition to read English-language excerpts from Steam.
          </p>
          {/* Game search */}
          <form
            className="flex gap-2"
            onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) { setShowSuggestions(false); setResolveEdition(false); } }}
            onKeyDown={(e) => {
              if (e.key !== "Escape" || !showSuggestions) return;
              steamSearch.current?.focus();
              setShowSuggestions(false);
              setResolveEdition(false);
            }}
            onSubmit={(e) => {
              e.preventDefault();
              const query = steamGameQuery.trim().toLowerCase();
              const matches = suggestions.filter(game => game.title.toLowerCase() === query || game.slug === query);
              if (matches.length === 1) selectSteamGame(matches[0]);
              else if (query) { setShowSuggestions(true); setResolveEdition(true); }
            }}
          >
            <div className="relative flex-1">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-tertiary" />
              <input
                id="steam-reviews-game-search"
                ref={steamSearch}
                name="gameQuery"
                type="text"
                value={steamGameQuery}
                onChange={(e) => { setSteamGameQuery(e.target.value); setShowSuggestions(true); setResolveEdition(false); }}
                onFocus={() => setShowSuggestions(true)}
                placeholder="Enter a game title e.g. Elden Ring…"
                aria-label="Search games for Steam reviews"
                aria-describedby={resolveEdition ? "steam-reviews-search-status" : undefined}
                className="w-full pl-9 pr-4 py-2.5 text-sm rounded-xl border border-border bg-surface-2 text-foreground placeholder:text-tertiary focus:outline-none focus:ring-2 focus:ring-accent/30 focus:border-accent/50"
              />
              {/* Suggestions dropdown */}
              {suggestions.length > 0 && (
                <div role="group" aria-label="Matching catalogue games" className="absolute top-full left-0 right-0 mt-1 z-50 rounded-xl border border-border bg-surface shadow-xl max-h-48 overflow-y-auto">
                  {suggestions.slice(0, 6).map((game) => (
                    <button
                      key={game.id}
                      type="button"
                      onClick={() => {
                        steamSearch.current?.focus();
                        selectSteamGame(game);
                      }}
                      className="w-full flex items-center gap-2.5 px-3 py-2 text-left hover:bg-surface-2 focus-visible:bg-surface-2 transition-colors text-sm"
                    >
                      <GameSuggestion game={game} />
                      {game.score > 0 && (
                        <span className="ml-auto text-[10px] text-tertiary shrink-0">{game.score}</span>
                      )}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <button
              type="submit"
              className="px-4 py-2.5 text-sm font-medium rounded-xl bg-action text-action-foreground hover:bg-action-hover transition-colors"
            >
              Search
            </button>
          </form>
          {resolveEdition && (
            <p id="steam-reviews-search-status" role="status" className="text-sm text-secondary">
              {steamGameQuery.trim().length < 2 ? "Enter at least two characters."
                : debouncedSteamQuery !== steamGameQuery.trim() || suggestionsQuery.isFetching
                ? "Finding matching games…"
                : suggestionsQuery.isError ? "Catalogue search is temporarily unavailable."
                  : suggestions.length ? "Choose an edition from the matching games." : "No games match that title."}
            </p>
          )}

          {!steamGameSlug && !!topGames?.length && (
            <section aria-label="Popular choices" className="pt-2">
              <h2 className="mb-3 text-sm font-semibold">Or start with one of these</h2>
              <div className="grid grid-cols-3 gap-3 sm:grid-cols-6">
                {topGames.slice(0, 6).map(game => (
                  <button key={game.id} type="button" onClick={() => selectSteamGame(game)}
                    className="group min-w-0 rounded-xl text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
                    <span className="relative block catalogue-poster-frame overflow-hidden rounded-xl bg-surface-2">
                      <OrientedCardImage layout="portrait" image={game.coverImage ?? null} title={game.title} sizes="(max-width: 639px) 30vw, 200px" />
                    </span>
                    <span className="mt-2 line-clamp-2 text-sm font-medium group-hover:text-accent">{game.title}</span>
                  </button>
                ))}
              </div>
            </section>
          )}

          {steamGameSlug && (
            <div className="space-y-3">
              {steamReviewsQuery.isLoading && (
                <div role="status" aria-label="Loading Steam reviews" aria-busy="true">{Array.from({ length: 3 }).map((_, i) => (
                  <div key={i} className="rounded-xl border border-border bg-surface-2 p-4 h-28 animate-pulse" />
                ))}</div>
              )}
              {!steamReviewsQuery.isLoading && steamReviewsQuery.data && steamReviewsQuery.data.reviews.length > 0 && (
                <>
                  {/* Game identity header */}
                  <div className="rounded-xl border border-border bg-surface-2 p-4">
                    <div className="flex items-center gap-4">
                      <Link prefetch={false} href={`/game/${steamGameSlug}`} aria-label={steamReviewsQuery.data.gameTitle || steamGameQuery} className="relative w-16 catalogue-poster-frame self-start rounded-lg overflow-hidden shrink-0 group">
                        <OrientedCardImage layout="portrait" image={steamReviewsQuery.data.coverImage ?? null}
                          title={steamReviewsQuery.data.gameTitle || steamGameQuery} sizes="64px" />
                      </Link>
                      <div className="flex-1 min-w-0">
                        <Link prefetch={false}
                          href={`/game/${steamGameSlug}`}
                          className="text-sm font-semibold text-foreground hover:text-accent transition-colors truncate block"
                        >
                          {steamReviewsQuery.data.gameTitle ?? steamGameQuery}
                        </Link>
                        <p className="text-[10px] text-tertiary mt-1">
                          {steamReviewsQuery.data.reviews.length} cached English Steam review excerpts
                          {steamReviewsQuery.data.total != null && ` · ${steamReviewsQuery.data.total.toLocaleString()} in the Steam snapshot`}
                        </p>
                        <div className="flex items-center gap-3 mt-2">
                          <Link prefetch={false}
                            href={`/game/${steamGameSlug}`}
                            className="text-[10px] text-accent hover:text-accent-hover font-medium"
                          >
                            View on Verdict.games →
                          </Link>
                          {steamReviewsQuery.data.steamAppId && (
                            <a
                              href={`https://store.steampowered.com/app/${steamReviewsQuery.data.steamAppId}#app_reviews_hash`}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-[10px] text-pixel-cyan hover:underline font-medium"
                            >
                              View all on Steam →
                            </a>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                  {steamReviewsQuery.data.reviews.slice(
                    (steamReviewPage - 1) * STEAM_REVIEWS_PER_PAGE,
                    steamReviewPage * STEAM_REVIEWS_PER_PAGE
                  ).map((r) => (
                    <SteamReviewCard key={r.recommendationId} review={r} />
                  ))}

                  {/* Numbered pagination */}
                  {(() => {
                    const totalPages = Math.ceil(steamReviewsQuery.data.reviews.length / STEAM_REVIEWS_PER_PAGE);
                    if (totalPages <= 1) return null;
                    const getPages = () => {
                      const pages: (number | "...")[] = [];
                      if (totalPages <= 7) {
                        for (let i = 1; i <= totalPages; i++) pages.push(i);
                      } else {
                        pages.push(1);
                        if (steamReviewPage > 3) pages.push("...");
                        for (let i = Math.max(2, steamReviewPage - 1); i <= Math.min(totalPages - 1, steamReviewPage + 1); i++) pages.push(i);
                        if (steamReviewPage < totalPages - 2) pages.push("...");
                        pages.push(totalPages);
                      }
                      return pages;
                    };
                    return (
                      <div className="flex items-center justify-center gap-1.5 pt-2">
                        <button
                          aria-label="Previous review page"
                          onClick={() => setSteamReviewPage((p) => Math.max(1, p - 1))}
                          disabled={steamReviewPage === 1}
                          className="grid size-11 place-items-center rounded-lg border border-border text-secondary hover:text-foreground hover:bg-surface-2 transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
                        >
                          <ChevronLeft className="w-3.5 h-3.5" />
                        </button>
                        {getPages().map((pg, i) =>
                          pg === "..." ? (
                            <span key={`steam-ellipsis-${i}`} className="px-1 text-[11px] text-tertiary">…</span>
                          ) : (
                            <button
                              key={pg}
                              aria-label={`Review page ${pg}`}
                              aria-current={pg === steamReviewPage ? "page" : undefined}
                              onClick={() => setSteamReviewPage(pg)}
                              className={cn(
                                "min-w-10 h-11 rounded-lg text-sm font-medium transition-colors",
                                pg === steamReviewPage
                                  ? "bg-action text-action-foreground"
                                  : "text-secondary hover:text-foreground hover:bg-surface-2 border border-border"
                              )}
                            >
                              {pg}
                            </button>
                          )
                        )}
                        <button
                          aria-label="Next review page"
                          onClick={() => setSteamReviewPage((p) => Math.min(totalPages, p + 1))}
                          disabled={steamReviewPage === totalPages}
                          className="grid size-11 place-items-center rounded-lg border border-border text-secondary hover:text-foreground hover:bg-surface-2 transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
                        >
                          <ChevronRight className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    );
                  })()}

                  <p className="text-[10px] text-tertiary pt-1">
                    Reviews sourced from Steam via the official Valve API. All reviews belong to their respective authors.
                  </p>
                </>
              )}
              {!steamReviewsQuery.isLoading && steamReviewsQuery.data && steamReviewsQuery.data.reviews.length === 0 && (
                <div className="text-center py-8 text-secondary text-sm">
                  {steamReviewsQuery.data.message === "No Steam App ID"
                    ? "No verified Steam listing for this edition."
                    : "No Steam reviews found for this game yet."}
                </div>
              )}
              {steamReviewsQuery.isError && <p role="status" className="text-sm text-secondary">Steam reviews are temporarily unavailable.</p>}
            </div>
          )}

          {!steamGameSlug && !topGames?.length && (
            <div className="text-center py-10 rounded-xl border border-dashed border-border text-secondary text-sm">
              Search for a game above to see its Steam player reviews.
            </div>
          )}
        </div>
      )}

      {/* Community tab content */}
      {source === "community" && (
        <>
      {/* Filters */}
      <div className="space-y-4 border-b border-border pb-4">
        <div className="space-y-2">
          <label className="text-[10px] uppercase tracking-wider text-tertiary font-medium block">
            Platform
          </label>
          <div className="overflow-x-auto scrollbar-hide -mx-4 px-4 sm:mx-0 sm:px-0">
            <FilterChips
              options={PLATFORM_FILTER_OPTIONS.map((o) => o.value)}
              selected={platform}
              onChange={value=>navigate({ platform:value==='All'?null:value, page:1 })}
              labelFn={(v) => PLATFORM_FILTER_OPTIONS.find((o) => o.value === v)?.label ?? v}
              iconFn={(v) => platformFilterIcon(v)}
            />
          </div>
        </div>
        <div className="flex items-end gap-4">
          <div className="space-y-2 ml-auto">
            <label htmlFor="reviews-sort" className="text-[10px] uppercase tracking-wider text-tertiary font-medium">
              Sort
            </label>
            <SortDropdown
              id="reviews-sort"
              name="sort"
              options={[
                { label: "Newest First", value: "newest" as const },
                { label: "Most Helpful", value: "helpful" as const },
              ]}
              selected={sort}
              onChange={value=>navigate({ sort:value==='newest'?null:value, page:1 })}
            />
          </div>
        </div>
      </div>

      {/* Reviews list */}
      <div
        className="space-y-4 max-w-4xl"
        aria-busy={isLoading}
      >
        {isLoading ? (
          <div role="status" aria-label="Loading player thoughts">{Array.from({ length: 5 }).map((_, i) => (
            <ReviewCardSkeleton key={i} />
          ))}</div>
        ) : data && data.items.length > 0 ? (
          data.items.map((review) => (
            <ReviewCard key={review.id} review={review} />
          ))
        ) : isError ? (
          <p role="status" className="text-sm text-secondary">Player reviews are temporarily unavailable.</p>
        ) : (
          <div className="space-y-8">
            {/* Enhanced empty state */}
            <div className="text-center py-10 space-y-4 rounded-2xl border border-border bg-surface">
              <PenLine className="w-10 h-10 text-accent mx-auto" />
              <h2 className="text-xl font-bold text-foreground">Share your verdict</h2>
              <p className="text-sm text-secondary max-w-lg mx-auto leading-relaxed">
                {platform === 'All' ? 'Choose a game and share what stood out to you.' : 'There are no player reviews for this platform yet.'}
              </p>
              <div className="flex flex-col sm:flex-row justify-center gap-3 pt-2">
                <Link prefetch={false}
                  href="/explore?sort=trending"
                  className="inline-flex items-center justify-center gap-2 px-6 py-3 text-sm font-semibold text-accent-foreground bg-accent rounded-xl hover:bg-action-hover transition-colors"
                >
                  Review a Trending Game
                </Link>
                <Link prefetch={false}
                  href="/search?sort=top-rated"
                  className="inline-flex items-center justify-center gap-2 px-6 py-3 text-sm font-medium text-accent border border-accent/30 rounded-xl hover:bg-accent/10 transition-colors"
                >
                  Browse Top Rated
                </Link>
              </div>
            </div>

            {/* Dynamic top-rated games as review suggestions */}
            {topGames && topGames.length > 0 && (
              <div className="space-y-3">
                <h3 className="text-sm font-bold text-foreground uppercase tracking-wider flex items-center gap-2">
                  <Star className="w-4 h-4 text-accent" />
                  Top Rated — Games Worth Reviewing
                </h3>
                <p className="text-xs text-tertiary">
                  These highly-rated games are waiting for community verdicts. Pick one and share your thoughts!
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {topGames.map((game) => (
                    <Link prefetch={false}
                      key={game.slug}
                      href={`/game/${game.slug}`}
                      className="group flex items-center gap-3 rounded-xl border border-border bg-surface p-3 hover:border-accent/30 hover:bg-surface-2 transition-all"
                    >
                      <div className={`w-10 h-10 rounded-lg flex items-center justify-center text-base font-bold shrink-0 ${
                        game.score >= 90 ? "bg-score-great/10 text-score-great" : "bg-score-good/10 text-score-good"
                      }`}>
                        {game.score}
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium text-foreground group-hover:text-accent transition-colors truncate">
                          {game.title}
                        </p>
                        <p className="text-[10px] text-tertiary">{game.genres?.[0] ?? ""}</p>
                      </div>
                      <span className="text-xs text-accent opacity-0 group-hover:opacity-100 transition-opacity shrink-0">
                        Review →
                      </span>
                    </Link>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
        {data && <Pagination currentPage={page} totalPages={Math.min(100,Math.ceil(data.total/data.pageSize))} onPageChange={turnPage} />}
      </div>
      </>
      )}
    </div>
  );
}
