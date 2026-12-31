"use client";

import { observeUtcDay, utcDay } from '@/lib/utils/utc-day';
import { rawgRatingEvidence } from "@/lib/utils/preview-evidence";

import Link from 'next/link';
import { preferredScrollBehavior } from '@/lib/utils/motion';
import { Suspense, use, useEffect, useOptimistic, useState, useTransition, useSyncExternalStore } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useQuery } from "@tanstack/react-query";
import { getRawgList, type RawgListGameItem, type RawgListResponse } from "@/lib/api";
import DiscoverySidebar from "@/components/DiscoverySidebar";
import SortDropdown from '@/components/ui/SortDropdown';
import { calendarDestination } from "@/lib/utils/calendar-filters";
import { calendarPlatformOption, PlatformMarks } from "@/components/ui/PlatformIcon";
import UpcomingPreview from "@/components/UpcomingPreview";
import RawgInterest from "@/components/RawgInterest";
import CatalogueCardArtwork, { CatalogueCardSkeleton } from "@/components/CatalogueCardArtwork";
import { catalogueGameHref, cardPortraits, upcomingGameHref } from "@/lib/utils/artwork";
import CatalogueCardDestination from "@/components/CatalogueCardDestination";
import { EXPLORE_GENRES, EXPLORE_MAX_PAGE, EXPLORE_PAGE_SIZE, EXPLORE_PAGE_SIZES, EXPLORE_PLATFORMS, exploreFilterKey, visibleExploreSorts, parseExploreFilters } from "@/lib/utils/explore-filters";
import { ExploreHeader, ExploreSidebar } from './ExploreNavigation';
import { Gamepad2 } from "lucide-react";
import LayoutToggle from "@/components/ui/LayoutToggle";
import Pagination from "@/components/ui/Pagination";
import { cn, scoreColor } from "@/lib/utils";
import { formatReleaseTiming, resolveReleaseTiming } from '@/lib/utils/release-timing';

const GENRES = Object.entries(EXPLORE_GENRES).map(([slug, label]) => ({ slug, label }));

function formatNumber(n: number): string {
  if (n >= 1000) return `${(n / 1000).toFixed(1)}K`;
  return String(n);
}

