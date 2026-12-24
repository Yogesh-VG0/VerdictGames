"use client";

import { rawgRatingEvidence } from "@/lib/utils/preview-evidence";

import Link from 'next/link';
import { preferredScrollBehavior } from '@/lib/utils/motion';
import { Suspense, use, useEffect, useRef, useOptimistic, useState, useTransition, useSyncExternalStore } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useQuery } from "@tanstack/react-query";
import { getRawgList, type RawgListGameItem, type RawgListType, type RawgListResponse } from "@/lib/api";
import DiscoverySidebar from "@/components/DiscoverySidebar";
import SortDropdown from '@/components/ui/SortDropdown';
import { calendarDestination } from "@/lib/utils/calendar-filters";
import { calendarPlatformOption, PlatformMarks } from "@/components/ui/PlatformIcon";
import UpcomingPreview from "@/components/UpcomingPreview";
import RawgInterest from "@/components/RawgInterest";
import CatalogueCardArtwork, { CatalogueCardSkeleton } from "@/components/CatalogueCardArtwork";
import { catalogueGameHref, upcomingGameHref } from "@/lib/utils/artwork";
import CatalogueCardDestination from "@/components/CatalogueCardDestination";
import { EXPLORE_GENRES, EXPLORE_MAX_PAGE, EXPLORE_PAGE_SIZE, EXPLORE_PAGE_SIZES, EXPLORE_PLATFORMS, discoveryGroups, exploreFilterKey, visibleExploreSorts, parseExploreFilters } from "@/lib/utils/explore-filters";
import { Flame, Trophy, Clock, Star, Gamepad2, TrendingUp, LayoutGrid, List, Compass, ChevronDown, ChartColumn, SlidersHorizontal } from "lucide-react";
import Pagination from "@/components/ui/Pagination";
import { cn } from "@/lib/utils";
import { formatReleaseTiming, resolveReleaseTiming } from '@/lib/utils/release-timing';

const TABS = [
  { id: "best-of-year" as RawgListType, label: "Most Anticipated", icon: Flame, desc: "Upcoming releases and Early Access games awaiting full release." },
  { id: "popular-in-year" as RawgListType, label: 'Best by Year', icon: Trophy, desc: 'Top released games from the selected year' },
  { id: "all-time" as RawgListType, label: "All-Time Top 250", icon: Star, desc: "Community favourites through the years" },
  { id: "recent" as RawgListType, label: "New Releases", icon: Clock, desc: "Released in the last 30 days" },
  { id: "genre" as RawgListType, label: "Browse by Genre", icon: Gamepad2, desc: "Explore games by genre" },
] as const;

const GENRES = Object.entries(EXPLORE_GENRES).map(([slug, label]) => ({ slug, label }));

function formatNumber(n: number): string {
  if (n >= 1000) return `${(n / 1000).toFixed(1)}K`;
  return String(n);
}

