"use client";

import DiscoverySidebar from "@/components/DiscoverySidebar";
import SortDropdown from "@/components/ui/SortDropdown";

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { preconnect } from "react-dom";
import { Gift, Gamepad2, Crown, ExternalLink } from "lucide-react";
import { getGXFreeToPlay, getGXTopGames } from "@/lib/api";
import type { GXFreeGame, GXTopGame } from "@/lib/types";
import { cn } from "@/lib/utils";
import GXPageNav from "@/components/GXPageNav";
import { OrientedCardImage } from "@/components/CatalogueCardArtwork";
import { GameGridSkeleton } from "@/components/ui/Skeleton";

type ActiveTab = "free" | "subscriptions";

function FreeGameCard({ game, priority = false }: { game: GXFreeGame; priority?: boolean }) {
  const gameHref = game.gameSlug ? `/game/${game.gameSlug}` : null;
  const artwork = (
    <div className="relative catalogue-poster-frame overflow-hidden">
      <OrientedCardImage layout="portrait"
        image={game.cover ?? null} alternate={game.alternateCover ?? undefined} wideArt={game.wideArt || game.cover}
        alt={game.title}
        sizes="(max-width: 640px) calc(50vw - 22px), (max-width: 1024px) 31vw, (max-width: 1280px) 18vw, 206px"
        className="transition-transform duration-200 motion-safe:group-hover:scale-[1.03]"
        priority={priority}
        fallbackClassName="bg-surface-2"
      />
      <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/20 to-transparent" />
      <div className="absolute top-2.5 left-2.5">
        <span className="text-xs font-bold text-white bg-black/80 backdrop-blur-md px-2 py-0.5 rounded-lg border border-white/10">
          FREE
        </span>
      </div>
    </div>
  );

  return (
    <div className="flex flex-col group rounded-2xl border border-border bg-surface overflow-hidden card-shimmer hover:border-pixel-green/30 hover:shadow-lg transition-all duration-300">
      {gameHref ? (
        <Link prefetch={false} href={gameHref} className="block">
          {artwork}
        </Link>
      ) : artwork}
      <div className="p-3 flex-1 flex flex-col gap-1.5">
        {gameHref ? (
          <Link prefetch={false} href={gameHref}>
            <h3 className="min-h-[2.5em] text-sm font-semibold text-foreground leading-tight [overflow-wrap:anywhere] group-hover:text-pixel-green transition-colors">
              {game.title}
            </h3>
          </Link>
        ) : (
          <h3 className="min-h-[2.5em] text-sm font-semibold text-foreground leading-tight [overflow-wrap:anywhere] group-hover:text-pixel-green transition-colors">
            {game.title}
          </h3>
        )}
        <span className="text-[10px] text-tertiary font-medium truncate min-h-[16px]">
          {game.genres.slice(0, 2).join(" · ") || "\u00A0"}
        </span>
        {game.url && (
          <a
            href={game.url}
            target="_blank"
            rel="noopener noreferrer"
            className={cn(
              "mt-auto flex min-h-11 items-center justify-center gap-1.5 w-full px-3 py-2 rounded-xl text-xs font-bold transition-all duration-200",
              "bg-pixel-green/15 text-pixel-green border border-pixel-green/20",
              "hover:bg-action hover:text-action-foreground hover:border-pixel-green"
            )}
          >
            <ExternalLink className="w-3 h-3" />
            {game.ctaLabel || 'Play Free'}
          </a>
        )}
      </div>
    </div>
  );
}