function GameCard({ game, rank, wide, compact, recent, interest, priority = false, showRating = true }: { interest?: "toplay" | "added"; recent: boolean; game: RawgListGameItem; rank?: number; wide: boolean; compact: boolean; priority?: boolean; showRating?: boolean }) {
  const evidence = showRating && game.metricSource === 'rawg'
    ? rawgRatingEvidence(game.rating, game.ratingsCount) : null;
  const destination = showRating ? catalogueGameHref(game) : upcomingGameHref(game);
  const timing = (game.releaseTiming ? `${game.earlyAccessLaunch ? 'Early Access starts · ' : game.earlyAccess && game.releaseTiming.precision !== 'tba' ? 'Full release · ' : ''}${formatReleaseTiming(game.releaseTiming)}`
              : game.tba ? 'TBA' : recent ? formatReleaseTiming(resolveReleaseTiming(game.released)) : game.released?.slice(0, 4) || game.releaseWindow) || 'TBA';
  const score = game.metricSource === 'catalogue' && game.verdictScore
    ? Math.round(game.verdictScore) : null;
  const artwork = cardPortraits(game.image, game.alternateCover, game.landscapeImage);
  return (
    <article data-catalogue-card={game.slug} data-release={game.released ?? undefined} className="signal-card relative flex flex-col overflow-hidden rounded-2xl border border-border bg-surface hover:border-border-hover">
    <CatalogueCardDestination
      href={destination}
      prefetch={false}
      className={cn("group relative flex flex-1 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent", compact ? "items-center" : "flex-col")}
    >
      <div className={cn("relative", compact && (wide ? "w-24 shrink-0 sm:w-36" : "w-20 shrink-0"))}>
        <CatalogueCardArtwork wideArt={game.landscapeImage} {...artwork} title={game.name} layout="portrait" priority={priority}
          sizes={compact ? "144px" : wide ? "(max-width: 639px) 48vw, (max-width: 1023px) 33vw, 336px" : "(max-width: 639px) 48vw, (max-width: 1023px) 33vw, (max-width: 1535px) 20vw, 280px"} />
        {!destination && <span className="absolute bottom-1.5 right-1.5 rounded-md bg-black/85 px-1.5 py-0.5 text-xs font-medium text-white">Preview</span>}
        {rank != null && <span className="absolute top-2 left-2 rounded-lg border border-white/10 bg-black/75 px-2 py-1 text-xs font-bold text-white">#{rank}</span>}
      </div>
      <div className={cn("flex min-w-0 flex-1 flex-col gap-1.5 p-2.5 sm:p-3", compact &&
        "sm:grid sm:grid-cols-[minmax(0,1fr)_auto_8rem] sm:items-center sm:gap-x-5 sm:px-5")}>
        <h3 className={cn("[overflow-wrap:anywhere] text-sm font-semibold leading-5 text-foreground sm:text-base", !compact && "discovery-title")} title={game.name}>{game.name}</h3>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs leading-4">
          {!compact && score !== null && <span className={cn("score-stamp", scoreColor(score))} title="Verdict Score">
            <span className="sr-only">Verdict Score </span>{score}<span className="sr-only"> out of 100</span></span>}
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
  return <select id="explore-year" className="vg-select text-sm font-medium" value={year}
    disabled={!available.length} onChange={event => onChange(event.target.value)}>
    {!available.includes(year) && <option value={year} disabled>{year} · {available.length ? 'Selected' : 'Years unavailable'}</option>}
    {available.length < 15 ? available.map(option) : [...decades].map(([decade, values]) =>
      <optgroup key={decade} label={decade + 's'}>{values.map(option)}</optgroup>)}
  </select>;
}

export default function ExplorePage({ initialDay, initialData, initialKey = '', years }: {
  initialDay?: string; initialData?: RawgListResponse; initialKey?: string; years?: Promise<number[]>;
}) {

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
  // Match server markup during hydration before checking a restored page.
  const [day, setDay] = useState(() => initialDay ?? utcDay());
  const currentYear = Number(day.slice(0, 4));
  useEffect(() => observeUtcDay(day, next => {
    setDay(next);
    if (initialDay) startTransition(() => router.refresh());
  }), [initialDay, day, router]);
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
  // Only the desktop rail commits each choice immediately.
  const [draft, setDraft] = useState<Record<string, string> | null>(null);
  const pending = draft ? parseExploreFilters(key => draft[key] ?? params.get(key), currentYear) : filters;
  function choose(changes: Record<string, string>) {
    if (draft) setDraft({ ...draft, ...changes });
    else updateFilters(changes);
  }
  const defaults = { platform: '', genre: '', year: '', pageSize: '', sort: sort === 'confirmed' ? 'confirmed' : '' };
  const queryKey = exploreFilterKey(filters);
  const wantsRawg = (activeTab === 'all-time' || activeTab === 'popular-in-year') && sort === 'default';

  const PAGE_SIZE = filters.pageSize;
  
  const currentData = queryKey === initialKey && initialDay === day ? initialData : undefined;
  const result = useQuery({
    queryKey: ["rawg-list", queryKey, day],
    queryFn: () => getRawgList(activeTab, {
      page,
      pageSize: PAGE_SIZE,
      year: activeTab === "popular-in-year" ? year : undefined,
      genre: activeTab === "genre" ? selectedGenre : undefined,
      sort, platform,
    }),
    staleTime: 60 * 60_000,
    initialData: currentData,
    retry: false,
    refetchOnWindowFocus: false,
    enabled: !isPending && !currentData,
  });

  // Router responses may be newer than an existing client cache entry for the same sort.
  const data = currentData ?? result.data;
  const wide = activeTab === 'best-of-year';
  const sorts = visibleExploreSorts(activeTab, data)
    .filter(entry => entry.value !== 'confirmed' && entry.value !== 'with-early-access');
  const selectedSort = sorts.find(option => option.value === sort);
  const offset = (page - 1) * PAGE_SIZE;
  const calendarPlatform = calendarPlatformOption(platform);
  const savedUpcoming = wide && data?.source === 'catalogue';
  const confirmed = activeTab === 'best-of-year' && sort === 'confirmed';
  const earlyAccess = activeTab === 'best-of-year' && sort === 'with-early-access';
  const title = activeTab === 'popular-in-year' && sort !== 'rating' ? `Games released in ${year}`
    : activeTab === 'popular-in-year' ? `Best of ${year}${year === currentYear ? ' so far' : ''}`
    : activeTab === 'all-time' ? (wantsRawg ? 'All-Time Top 250' : 'Verdict Top 250')
    : activeTab === 'recent' ? sort === 'default' ? 'Hot New Releases' : 'New Releases' : confirmed ? 'Popular Coming Soon' : activeTab === 'genre' ? EXPLORE_GENRES[selectedGenre] + ' Games' : savedUpcoming ? 'Upcoming games' : 'Most Anticipated';
  const total = data && !isPending ? `${data.count.toLocaleString('en-US')} ${data.count === 1 ? 'game' : 'games'}` : undefined;
  const sortFilter = !confirmed && sort !== (activeTab==='popular-in-year'?'rating':'default');
  const filterCount = Number(sortFilter) + Number(Boolean(platform)) + Number(activeTab === 'genre' && params.has('genre')) + Number(activeTab === 'popular-in-year' && params.has('year')) + Number(PAGE_SIZE !== EXPLORE_PAGE_SIZE);
  const sortControl = (id: string, className?: string) => confirmed || earlyAccess
    ? <span id={id} className="flex-1 text-sm text-secondary">{data?.fallbackOrder === 'reviews' ? 'Review count' : 'Library additions'}</span>
    : <SortDropdown id={id} className={className} selected={selectedSort ? sort : ''}
    onChange={value => updateFilters({ sort: value })} options={selectedSort ? [...sorts] : [{ value: '', label: 'Choose order' }, ...sorts]} />;

  return (
    <div className="max-w-[1400px] mx-auto px-4 sm:px-6 py-2.5 sm:py-6 space-y-2.5 sm:space-y-4 overflow-x-clip">
      <ExploreHeader title={title} count={total}
        description={activeTab === 'popular-in-year' && sort === 'default' ? 'Released games in the selected year ranked by RAWG community ratings.'
          : data?.fallbackOrder === 'browse' ? 'Ordered by Browse relevance.'
          : savedUpcoming ? data.fallbackOrder === 'reviews' ? 'Ordered by review count.' : data.definition
          : confirmed ? 'Confirmed upcoming releases ranked by RAWG library additions.'
          : earlyAccess ? 'Upcoming and Early Access games by RAWG library additions.'
          : activeTab === 'best-of-year' && sort === 'want-to-play' ? 'Unreleased games by RAWG members who want to play.'
          : activeTab === 'best-of-year' && sort === 'default' ? 'Unreleased games with at least two RAWG library additions, most first.'
          : activeTab === 'recent' && sort === 'default' ? 'Releases from the last 12 weeks ranked by review count.'
          : activeTab === 'popular-in-year' && sort === 'rating' ? 'Ranked by confidence-weighted rating with at least 100 reviews.'
          : activeTab === 'all-time' ? wantsRawg ? 'Original RAWG positions, including gaps.' : 'Ranked by Verdict, independent of RAWG positions.'
          : sort === 'popular' || (activeTab === 'genre' && sort === 'default') ? 'Ordered by review count.' : selectedSort?.label}
        activeTab={activeTab} sort={sort} platform={platform} activeHref={params.size ? `/explore?${params}` : '/explore'} />
      <div className="discovery-layout explore-wide">
      <ExploreSidebar activeTab={activeTab} sort={sort} platform={platform} activeHref={params.size ? `/explore?${params}` : '/explore'} />
      <div className="explore-content min-w-0 space-y-5">
      <DiscoverySidebar label="Explore filters" count={filterCount} onClear={() => choose(defaults)}
        draft={{ begin: () => setDraft({}), cancel: () => setDraft(null), apply: () => {
          if (draft && Object.keys(draft).length) updateFilters(draft);
          setDraft(null);
        } }}
        chips={filterCount > 0 && <div className="flex flex-wrap gap-2" role="group" aria-label="Active filters">
          {Object.entries({ platform, sort: sortFilter && (earlyAccess ? 'Early Access' : selectedSort?.label), genre: activeTab === 'genre' && params.has('genre') && EXPLORE_GENRES[selectedGenre],
            year: activeTab === 'popular-in-year' && params.has('year') && year,
            pageSize: PAGE_SIZE !== EXPLORE_PAGE_SIZE && PAGE_SIZE + ' per page' }).map(([key, value]) => value &&
              <button key={key} type="button" aria-label={'Remove ' + value + ' filter'} onClick={() => updateFilters({ [key]: '' })}
                className="min-h-11 rounded-lg bg-accent/10 px-3 text-sm font-medium text-accent">{value} ×</button>)}
        </div>}
        desktopOnly={<>
          <h2 className="sr-only">Filters</h2>
          <div className="grid gap-2"><span className="text-xs text-secondary">{confirmed || earlyAccess ? "Order" : <label htmlFor="explore-sort">Sort</label>}</span>{sortControl('explore-sort')}</div>
          <LayoutToggle compact={compact} onChange={setCompact} />
      {activeTab === 'best-of-year' && !confirmed && (
        <label className="inline-flex min-h-11 cursor-pointer items-center gap-2 text-sm">
          <input type="checkbox" checked={earlyAccess}
            onChange={event => updateFilters({ sort: event.target.checked ? 'with-early-access' : 'default' })}
            role="switch" className="h-6 w-11 cursor-pointer appearance-none rounded-full border border-control-border bg-surface-2 p-0.5 before:block before:size-[18px] before:rounded-full before:bg-foreground checked:bg-accent checked:before:translate-x-5 checked:before:bg-accent-foreground focus-visible:outline-2 focus-visible:outline-accent" />
          Include Early Access
        </label>
      )}
        </>}
        toolbar={<>
          {!(confirmed || earlyAccess) && <label htmlFor="explore-sort-bar" className="sr-only">Sort</label>}
          <div className="min-w-0 flex-1">{sortControl('explore-sort-bar', 'w-full min-w-0!')}</div>
          <LayoutToggle compact={compact} onChange={setCompact} />
        </>}>
      <div className="grid gap-4 sm:grid-cols-2 lg:contents">
        {activeTab === 'genre' && <div className="grid gap-2">
          <label htmlFor="explore-genre" className="text-xs text-secondary">Genre</label>
          <SortDropdown id="explore-genre" selected={pending.genre} onChange={genre => choose({ genre })}
            options={GENRES.map(({ slug, label }) => ({ value: slug, label }))} />
        </div>}
        {activeTab === 'popular-in-year' && <div className="grid gap-2">
          <label htmlFor="explore-year" className="text-xs text-secondary">Release year</label>
          <Suspense fallback={<span role="status" className="text-sm text-secondary">Loading years...</span>}>
            {years && <YearSelector years={years} year={pending.year} currentYear={currentYear} onChange={year => choose({ year })} />}
          </Suspense>
        </div>}
        <div className="grid gap-2"><label htmlFor="explore-platform" className="text-xs text-secondary">Platform</label><SortDropdown id="explore-platform" selected={pending.platform} onChange={value => choose({ platform: value })} options={['', ...EXPLORE_PLATFORMS].map(value => ({ label: value || 'All platforms', value }))} /></div>
        <div className="grid gap-2">
          <label htmlFor="explore-size" className="text-xs text-secondary">Per page</label>
          <SortDropdown id="explore-size" selected={String(pending.pageSize)}
            options={EXPLORE_PAGE_SIZES.map(size => ({ value: String(size), label: String(size) }))}
            onChange={value => choose({ pageSize: Number(value) === EXPLORE_PAGE_SIZE ? '' : value })} />
        </div>
        {filterCount > 0 && <button type="button" className="hidden h-11 lg:block px-3 text-sm text-accent underline" onClick={() => choose(defaults)}>Clear all</button>}
      </div>
      </DiscoverySidebar>
      {activeTab === 'best-of-year' && !confirmed && (
        <label className="inline-flex lg:hidden min-h-11 cursor-pointer items-center gap-2 text-sm">
          <input type="checkbox" checked={earlyAccess}
            onChange={event => updateFilters({ sort: event.target.checked ? 'with-early-access' : 'default' })}
            role="switch" className="h-6 w-11 cursor-pointer appearance-none rounded-full border border-control-border bg-surface-2 p-0.5 before:block before:size-[18px] before:rounded-full before:bg-foreground checked:bg-accent checked:before:translate-x-5 checked:before:bg-accent-foreground focus-visible:outline-2 focus-visible:outline-accent" />
          Include Early Access
        </label>
      )}
      <div className="hidden items-center justify-between gap-4 lg:flex">
        <p className="text-sm tabular-nums text-secondary">{data && !isPending && data.items.length > 0 && data.count > PAGE_SIZE
          ? `${offset + 1}–${offset + data.items.length} of ${total}` : total}</p>

      </div>
      {(data?.notice || data?.degraded) && !isPending && <p role="status" className="text-sm text-secondary">{data.notice || (data.source === 'rawg' ? 'Showing saved RAWG rankings while we check for updates.' : activeTab === 'best-of-year' ? 'Showing saved games while RAWG interest counts are unavailable.' : 'Some catalogue data is temporarily unavailable.')}</p>}

      {(isPending || result.isLoading) && <p role="status" className="flex items-center gap-2 text-sm text-secondary"><span className="h-2 w-2 rounded-full bg-accent motion-safe:animate-pulse" aria-hidden="true" />Updating games…</p>}
      <h2 className="sr-only">Explore results</h2>
      {/* Feedback belongs beside the results being replaced, not in a distant toast. */}
      <div aria-busy={isPending || result.isLoading} className={cn("grid gap-3 sm:gap-4", compact ? "grid-cols-1" : wide ? "grid-cols-2 md:grid-cols-3 lg:grid-cols-5 xl:grid-cols-6" : "discovery-grid grid-cols-2")}>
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
              wide={wide}
              rank={activeTab === "all-time" ? game.rank : undefined}
              priority={i === 0}
              recent={activeTab === 'recent'}
              interest={sort === 'want-to-play' ? 'toplay' : sort === 'default' || confirmed || earlyAccess ? 'added' : undefined}
              showRating={activeTab !== 'best-of-year'}
            />
          ))
        )}
      </div>

      {/* Pagination — Keep the page cap aligned with the API */}
       {data && !isPending && data.count > 0 && page > Math.ceil(data.count / data.pageSize) &&
        <button type="button" className="min-h-11 rounded-xl border border-border px-4 text-sm text-accent"
          onClick={()=>updateFilters({page:Math.ceil(data.count/data.pageSize)})}>Go to last page</button>}
      {data && !isPending && data.count > 0 && page <= Math.ceil(data.count/data.pageSize) && (
        <Pagination
          currentPage={page}
          pageHref={next => {
            const query = new URLSearchParams(params);
            if (next > 1) query.set('page', String(next)); else query.delete('page');
            return query.size ? '/explore?' + query : '/explore';
          }}
          totalPages={Math.min(Math.ceil(data.count / data.pageSize), EXPLORE_MAX_PAGE)}
          onPageChange={(p) => { updateFilters({ page: p }); window.scrollTo({ top: 0, behavior: preferredScrollBehavior() }); }}
        />
      )}

      {data && !isPending && <details className="text-xs text-secondary"><summary className="cursor-pointer py-2">How this ranks</summary><p className="max-w-3xl leading-relaxed">{data.definition}</p>{data.fetchedAt && <p className="mt-2">Updated <time dateTime={data.fetchedAt}>{new Date(data.fetchedAt).toISOString().slice(0, 10)} UTC</time></p>}</details>}

      {activeTab === 'recent' && (
        <nav aria-label="Launch calendar" className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-secondary">In the calendar{calendarPlatform ? ' · ' + calendarPlatform.label : ''}</span>
          {([['This week','week'],['Last 30 days','last30']] as const).map(([label,range])=>(
            <Link key={range} prefetch={false} href={calendarDestination('', calendarPlatform?.value ?? 'All', false, range)}
              className="inline-flex min-h-11 items-center rounded-xl border border-border bg-surface px-3 font-medium text-foreground hover:text-accent">
              {label}
            </Link>
          ))}
        </nav>
      )}
      </div>
      </div>
      {/* Attribution */}
      <p className="text-center text-[10px] text-tertiary pt-4">
        Game data from <a href="https://rawg.io" target="_blank" rel="noreferrer" className="underline">RAWG</a>, IGDB and Steam.
      </p>
    </div>
  );
}