function GameCard({ game, rank, compact, recent, interest, priority = false, showRating = true }: { interest?: "toplay" | "added"; recent: boolean; game: RawgListGameItem; rank?: number; compact: boolean; priority?: boolean; showRating?: boolean }) {
  const evidence = showRating && game.metricSource === 'rawg'
    ? rawgRatingEvidence(game.rating, game.ratingsCount) : null;
  const destination = showRating ? catalogueGameHref(game) : upcomingGameHref(game);
  const timing = (game.releaseTiming ? `${game.earlyAccessLaunch ? 'Early Access starts · ' : game.earlyAccess && game.releaseTiming.precision !== 'tba' ? 'Full release · ' : ''}${formatReleaseTiming(game.releaseTiming)}`
              : game.tba ? 'TBA' : game.releaseWindow ?? (recent ? formatReleaseTiming(resolveReleaseTiming(game.released)) : game.released?.slice(0, 4))) || 'TBA';
  const score = game.metricSource === 'catalogue' && game.verdictScore
    ? Math.round(game.verdictScore) : null;
  const useAlternateCover = game.imageKind !== 'cover' && game.landscapeImageKind === 'cover' && Boolean(game.landscapeImage);
  const image = useAlternateCover ? game.landscapeImage : game.image ?? game.landscapeImage;
  const imageKind = useAlternateCover || !game.image ? game.landscapeImageKind : game.imageKind;
  const fallback = useAlternateCover ? game.image : game.landscapeImage;
  return (
    <article className="signal-card relative flex flex-col overflow-hidden rounded-2xl border border-border bg-surface hover:border-border-hover">
    <CatalogueCardDestination
      href={destination}
      prefetch={false}
      className={cn("group relative flex flex-1 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent", compact ? "items-center" : "flex-col")}
    >
      <div className={cn("relative", compact && "w-24 shrink-0 sm:w-20")}>
        <CatalogueCardArtwork image={image ?? fallback ?? null} imageKind={imageKind}
          alternate={image && fallback && fallback !== image ? fallback : undefined}
          layout="portrait" priority={priority}
          sizes={compact ? "112px" : "(max-width: 639px) 48vw, (max-width: 1023px) 33vw, (max-width: 1535px) 20vw, 280px"} />
        {!compact && score !== null && <span className="absolute right-2 top-2 rounded-lg bg-black/85 px-2 py-1 text-sm font-bold tabular-nums text-white" title="Verdict Score">
          <span className="sr-only">Verdict Score </span>{score}<span className="sr-only"> out of 100</span>
        </span>}
        {rank != null && <span className="absolute top-2 left-2 rounded-lg border border-white/10 bg-black/75 px-2 py-1 text-xs font-bold text-white">#{rank}</span>}
      </div>
      <div className={cn("flex min-w-0 flex-1 flex-col gap-1.5 p-2.5 sm:p-3", compact &&
        "sm:grid sm:grid-cols-[minmax(0,1fr)_auto_8rem] sm:items-center sm:gap-x-5 sm:px-5")}>
        <h3 className={cn("line-clamp-2 break-words text-sm font-semibold leading-5 text-foreground sm:text-base", !compact && "discovery-title")} title={game.name}>{game.name}</h3>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs leading-4">
          <p className="font-medium tabular-nums text-secondary">
            {timing}
          </p>
          {game.earlyAccess && <span className="rounded-md bg-accent/10 px-1.5 py-0.5 font-medium text-accent">Early Access</span>}
        </div>
        {compact && game.genres.length > 0 && <p className="truncate text-xs text-secondary">{game.genres.slice(0, 2).join(' · ')}</p>}
        <div className={cn("flex min-w-0 flex-wrap content-start items-center gap-x-2 gap-y-1 text-xs text-secondary", compact &&
          "sm:col-start-3 sm:row-start-1 sm:row-span-3 sm:flex-col-reverse sm:items-end sm:justify-center sm:tabular-nums")}>
          {game.metricSource === 'catalogue' && game.ratingsCount > 0 && <span title="Catalogue review count">{formatNumber(game.ratingsCount)} reviews</span>}
          {compact && score !== null && <span className="font-bold text-accent sm:text-lg" title="Verdict Score">{score} / 100</span>}
          {evidence && <>
            <span className="whitespace-nowrap font-semibold text-accent">RAWG {evidence.rating} / 5</span>
            <span className="whitespace-nowrap">{formatNumber(evidence.count)} {evidence.count === 1 ? 'rating' : 'ratings'}</span>
            {evidence.limited && <span className="text-xs font-medium text-secondary">Limited evidence</span>}
          </>}
        </div>
        <PlatformMarks platforms={game.platforms} limit={4} className={cn("text-secondary", compact ? "sm:col-start-2 sm:row-start-1 sm:row-span-3" : "mt-auto")} />
      </div>
      {!destination && <UpcomingPreview game={game} timing={timing} />}
    </CatalogueCardDestination>
    {!showRating && <RawgInterest primary={interest} added={game.added} toplay={game.toplay} className="border-t border-border px-2.5" />}
    </article>
  );
}


function readLayout() {
  try { return sessionStorage.getItem('verdict.browse.layout') === 'list'; }
  catch { return false; }
}
function subscribeLayout(refresh: () => void) {
  window.addEventListener('pageshow', refresh);
  return () => window.removeEventListener('pageshow', refresh);
}

function YearSelector({ years, year, currentYear, onChange }: {
  years: Promise<number[]>; year: number; currentYear: number; onChange: (value: string) => void;
}) {
  const available = use(years);
  const decades = new Map<number, number[]>();
  for (const value of available) {
    const decade = value - value % 10;
    if (!decades.has(decade)) decades.set(decade, []);
    decades.get(decade)!.push(value);
  }
  const option = (value: number) => <option key={value} value={value}>{value}{value === currentYear ? ' so far' : ''}</option>;
  return <select id="explore-year" className="vg-select text-sm font-medium" value={available.includes(year) ? year : ''}
    disabled={!available.length} onChange={event => onChange(event.target.value)}>
    {!available.includes(year) && <option value="" disabled>{available.length ? 'Choose a year' : 'Years unavailable'}</option>}
    {available.length < 15 ? available.map(option) : [...decades].map(([decade, values]) =>
      <optgroup key={decade} label={decade + 's'}>{values.map(option)}</optgroup>)}
  </select>;
}

export default function ExplorePage({ initialData, initialKey = '', years }: {
  initialData?: RawgListResponse; initialKey?: string; years?: Promise<number[]>;
}) {
  const [more, setMore] = useState(false);
  const initialLayout = useSyncExternalStore(subscribeLayout, readLayout, () => false);
  const [layout, setLayout] = useState<boolean>();
  const compact = layout ?? initialLayout;
  function setCompact(list: boolean) {
    setLayout(list);
    try { sessionStorage.setItem('verdict.browse.layout', list ? 'list' : 'grid'); }
    catch { /* Layout remains available for the current visit. */ }
  }
  const router = useRouter();
  const routeParams = useSearchParams();
  const [isPending, startTransition] = useTransition();
  const [optimisticSearch, setOptimisticSearch] = useOptimistic(routeParams.toString());
  const currentYear = new Date().getUTCFullYear();
  const params = new URLSearchParams(optimisticSearch);
  const filters = parseExploreFilters(key => params.get(key), currentYear);
  const { type: activeTab, page, genre: selectedGenre, year, sort, platform } = filters;
  function updateFilters(changes: Record<string, string | number>) {
    const next = new URLSearchParams(params.toString());
    next.delete('page');
    for (const [key, value] of Object.entries(changes)) {
      if (value === '' || (key === 'sort' && value === 'default' && activeTab !== 'all-time' && activeTab !== 'popular-in-year') || value === 1) next.delete(key); else next.set(key, String(value));
    }
    startTransition(() => {
      setOptimisticSearch(next.toString());
      router.push(`/explore${next.size ? `?${next}` : ''}`, { scroll: false });
    });
  }
  function resetFilters() {
    const reset = new URLSearchParams({ type: activeTab }).toString();
    startTransition(() => {
      setOptimisticSearch(reset);
      router.push('/explore?' + reset, { scroll: false });
    });
  }
  const queryKey = exploreFilterKey(filters);
  const wantsRawg = (activeTab === 'all-time' || activeTab === 'popular-in-year') && sort === 'default';

  const PAGE_SIZE = filters.pageSize;
  
  const result = useQuery({
    queryKey: ["rawg-list", queryKey],
    queryFn: () => getRawgList(activeTab, {
      page,
      pageSize: PAGE_SIZE,
      year: activeTab === "popular-in-year" ? year : undefined,
      genre: activeTab === "genre" ? selectedGenre : undefined,
      sort, platform,
    }),
    staleTime: 60 * 60_000,
    initialData: queryKey === initialKey ? initialData : undefined,
    retry: false,
    refetchOnWindowFocus: false,
    enabled: !isPending && !(queryKey === initialKey && initialData),
  });

  // Router responses may be newer than an existing client cache entry for the same sort.
  const data = queryKey === initialKey && initialData ? initialData : result.data;
  const sorts = visibleExploreSorts(activeTab, data);
  const selectedSort = sorts.find(option => option.value === sort);
  const offset = (page - 1) * PAGE_SIZE;
  const tabs = useRef<HTMLElement>(null);
  useEffect(() => {
    const nav = tabs.current;
    const active = nav?.querySelector<HTMLButtonElement>('[aria-pressed="true"]');
    if (!nav || !active || nav.scrollWidth <= nav.clientWidth) return;
    const left = active.getBoundingClientRect().left - nav.getBoundingClientRect().left;
    if (left < 0 || left + active.offsetWidth > nav.clientWidth) {
      nav.scrollLeft += left - (nav.clientWidth - active.offsetWidth) / 2;
    }
  }, [activeTab]);
  const handleTabChange = (tab: RawgListType) => {
    if (tab === activeTab) return;
    setMore(false);
    updateFilters({ type: tab, sort: '', genre: '', year: '' });
  };

  const yearContext = year === currentYear ? 'Year in progress'
    : year === currentYear - 1 ? 'Last completed year' : 'Completed year';
  const calendarPlatform = calendarPlatformOption(platform);
  const activeTabInfo = TABS.find((t) => t.id === activeTab);

  return (
    <div className="max-w-[1400px] mx-auto px-4 sm:px-6 py-4 sm:py-8 space-y-4 sm:space-y-6 overflow-x-clip">
      {/* Header */}
      <div>
        <h1 className="text-2xl sm:text-3xl font-bold text-foreground flex items-center gap-3">
          <Compass className="size-7 text-pink-500" aria-hidden="true" />
          <span className="bg-gradient-to-r from-pink-500 via-rose-400 to-amber-400 bg-clip-text text-transparent">Explore Games</span>
        </h1>
      </div>
      <nav ref={tabs} aria-label="Explore collections" className="flex gap-1 overflow-x-auto rounded-2xl border border-border bg-surface p-1 [scrollbar-width:thin]">
        {TABS.map((tab) => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              aria-pressed={isActive}
              onFocus={event => event.currentTarget.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' })}
              onClick={() => handleTabChange(tab.id)}
              className={cn(
                "flex min-h-11 flex-auto shrink-0 items-center justify-center gap-2 px-3 sm:px-4 rounded-xl text-sm font-medium motion-safe:transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent",
                isActive
                  ? "bg-accent text-accent-foreground"
                  : "text-secondary hover:bg-surface-2 hover:text-foreground"
              )}
            >
              <Icon className="size-4" aria-hidden="true" />
              {tab.label}
            </button>
          );
        })}
      </nav>

      {activeTab === 'recent' && (
        <nav aria-label="Launch calendar" className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-secondary">Calendar launches{calendarPlatform ? ' · ' + calendarPlatform.label : ''}</span>
          {([['This week','week'],['Last 30 days','last30']] as const).map(([label,range])=>(
            <Link key={range} prefetch={false} href={calendarDestination('', calendarPlatform?.value ?? 'All', false, range)}
              className="inline-flex min-h-10 items-center rounded-xl border border-border bg-surface px-3 font-medium text-foreground hover:text-accent">
              {label}
            </Link>
          ))}
        </nav>
      )}
      <div className="discovery-layout">
      <div className="min-w-0 space-y-2 lg:sticky lg:top-20 lg:max-h-[calc(100dvh-6rem)] lg:space-y-5 lg:overflow-y-auto lg:[scrollbar-width:thin] lg:[&_.discovery-sidebar]:static!">
      <DiscoverySidebar label="Explore filters" summary={[platform, activeTab === "genre" ? EXPLORE_GENRES[selectedGenre] : "", activeTab === 'popular-in-year' ? year : '', selectedSort?.label].filter(Boolean).join(" · ")}>
      <h2 className="hidden items-center gap-2 font-semibold lg:flex"><SlidersHorizontal size={16} aria-hidden="true" />Filters</h2>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-1">
        {activeTab === 'genre' && <div className="grid gap-2">
          <label htmlFor="explore-genre" className="text-xs text-secondary">Genre</label>
          <SortDropdown id="explore-genre" selected={selectedGenre} onChange={genre => updateFilters({ genre })}
            options={GENRES.map(({ slug, label }) => ({ value: slug, label }))} />
        </div>}
        {activeTab === 'popular-in-year' && <div className="grid gap-2">
          <label htmlFor="explore-year" className="text-xs text-secondary">Release year</label>
          <Suspense fallback={<span role="status" className="text-sm text-secondary">Loading years...</span>}>
            {years && <YearSelector years={years} year={year} currentYear={currentYear} onChange={year => updateFilters({ year })} />}
          </Suspense>
        </div>}
        <div className="grid gap-2"><label htmlFor="explore-platform" className="text-xs text-secondary">Platform</label><SortDropdown id="explore-platform" selected={platform} onChange={value => updateFilters({ platform: value })} options={['', ...EXPLORE_PLATFORMS].map(value => ({ label: value || 'All platforms', value }))} /></div>
        {activeTab !== 'all-time' && <div className="grid gap-2">
          <label htmlFor="explore-sort" className="text-xs text-secondary">Sort</label>
          <SortDropdown id="explore-sort" selected={selectedSort ? sort : ''} onChange={value => updateFilters({ sort: value })}
            options={selectedSort ? [...sorts] : [{ value: '', label: 'Choose order' }, ...sorts]} />
        </div>}
        <div className="grid gap-2">
          <label htmlFor="explore-size" className="text-xs text-secondary">Per page</label>
          <SortDropdown id="explore-size" selected={String(PAGE_SIZE)}
            options={EXPLORE_PAGE_SIZES.map(size => ({ value: String(size), label: String(size) }))}
            onChange={value => updateFilters({ pageSize: Number(value) === EXPLORE_PAGE_SIZE ? '' : value })} />
        </div>
        {params.size > 0 && <button className="h-11 px-3 text-sm text-accent underline" onClick={resetFilters}>Reset filters</button>}
      </div>
      </DiscoverySidebar>
      <button type="button" aria-expanded={more} aria-controls="explore-more" onClick={() => setMore(!more)}
        className="flex min-h-11 w-full items-center gap-2 rounded-xl border border-border bg-surface px-3 text-sm lg:hidden">
        <Compass size={16} aria-hidden="true" />More discovery<ChevronDown size={16} aria-hidden="true" className={cn('ml-auto', more && 'rotate-180')} />
      </button>
      <nav id="explore-more" aria-label="More discovery" className={cn('gap-4 rounded-xl bg-surface p-3 text-sm sm:grid-cols-3 lg:grid lg:grid-cols-1 lg:bg-transparent lg:p-0', more ? 'grid' : 'hidden')}>
        {discoveryGroups(filters, process.env.NEXT_PUBLIC_VERDICT_CHARTS === '1').map(group => {
          const Icon = group.title === 'Charts' ? ChartColumn : group.title === 'Steam activity' ? TrendingUp : Compass;
          return <div key={group.title}>
            <h2 className="mb-1 flex items-center gap-2 px-3 font-semibold"><Icon size={16} className="text-accent" aria-hidden="true" />{group.title}</h2>
            {group.links.map(({ label, href }) => (
              <Link key={href} href={href} prefetch={false}
                className="flex min-h-11 items-center rounded-lg pl-9 pr-2 text-secondary hover:bg-surface-2 hover:text-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent motion-safe:transition-colors">
                {label}
              </Link>
            ))}
          </div>;
        })}
      </nav>
      </div>
      <div className="min-w-0 space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
        <div className="min-w-0">
          <h2 className="text-lg font-bold text-foreground">{activeTab === 'popular-in-year' ? `Best of ${year}${year===currentYear?' so far':''}` : activeTab === 'all-time' ? (wantsRawg ? 'RAWG community ranking' : 'Verdict Top 250') : activeTabInfo?.label}</h2>
          <p className="max-w-3xl text-sm text-secondary leading-relaxed">{activeTab === 'popular-in-year'
            ? `${yearContext}. Releases from ${year}.`
            : activeTab === 'recent' && sort === 'popular' ? 'Released in the last 30 days, ordered by review volume.'
            : activeTab === 'best-of-year' && sort === 'default' && data?.interestMetrics?.additions ? 'RAWG library additions for upcoming games and Early Access titles awaiting full release.'
            : sort === 'want-to-play' ? 'RAWG users who marked each game as "Want to play". Only positive counts appear.'
            : activeTab === 'all-time' && !wantsRawg ? 'Global positions · At least 100 reviews' : activeTabInfo?.desc}</p>
        </div>
        {data && !isPending && (
          <div className="flex shrink-0 items-center justify-between gap-3"><span className="whitespace-nowrap text-xs text-secondary">
            {data.items.length > 0 && data.count > PAGE_SIZE && String(offset + 1) + '–' + (offset + data.items.length) + ' of '}{data.count.toLocaleString('en-US')} {data.count === 1 ? 'game' : 'games'}
          </span>
          <div role="group" aria-label="Results layout" className="flex rounded-xl border border-border">
            {([['Poster grid', LayoutGrid], ['Compact list', List]] as const).map(([label, Icon], i) =>
              <button key={label} type="button" aria-label={label} title={label} aria-pressed={compact === Boolean(i)}
                onClick={() => setCompact(Boolean(i))}
                className="grid size-11 place-items-center rounded-xl text-secondary aria-pressed:bg-surface-2 aria-pressed:text-accent focus-visible:outline-2 focus-visible:outline-accent">
                <Icon size={18} aria-hidden="true" />
              </button>)}
          </div></div>
        )}
      </div>
      {activeTab === 'all-time' && (
        <div role="group" aria-label="Discovery order" className="flex flex-wrap gap-2">
          {sorts.map(option => (
            <button key={option.value} type="button" aria-pressed={sort === option.value}
              onClick={() => { if (sort !== option.value) updateFilters({ sort: option.value }); }}
              className="min-h-11 rounded-xl border border-border px-3 text-sm font-medium text-secondary hover:text-foreground aria-pressed:border-accent/50 aria-pressed:bg-accent/10 aria-pressed:text-accent motion-safe:transition-colors">
              {option.label}
            </button>
          ))}
        </div>
      )}
      {(data?.notice || data?.degraded) && !isPending && <p role="status" className="text-sm text-secondary">{data.notice || (data.source === 'rawg' ? 'Showing saved RAWG rankings while we check for updates.' : activeTab === 'best-of-year' ? 'Showing saved upcoming games. Community counts are temporarily unavailable.' : 'Some catalogue data is temporarily unavailable.')}</p>}

      {(isPending || result.isLoading) && <p role="status" className="flex items-center gap-2 text-sm text-secondary"><span className="h-2 w-2 rounded-full bg-accent motion-safe:animate-pulse" aria-hidden="true" />Updating games…</p>}
      {/* Feedback belongs beside the results being replaced, not in a distant toast. */}
      <div aria-busy={isPending || result.isLoading} className={cn("grid gap-3 sm:gap-4", compact ? "grid-cols-1" : "discovery-grid grid-cols-2")}>
        {isPending || result.isLoading ? (
          <>{Array.from({ length: PAGE_SIZE }).map((_, i) => <CatalogueCardSkeleton key={i} compact={compact} />)}</>
        ) : result.isError && !data ? (
          <div className="col-span-full py-12 text-center space-y-3" role="alert">
            {wantsRawg ? <><p>RAWG community ranking is temporarily unavailable.</p>
              <button onClick={() => updateFilters({sort:'rating'})} className="mr-4 text-accent underline">View Verdict ranking</button></>
              : sort === 'want-to-play' ? <><p>Want-to-play counts are temporarily unavailable.</p>
              <button onClick={() => updateFilters({sort:'default'})} className="mr-4 text-accent underline">Show upcoming games</button></>
              : <p>The game catalogue is temporarily unavailable.</p>}
            <button onClick={() => result.refetch()} className="text-accent underline">Try again</button>
          </div>
        ) : data?.items.length === 0 ? (
          <div className="col-span-full py-16 text-center">
            <Gamepad2 className="w-12 h-12 text-tertiary mx-auto mb-3" />
            <p className="text-secondary">{page > 1 && data.count > 0 ? "You have reached the end of these results." : data.degraded ? "Results are unavailable for these filters right now." : "No games match these filters."}</p>
          </div>
        ) : (
          data?.items.map((game, i) => (
            <GameCard
              key={game.slug}
              game={game}
              compact={compact}
              rank={activeTab === "all-time" ? game.rank : undefined}
              priority={i === 0}
              recent={activeTab === 'recent'}
              interest={sort === 'want-to-play' ? 'toplay' : sort === 'default' ? 'added' : undefined}
              showRating={activeTab !== 'best-of-year'}
            />
          ))
        )}
      </div>

      {/* Pagination — Keep the page cap aligned with the API */}
      {data && !isPending && data.count > 0 && (
        <Pagination
          currentPage={page}
          totalPages={Math.min(Math.ceil(data.count / data.pageSize), EXPLORE_MAX_PAGE)}
          onPageChange={(p) => { updateFilters({ page: p }); window.scrollTo({ top: 0, behavior: preferredScrollBehavior() }); }}
        />
      )}

      {data && !isPending && <details className="text-xs text-secondary"><summary className="cursor-pointer py-2">How these games are ranked</summary><p className="max-w-3xl leading-relaxed">{data.definition}</p>{data.fetchedAt && <p className="mt-2">Updated <time dateTime={data.fetchedAt}>{new Date(data.fetchedAt).toISOString().slice(0, 10)} UTC</time></p>}</details>}

      </div>
      </div>
      {/* Attribution */}
      <p className="text-center text-[10px] text-tertiary pt-4">
        Game data from <a href="https://rawg.io" target="_blank" rel="noreferrer" className="underline">RAWG</a>, IGDB and Steam.
      </p>
    </div>
  );
}