function SubscriptionGameCard({ game, priority = false }: { game: GXTopGame; priority?: boolean }) {
  const gameHref = game.gameSlug ? `/game/${game.gameSlug}` : null;
  const artwork = (
    <div className="relative catalogue-poster-frame overflow-hidden">
      <OrientedCardImage layout="portrait"
        image={game.cover ?? null} alternate={game.alternateCover ?? undefined} wideArt={game.wideArt || game.cover}
        alt={game.title}
        sizes="(max-width: 640px) calc(50vw - 22px), (max-width: 1024px) 31vw, (max-width: 1280px) 18vw, 206px"
        className="transition-transform duration-200 motion-safe:group-hover:scale-[1.03]"
        priority={priority}
        fallbackClassName="bg-surface-2"
      />
      <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/20 to-transparent" />
      <div className="absolute inset-x-2.5 top-2.5 flex flex-wrap justify-between gap-1">
        {game.serviceName && (
          <span
            className="max-w-full rounded-lg border border-white/10 px-2 py-0.5 text-[10px] font-bold text-white backdrop-blur-md"
            style={{ backgroundColor: game.serviceColor ? `${game.serviceColor}CC` : "rgba(139,92,246,0.8)" }}
          >
            {game.serviceName}
          </span>
        )}
        {game.serviceTag && (
          <span className="ml-auto max-w-full rounded-lg border border-white/10 bg-black/50 px-2 py-0.5 text-[10px] font-bold text-white backdrop-blur-md">
            {game.serviceTag}
          </span>
        )}
      </div>
    </div>
  );

  return (
    <div className="flex flex-col group rounded-2xl border border-border bg-surface overflow-hidden card-shimmer hover:border-accent/30 hover:shadow-lg transition-all duration-300">
      {gameHref ? (
        <Link prefetch={false} href={gameHref} className="block">
          {artwork}
        </Link>
      ) : artwork}
      <div className="p-3 flex-1 flex flex-col gap-1.5">
        {gameHref ? (
          <Link prefetch={false} href={gameHref}>
            <h3 className="min-h-[2.5em] text-sm font-semibold text-foreground leading-tight [overflow-wrap:anywhere] group-hover:text-accent transition-colors">
              {game.title}
            </h3>
          </Link>
        ) : (
          <h3 className="min-h-[2.5em] text-sm font-semibold text-foreground leading-tight [overflow-wrap:anywhere] group-hover:text-accent transition-colors">
            {game.title}
          </h3>
        )}
        <span className="text-[10px] text-tertiary font-medium truncate min-h-[16px]">
          {game.genres.slice(0, 2).join(" · ") || "\u00A0"}
        </span>
        {game.url && (
          <a
            href={game.url}
            target="_blank"
            rel="noopener noreferrer"
            className={cn(
              "mt-auto flex min-h-11 items-center justify-center gap-1.5 w-full px-3 py-2 rounded-xl text-xs font-bold transition-all duration-200",
              "bg-accent/15 text-accent border border-accent/20",
              "hover:bg-accent hover:text-white hover:border-accent"
            )}
          >
            <ExternalLink className="w-3 h-3" />
            View on {game.serviceName || game.serviceTag || 'store'}
          </a>
        )}
      </div>
    </div>
  );
}

export default function FreeToPlayPage() {
  preconnect("https://images.igdb.com");
  const [activeTab, setActiveTab] = useState<ActiveTab>("free");
  const [selectedGenre, setSelectedGenre] = useState("All");
  const [selectedService, setSelectedService] = useState("All");

  const current = { genre: selectedGenre, service: selectedService };
  const [draft, setDraft] = useState<typeof current | null>(null);
  const selection = draft ?? current;

  const { data: freeGames, isLoading: freeLoading, isError: freeError, refetch: retryFree } = useQuery({
    queryKey: ["gx-free-browse"],
    queryFn: ({ signal }) => getGXFreeToPlay(signal),
    enabled: activeTab === "free",
    retry: false,
    staleTime: 5 * 60 * 1000,
  });

  const { data: topGames, isLoading: topLoading, isError: topError, refetch: retryTop } = useQuery({
    queryKey: ["gx-top-games-browse"],
    queryFn: ({ signal }) => getGXTopGames(signal),
    retry: false,
    staleTime: 5 * 60 * 1000,
    enabled: activeTab === "subscriptions",
  });

  // Extract genres from current tab data
  const genres = useMemo(() => {
    const data = activeTab === "free" ? freeGames : topGames;
    if (!data) return [];
    const set = new Set<string>();
    data.forEach((g) => g.genres.forEach((ge) => set.add(ge)));
    return Array.from(set).sort();
  }, [freeGames, topGames, activeTab]);

  // Extract services from top games
  const services = useMemo(() => {
    if (!topGames) return [];
    const set = new Set<string>();
    topGames.forEach((g) => { if (g.serviceName) set.add(g.serviceName); });
    return Array.from(set).sort();
  }, [topGames]);

  // Filter free games
  const filteredFree = useMemo(() => {
    if (!freeGames) return [];
    if (selectedGenre === "All") return freeGames;
    return freeGames.filter((g) => g.genres.includes(selectedGenre));
  }, [freeGames, selectedGenre]);

  // Filter subscription games
  const filteredSubs = useMemo(() => {
    if (!topGames) return [];
    let result = [...topGames];
    if (selectedService !== "All") {
      result = result.filter((g) => g.serviceName === selectedService);
    }
    if (selectedGenre !== "All") {
      result = result.filter((g) => g.genres.includes(selectedGenre));
    }
    return result;
  }, [topGames, selectedGenre, selectedService]);

  const [paging, setPaging] = useState({ genre: 'All', page: 1 });
  const pages = Math.max(1, Math.ceil(filteredFree.length / 20));
  const page = paging.genre === selectedGenre ? Math.min(paging.page, pages) : 1;
  function goToPage(page: number) {
    setPaging({ genre: selectedGenre, page });
    document.getElementById('free-results')?.focus();
  }
  const isLoading = activeTab === "free" ? freeLoading : topLoading;
  const filteredCount = activeTab === "free" ? filteredFree.length : filteredSubs.length;

  const handleTabChange = (tab: ActiveTab) => {
    setActiveTab(tab);
    setSelectedGenre("All");
    setSelectedService("All");
  };

  return (
    <div className="max-w-[1400px] mx-auto px-4 sm:px-6 py-3 sm:py-6 space-y-4 overflow-x-clip page-enter">
      {/* Quick Nav */}
      <GXPageNav />

      {/* Header */}
      <div>
        <h1 className="text-2xl sm:text-3xl font-bold text-foreground flex items-center gap-3">
          <Gift className="w-7 h-7 text-pixel-green" />
          <span className="bg-gradient-to-r from-pixel-green via-emerald-400 to-cyan-400 bg-clip-text text-transparent">
            Free to Play
          </span>
        </h1>
        <p className="text-sm text-secondary mt-1">
          {activeTab === 'subscriptions' ? 'US offers. Check the provider for platform and plan availability.' : 'Find games you can play for free.'}
        </p>
      </div>

      {/* Tabs */}
      <div className="flex gap-2.5 overflow-x-auto scrollbar-hide pb-1 -mx-4 px-4 sm:mx-0 sm:px-0">
        <button
          aria-pressed={activeTab === "free"} onClick={() => handleTabChange("free")}
          className={cn(
            "flex min-h-11 items-center gap-2 px-3 py-2 rounded-xl text-sm font-medium transition-all",
            activeTab === "free"
              ? "bg-pixel-green/20 text-pixel-green border border-pixel-green/30 shadow-sm"
              : "bg-surface border border-border text-secondary hover:text-foreground hover:border-border-hover"
          )}
        >
          <Gift className="w-4 h-4" />
          Free Games
        </button>
        <button
          aria-pressed={activeTab === "subscriptions"} onClick={() => handleTabChange("subscriptions")}
          className={cn(
            "flex min-h-11 items-center gap-2 px-3 py-2 rounded-xl text-sm font-medium transition-all",
            activeTab === "subscriptions"
              ? "bg-accent/20 text-accent border border-accent/30 shadow-sm"
              : "bg-surface border border-border text-secondary hover:text-foreground hover:border-border-hover"
          )}
        >
          <Crown className="w-4 h-4" />
          Game Pass & PS Plus
        </button>
      </div>

      <div className="discovery-layout">
        <DiscoverySidebar label="Free game filters" count={Number(selectedService !== "All") + Number(selectedGenre !== "All")}
          draft={{ begin: () => setDraft(current), cancel: () => setDraft(null), apply: () => {
            if (!draft) return;
            setSelectedService(draft.service);
            setSelectedGenre(draft.genre);

            setDraft(null);
          } }}
          onClear={() => setDraft({ genre: 'All', service: 'All' })}
          summary={[selectedService, selectedGenre].filter(value => value !== "All").join(" · ") || "All genres"}>
          {activeTab === "subscriptions" && services.length > 1 && <div className="grid gap-2">
            <label htmlFor="free-to-play-service" className="text-sm text-secondary">Service</label>
            <SortDropdown id="free-to-play-service" selected={selection.service}
              onChange={value => draft ? setDraft({ ...draft, service: value }) : setSelectedService(value)}
              options={[{ value: "All", label: "All Services" }, ...services.map(value => ({ label: value, value }))]} />
          </div>}
          {genres.length > 1 && <div className="grid gap-2">
            <label htmlFor="free-to-play-genre" className="text-sm text-secondary">Genre</label>
            <SortDropdown id="free-to-play-genre" selected={selection.genre}
              onChange={value => draft ? setDraft({ ...draft, genre: value }) : setSelectedGenre(value)}
              options={[{ value: "All", label: "All Genres" }, ...genres.map(value => ({ label: value, value }))]} />
          </div>}
          {(selectedGenre !== "All" || selectedService !== "All") && <button className="hidden min-h-11 text-sm text-accent underline lg:block"
            onClick={() => { setSelectedGenre("All"); setSelectedService("All"); }}>Reset filters</button>}
        </DiscoverySidebar>
        <div className="min-w-0 space-y-4">
          <p role="status" className="text-sm text-secondary">
            {isLoading ? "Loading games…" : (activeTab === "free" ? freeError : topError) ? "Count unavailable" : `${filteredCount} game${filteredCount !== 1 ? "s" : ""} found`}
          </p>

      {(activeTab === "free" ? freeError && !freeGames : topError && !topGames) ? (
        <button type="button" onClick={() => void (activeTab === "free" ? retryFree() : retryTop())}>Games are temporarily unavailable. Try again</button>
      ) : isLoading ? (
        <GameGridSkeleton count={10} columns={5} />
      ) : filteredCount === 0 ? (
        <div className="py-16 text-center">
          <Gamepad2 className="w-12 h-12 text-tertiary mx-auto mb-3" />
          <p className="text-secondary">
            {activeTab === "free" ? "No free games match your filters." : "No subscription games match your filters."}
          </p>
          <button
            onClick={() => { setSelectedGenre("All"); setSelectedService("All"); }}
            className="mt-3 text-xs text-accent hover:underline"
          >
            Clear filters
          </button>
        </div>
      ) : (
        <div id="free-results" tabIndex={-1} className="discovery-grid grid grid-cols-2 gap-3 sm:gap-4">
          {activeTab === "free"
            ? filteredFree.slice((page - 1) * 20, page * 20).map((game, i) => (
                <div key={game.id}>
                  <FreeGameCard game={game} priority={i === 0} />
                </div>
              ))
            : filteredSubs.map((game, i) => (
                <div key={game.id}>
                  <SubscriptionGameCard game={game} priority={i === 0} />
                </div>
              ))}
        </div>
      )}
      {activeTab === 'free' && pages > 1 && <nav aria-label="Free games pages" className="flex justify-center items-center gap-3 py-4">
        <button className="min-h-11 px-3 disabled:opacity-50" disabled={page === 1} onClick={() => goToPage(page - 1)}>Previous</button>
        <span aria-live="polite">Page {page} of {pages}</span>
        <button className="min-h-11 px-3 disabled:opacity-50" disabled={page === pages} onClick={() => goToPage(page + 1)}>Next</button>
      </nav>}
        </div>
      </div>

      {/* Attribution */}
      <p className="text-center text-[10px] text-tertiary pt-4">
        {activeTab === "free" ? "Saved catalogue and official store listings. Updated daily. Availability varies by region." : <>Game data powered by <a href="https://gxcorner.games" target="_blank" rel="noopener noreferrer" className="text-accent underline underline-offset-2">GX Corner</a></>}
      </p>
    </div>
  );
}
