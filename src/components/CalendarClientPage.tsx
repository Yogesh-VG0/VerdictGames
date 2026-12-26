"use client";

import Link from 'next/link';
import { loadReleaseWindow, releaseWindow, type ReleaseRange } from '@/lib/utils/release-window';
import { preferredScrollBehavior } from '@/lib/utils/motion';
import { useState, useMemo, useRef, useEffect, useCallback } from "react";
import { motion, AnimatePresence } from "framer-motion";
import CatalogueCardDestination from "@/components/CatalogueCardDestination";
import FadeInSection from "@/components/FadeInSection";
import SectionHeader from "@/components/SectionHeader";
import { artworkKind } from "@/lib/utils/artwork";
import { OrientedCardImage } from "@/components/CatalogueCardArtwork";
import PlatformIcon, {
  PlatformMarks,
  PLATFORM_FILTER_OPTIONS,
  getFilterPlatforms,
} from "@/components/ui/PlatformIcon";
import { getCalendarGames } from "@/lib/api";
import { observeUtcDay } from "@/lib/utils/utc-day";
import { buildCalendarMonthOptions, getCalendarSeoCopy, isValidCalendarMonthKey } from "@/lib/utils/gx-calendar";
import { type CalendarView, calendarView, calendarDestination, calendarFilters, getCalendarStatus, matchesCalendarEntry } from "@/lib/utils/calendar-filters";
import type { CalendarGame, CalendarMonthResponse, Platform } from "@/lib/types";
import { ChevronDown, ChevronLeft, ChevronRight, ArrowUpRight, CalendarDays, Gamepad2, CalendarX } from "lucide-react";

// Keep one frame across dates. A failed wide asset can fall back to the
// same game's portrait cover without cropping its title or stretching it.
function CalendarArtwork({ game }: { game: CalendarGame }) {
  const [failed, setFailed] = useState(false);
  const header = game.headerImage;
  const cover = game.coverImage;
  const primary = artworkKind(header) === "cover" && artworkKind(cover) === "artwork" ? cover : header || cover;
  const alternate = primary === header ? cover : header;
  const image = failed ? alternate : primary;
  return (
    <div className="relative aspect-video w-24 shrink-0 overflow-hidden rounded-lg bg-surface-2 sm:w-36"
      onErrorCapture={event => {
        if (!failed && alternate && alternate !== primary && event.target instanceof HTMLImageElement) setFailed(true);
      }}>
      {image ? (
        <OrientedCardImage key={image} layout="landscape" image={image} alt=""
          sizes="(max-width: 639px) 96px, 144px"
          fallbackClassName="bg-surface-2" />
      ) : (
        <div className="flex h-full w-full items-center justify-center text-tertiary">
          <Gamepad2 aria-hidden="true" className="h-5 w-5" />
        </div>
      )}
    </div>
  );
}

interface CalendarClientPageProps {
  range?: ReleaseRange;
  initialMonth: string;
  initialPlatform?: Platform | "All";
  initialFuture?: boolean;
  initialView?: CalendarView;
  initialMonthData: CalendarMonthResponse;
  today: string;
  currentMonth: string;
}

const calendarDayFormatter = new Intl.DateTimeFormat("en-US", {
  weekday: "long",
  month: "long",
  day: "numeric",
  timeZone: "UTC",
});

const calendarMetaFormatter = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});

function formatCalendarDay(date: string): string {
  return calendarDayFormatter.format(new Date(`${date}T00:00:00Z`));
}

function formatCalendarMetaDate(date: string): string {
  return calendarMetaFormatter.format(new Date(`${date}T00:00:00Z`));
}

function formatCalendarTagLabel(value: string): string {
  const normalized = value.trim();
  const upper = normalized.toUpperCase();

  switch (upper) {
    case "EARLY ACCESS":
      return "Early Access";
    case "PC":
    case "WINDOWS":
      return "PC";
    case "SWITCH":
      return "Switch";
    case "SWITCH 2":
      return "Switch 2";
    case "PLAYSTATION":
    case "PS5":
      return "PlayStation";
    case "XBOX":
      return "Xbox";
    case "ANDROID":
      return "Android";
    case "IOS":
      return "iOS";
    case "MAC":
    case "MACOS":
      return "Mac";
    case "LINUX":
      return "Linux";
    case "VR":
      return "VR";
    case "HOT":
      return "Hot";
    case "EVENT":
      return "Event";
    default:
      return normalized
        .toLowerCase()
        .replace(/\b\w/g, (char) => char.toUpperCase());
  }
}

function getCalendarLaunchLabel(game: CalendarGame): string | null {
  const originalDay = game.calendarOriginalReleaseDate?.slice(0, 10) ?? null;
  const entryDay = game.releaseDate?.slice(0, 10) ?? null;
  const platformLaunchTags = ["PC", "Switch", "Switch 2", "PlayStation", "Xbox", "Android", "iOS", "Mac", "Linux", "VR"];

  if (!originalDay || !entryDay || originalDay >= entryDay) {
    return null;
  }

  if (game.calendarEntryTag) {
    const formattedTag = formatCalendarTagLabel(game.calendarEntryTag);
    if (platformLaunchTags.includes(formattedTag)) {
      return `${formattedTag} Launch`;
    }

    return null;
  }

  const fallbackPlatform = game.calendarEntryPlatformNames?.[0] ?? game.calendarEntryPlatforms?.[0];
  if (fallbackPlatform) {
    return `${formatCalendarTagLabel(String(fallbackPlatform))} Launch`;
  }

  return "Platform Launch";
}

function getCalendarContextBadge(game: CalendarGame, status: string): { label: string; color: string | null } | null {
  const tag = game.calendarEntryTag?.trim().toLowerCase();
  if (tag === 'full release pending') return { label: 'Full release target', color: null };
  if ((status === 'Released' && tag === 'full release') ||
      (status === 'Early Access' && tag === 'early access launch')) return null;
  const launchLabel = getCalendarLaunchLabel(game);
  if (launchLabel) {
    return { label: launchLabel, color: game.calendarEntryTagColor ?? "#4d4dff" };
  }

  // The provider's generic tag does not establish the lifecycle of this
  // edition or the status of its later platform launch.
  if (game.calendarEntryTag && game.calendarEntryPlatforms?.includes(game.calendarEntryTag as Platform)) return null;
  if (game.calendarEntryTag && !/^early[\s_-]*access$/i.test(game.calendarEntryTag.trim())) {
    return {
      label: formatCalendarTagLabel(game.calendarEntryTag),
      color: game.calendarEntryTagColor ?? null,
    };
  }

  if (game.calendarIsHot) {
    return { label: "Hot", color: "#f10808" };
  }

  return null;
}

function getCalendarContextNote(game: CalendarGame): string | null {
  const originalDay = game.calendarOriginalReleaseDate?.slice(0, 10) ?? null;
  const entryDay = game.releaseDate?.slice(0, 10) ?? null;

  if (!originalDay || !entryDay || originalDay >= entryDay) {
    return null;
  }

  return `Originally released ${formatCalendarMetaDate(originalDay)}`;
}

function getCalendarExternalLabel(game: CalendarGame): string {
  const rawLabel = game.calendarCtaLabel?.trim();
  if (!rawLabel) {
    return "Store";
  }

  return rawLabel.toLowerCase() === "check" ? "Check Store" : rawLabel;
}

export default function CalendarClientPage({ initialMonth, initialMonthData, today: initialToday,
  range, initialView = 'All', initialPlatform = 'All', initialFuture = false }: CalendarClientPageProps) {

  const [today, setToday] = useState(initialToday);
  const span = range && releaseWindow(range, new Date(today));
  const currentMonth = today.slice(0, 7);
  const [selectedMonth, setSelectedMonth] = useState(initialMonth);
  const [monthData, setMonthData] = useState(initialMonthData);
  const [isMonthLoading, setIsMonthLoading] = useState(false);
  const [selectedPlatform, setSelectedPlatform] = useState<Platform | "All">(initialPlatform);
  const [view, setView] = useState<CalendarView>(initialView);
  const [future, setFuture] = useState(initialFuture);
  const [collapsedDays, setCollapsedDays] = useState<Set<string>>(new Set());
  const monthNavRef = useRef<HTMLDivElement>(null);
  const isDragging = useRef(false);
  const dragStartX = useRef(0);
  const scrollStartX = useRef(0);
  const hasDragged = useRef(false);
  const monthRequestId = useRef(0);
  const monthRequest = useRef<AbortController | null>(null);
  const currentMonthDate = useMemo(() => new Date(`${currentMonth}-01T00:00:00Z`), [currentMonth]);
  const [serverSnapshot, setServerSnapshot] = useState(initialMonthData);
  if (serverSnapshot !== initialMonthData) {
    setServerSnapshot(initialMonthData);
    setSelectedPlatform(initialPlatform);
    setFuture(initialFuture);
    setView(initialView);
    setSelectedMonth(initialMonth);
    setMonthData(initialMonthData);
    setIsMonthLoading(false);
    setCollapsedDays(new Set());
  }

  useEffect(() => {
    monthRequestId.current += 1;
    return () => monthRequest.current?.abort();
  }, [initialMonth, initialMonthData]);

  const handlePointerDown = useCallback((e: React.PointerEvent) => {
    const element = monthNavRef.current;
    if (!element) return;
    if ((e.target as HTMLElement).closest("button")) return;
    isDragging.current = true;
    hasDragged.current = false;
    dragStartX.current = e.clientX;
    scrollStartX.current = element.scrollLeft;
    element.setPointerCapture(e.pointerId);
    element.style.cursor = "grabbing";
    element.style.userSelect = "none";
  }, []);

  const handlePointerMove = useCallback((e: React.PointerEvent) => {
    if (!isDragging.current || !monthNavRef.current) return;
    const deltaX = e.clientX - dragStartX.current;
    if (Math.abs(deltaX) > 3) hasDragged.current = true;
    monthNavRef.current.scrollLeft = scrollStartX.current - deltaX;
  }, []);

  const handlePointerUp = useCallback((e: React.PointerEvent) => {
    if (!monthNavRef.current) return;
    isDragging.current = false;
    if (monthNavRef.current.hasPointerCapture(e.pointerId)) {
      monthNavRef.current.releasePointerCapture(e.pointerId);
    }
    monthNavRef.current.style.cursor = "grab";
    monthNavRef.current.style.userSelect = "";
    setTimeout(() => {
      hasDragged.current = false;
    }, 100);
  }, []);

  const monthOptions = useMemo(() => buildCalendarMonthOptions(selectedMonth, currentMonthDate), [currentMonthDate, selectedMonth]);

  useEffect(() => {
    const rail = monthNavRef.current;
    if (!rail) return;
    const center = (behavior: ScrollBehavior) => {
      const active = rail.querySelector("[data-active=true]");
      if (!active || !rail.clientWidth) return;
      const box = active.getBoundingClientRect();
      const left = rail.scrollLeft + box.left - rail.getBoundingClientRect().left
        + (box.width - rail.clientWidth) / 2;
      rail.scrollTo({ left, behavior });
    };
    center(preferredScrollBehavior());
    const observer = new ResizeObserver(() => center("instant"));
    observer.observe(rail);
    return () => observer.disconnect();
  }, [selectedMonth, currentMonth, range]);

  const byPlatform = useMemo(() => {
    const familyPlatforms = getFilterPlatforms(selectedPlatform);
    return monthData.items.filter(game => matchesCalendarEntry(game, familyPlatforms, future ? today : undefined));
  }, [monthData.items, selectedPlatform, today, future]);

  const monthIndex = monthOptions.findIndex(option=>option.key===selectedMonth);
  const groups = useMemo(()=>{
    const result: Record<'Confirmed'|'Unconfirmed'|'Scheduled', CalendarGame[]> =
      {Confirmed:[], Unconfirmed:[], Scheduled:[]};
    for (const game of byPlatform) {
      result[getCalendarStatus(game, today).group].push(game);
    }
    return result;
  },[byPlatform,today]);
  const games = view==='All' ? byPlatform : groups[view];
  const grouped = useMemo(() => {
    if (!games.length) return {} as Record<string, CalendarGame[]>;
    const map: Record<string, CalendarGame[]> = {};
    for (const game of games) {
      const timing = game.releaseTiming;
      const day = timing ? timing.precision === 'day' ? timing.value : "TBA" : game.releaseDate?.slice(0, 10) || "TBA";
      (map[day] ??= []).push(game);
    }
    return Object.fromEntries(Object.entries(map).sort(([left], [right]) => left.localeCompare(right)));
  }, [games]);

  const toggleDay = useCallback((day: string) => {
    setCollapsedDays((previous) => {
      const next = new Set(previous);
      if (next.has(day)) {
        next.delete(day);
      } else {
        next.add(day);
      }
      return next;
    });
  }, []);

  const loadMonth = useCallback(async (month: string, rolling?: {range: ReleaseRange; day: string}) => {
    const requestId = ++monthRequestId.current;
    monthRequest.current?.abort();
    const controller = new AbortController();
    monthRequest.current = controller;
    setIsMonthLoading(true);
    const fetchMonth = (key: string) => getCalendarGames(key, controller.signal);
    const data = await (rolling ? loadReleaseWindow(rolling.range, new Date(rolling.day), fetchMonth) : fetchMonth(month))
      .catch(() => ({ month, items: [], gxCount: 0, dbCount: 0, gxSource: 'empty' as const, unavailable: true }));

    if (monthRequestId.current !== requestId || controller.signal.aborted) {
      return;
    }

    setMonthData(data.month === month ? data : {
      month, items: [], gxCount: 0, dbCount: 0, gxSource: 'empty', unavailable: true,
    });
    setIsMonthLoading(false);
  }, []);

  // Follow the live month only on the implicit URL. Explicit history and
  // bookmarked months stay pinned, even if a tab slept through New Year.
  useEffect(() => observeUtcDay(today, day => {
    setToday(day);
    const requested = new URLSearchParams(window.location.search).get("month") ?? "";
    const pinned = !range && isValidCalendarMonthKey(requested);
    const next = pinned ? requested : day.slice(0, 7);
    // A future month can become current and a pinned current month can
    // become historical. Both need their final release evidence refreshed.
    if (range || next !== selectedMonth || next === day.slice(0, 7) || next === today.slice(0, 7)) {
      setSelectedMonth(next);
      setCollapsedDays(new Set());
      void loadMonth(next, range ? {range, day} : undefined);
    }
  }), [today, range, selectedMonth, loadMonth]);

  useEffect(() => {
    // Month controls use native history so Next does not rerun metadata.
    if (!range) document.title = getCalendarSeoCopy(selectedMonth).title + " | Verdict Games";
  }, [range, selectedMonth]);

  const handleMonthChange = useCallback((month: string) => {
    if (month === selectedMonth) {
      return;
    }

    hasDragged.current = false;
    setSelectedMonth(month);
    setCollapsedDays(new Set());
    setIsMonthLoading(true);
    const onwards = future && month >= currentMonth;
    setFuture(onwards);
    window.history.pushState(null, "", calendarDestination(month, selectedPlatform, onwards, undefined, view, true));
    void loadMonth(month);
  }, [loadMonth, selectedMonth, selectedPlatform, future, view, currentMonth]);

  function changeFilters(platform: Platform | 'All', upcoming: boolean, nextView = view) {
    if (selectedPlatform === platform && future === upcoming && view === nextView) return;
    setView(nextView);
    setSelectedPlatform(platform);
    setFuture(upcoming);
    setCollapsedDays(new Set());
    const month = upcoming && selectedMonth < currentMonth ? currentMonth : selectedMonth;
    if (month !== selectedMonth) {
      setSelectedMonth(month);
      void loadMonth(month);
    }
    const pinned = new URLSearchParams(window.location.search).get('month') === month;
    window.history.pushState(null, '', calendarDestination(month, platform, upcoming, range, nextView, pinned));
  }

  useEffect(() => {
    const restore = () => {
      if (window.location.pathname !== '/calendar') return;
      const params = new URLSearchParams(window.location.search);
      const state = calendarFilters(params);
      setView(calendarView(params.get("status")));
      setSelectedPlatform(state.platform);
      setFuture(state.future);
      setCollapsedDays(new Set());
      if (!range && selectedMonth !== state.month) {
        setSelectedMonth(state.month);
        void loadMonth(state.month);
      }
    };
    window.addEventListener('popstate', restore);
    return () => window.removeEventListener('popstate', restore);
  }, [loadMonth, selectedMonth, range]);

  return (
    <div className="max-w-[1080px] mx-auto px-4 py-3 sm:py-7 space-y-3 sm:space-y-5 page-enter overflow-x-hidden">
      <FadeInSection>
        <SectionHeader
          title="Release Calendar"
          icon={<CalendarDays className="w-5 h-5" />}
          gradient="linear-gradient(90deg, #f59e0b 0%, #f97316 25%, #ef4444 50%, #f97316 75%, #f59e0b 100%)"
          headingTag="h1"
          className="mb-0"
        />
      </FadeInSection>

      <div className="lg:sticky z-30 -mx-4 px-4 py-2 bg-background/80 backdrop-blur-xl border-b border-border" style={{ top: "var(--navbar-height, 56px)" }}>
        <nav aria-label="Calendar period" className="flex flex-wrap items-center gap-1 text-sm max-[360px]:text-xs max-[360px]:[&>*]:px-1">
          {([undefined, 'week', 'last30'] as const).map((period,i)=>(
            <Link prefetch={false} key={i} aria-current={range===period?'page':undefined}
              href={calendarDestination(currentMonth,selectedPlatform,period==='last30'?false:future,period,view)}
              className={`inline-flex min-h-11 items-center rounded-xl px-2 sm:px-3 font-medium ${range===period?'bg-accent/10 text-accent':'text-secondary hover:bg-surface hover:text-foreground'}`}>
              {['Monthly','This week','Last 30 days'][i]}
            </Link>
          ))}
          {!range && (selectedMonth !== currentMonth || !future) && (
            <button type="button" className="ml-auto min-h-10 rounded-xl px-3 font-medium text-accent hover:bg-accent/10"
              onClick={() => {
                if (selectedMonth !== currentMonth) {
                  setSelectedMonth(currentMonth);
                  void loadMonth(currentMonth);
                }
                setCollapsedDays(new Set());
                setFuture(true);
                window.history.pushState(null, '', calendarDestination(currentMonth, selectedPlatform, true, undefined, view));
              }}>Today</button>
          )}
        </nav>
        {span ? <p className="mt-2 text-xs text-secondary">{formatCalendarMetaDate(span.first)} to {formatCalendarMetaDate(span.last)} UTC &middot; Includes provisional and platform launches</p> : <div className="flex items-center gap-1">
          <button type="button" aria-label="Previous month" disabled={monthIndex<=0}
            onClick={()=>handleMonthChange(monthOptions[monthIndex-1].key)}
            className="size-11 shrink-0 rounded-xl border border-border text-xl disabled:opacity-30"><ChevronLeft aria-hidden="true" className="mx-auto size-5" /></button>
          <div ref={monthNavRef}
          role="group" aria-label="Choose release month"
          className="flex min-w-0 flex-1 snap-x snap-mandatory gap-1.5 overflow-x-auto py-1.5 scrollbar-hide cursor-grab"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onPointerLeave={handlePointerUp}
        >
          {monthOptions.map((monthOption) => {
            const isCurrent = monthOption.key === currentMonth;
            return (
              <button
                key={monthOption.key}
                type="button"
                aria-label={monthOption.label}
                data-active={monthOption.key === selectedMonth}
                aria-pressed={monthOption.key === selectedMonth}
                onFocus={event => event.currentTarget.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' })}
                onPointerDown={() => {
                  hasDragged.current = false;
                }}
                onClick={(e) => {
                  if (hasDragged.current) {
                    e.preventDefault();
                    return;
                  }
                  handleMonthChange(monthOption.key);
                }}
                className={`shrink-0 snap-center basis-[calc((100%-0.75rem)/3)] min-[480px]:basis-[calc((100%-1.5rem)/5)] lg:basis-[calc((100%-2.25rem)/7)] min-h-10 px-0.5 py-2 rounded-xl text-xs md:text-sm font-medium transition-colors relative focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent ${
                  monthOption.key === selectedMonth
                    ? "bg-accent text-accent-foreground shadow-lg shadow-accent/20"
                    : isCurrent
                      ? "bg-accent/10 border border-accent/30 text-accent"
                      : "bg-surface border border-border text-secondary hover:text-foreground hover:border-border-hover"
                }`}
              >
                <span className="hidden md:inline">{monthOption.label}</span>
                <span className="md:hidden">{monthOption.shortLabel}</span>
                {isCurrent && monthOption.key !== selectedMonth && (
                  <span className="absolute top-0.5 right-0.5 w-1.5 h-1.5 rounded-full bg-accent ring-2 ring-background" />
                )}
              </button>
            );
          })}
          </div>
          <button type="button" aria-label="Next month" disabled={monthIndex<0 || monthIndex>=monthOptions.length-1}
            onClick={()=>handleMonthChange(monthOptions[monthIndex+1].key)}
            className="size-11 shrink-0 rounded-xl border border-border text-xl disabled:opacity-30"><ChevronRight aria-hidden="true" className="mx-auto size-5" /></button>
        </div>}

        <div role="group" aria-label="Filter calendar by platform" className="mt-1 hidden flex-wrap gap-1 sm:grid sm:grid-cols-5 sm:gap-1.5 lg:flex">
          {PLATFORM_FILTER_OPTIONS.map((platformOption) => (
            <button
              key={platformOption.value}
              type="button"
              aria-pressed={platformOption.value === selectedPlatform}
              onClick={() => changeFilters(platformOption.value, future)}
              className={`inline-flex min-h-9 flex-auto items-center justify-center gap-1 rounded-lg px-2 py-1.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent ${
                platformOption.value === selectedPlatform
                  ? "bg-accent/15 text-accent border border-accent/30"
                  : "bg-surface-2 text-tertiary border border-transparent hover:text-secondary hover:border-border"
              }`}
            >
              {platformOption.value !== "All" && (
                <span aria-hidden="true" className="hidden size-3.5 shrink-0 items-center justify-center min-[360px]:flex">
                  <PlatformIcon platform={platformOption.value} size={14} />
                </span>
              )}
              {platformOption.label}
            </button>
          ))}
        </div>
        <div className="mt-1.5 flex flex-wrap items-center gap-x-2 text-sm text-secondary sm:mt-2 sm:gap-x-4">
          {/* Eleven platforms take three rows on a phone, so they share one here. */}
          <label className="min-w-0 flex-1 sm:hidden">
            <span className="sr-only">Platform</span>
            <select className="min-h-11 w-full rounded-lg border border-control-border bg-surface px-2 text-foreground" value={selectedPlatform}
              onChange={event => changeFilters(event.target.value as Platform | "All", future)}>
              {PLATFORM_FILTER_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.value === "All" ? "All platforms" : option.label}</option>)}
            </select>
          </label>
           {range!=='last30' && <label className="order-last inline-flex min-h-11 cursor-pointer items-center gap-2 sm:order-none">
            <input type="checkbox" checked={future} className="size-6 accent-accent"
              onChange={e => changeFilters(selectedPlatform, e.target.checked)} />
            Today onward (UTC)
          </label>}
          <label className="inline-flex min-w-0 flex-1 gap-2 items-center max-sm:grow-[1.15] sm:flex-none">
            <span className="sr-only">Filter by release evidence</span>
            <select className="min-h-11 w-full rounded-lg border border-control-border bg-surface px-2 text-foreground sm:min-h-10 sm:w-auto"
              value={view} onChange={e=>changeFilters(selectedPlatform, future, calendarView(e.target.value.toLowerCase()))}>
              <option value="All">All events ({byPlatform.length})</option>
              {(['Confirmed','Scheduled','Unconfirmed'] as const).map(key =>
                <option key={key} value={key}>{key === 'Scheduled' ? 'Upcoming' : key} ({groups[key].length})</option>)}
            </select>
          </label>
          {(view!=='All' || future || selectedPlatform !== 'All') && <button type="button" onClick={() => changeFilters('All', false, 'All')}
            className="min-h-11 text-accent underline underline-offset-4 max-sm:order-last max-sm:ml-auto">Clear filters</button>}
          <span role="status" className="ml-auto py-2 text-xs tabular-nums max-sm:basis-full">
            {isMonthLoading ? "Loading…" : monthData.unavailable && !games.length ? "Release data unavailable" : view === "All"
              ? `${groups.Confirmed.length} confirmed · ${groups.Scheduled.length} upcoming · ${groups.Unconfirmed.length} unconfirmed`
              : `${games.length} release${games.length !== 1 ? "s" : ""}`}
          </span>
        </div>
      </div>

      {!isMonthLoading && monthData.unavailable && games.length > 0 && (
        <p role="status" className="text-sm text-secondary">Some release sources are unavailable. Showing the dates we could load.</p>
      )}
      <AnimatePresence mode="wait">
        {isMonthLoading ? (
          <p key="month-loading" role="status" className="py-16 text-center text-secondary">Loading releases…</p>
        ) : games.length > 0 ? (
          <motion.div
            key={selectedMonth}
            initial={false}
            animate={{ opacity: 1, y: 0 }}
            exit={undefined}
            transition={{ duration: 0.3 }}
            className={`space-y-4 transition-opacity ${isMonthLoading ? "opacity-60" : ""}`}
          >
            {Object.entries(grouped).map(([date, dayGames]) => {
              const formatted = date === "TBA"
                  ? "Day to be announced"
                : formatCalendarDay(date);
              const isCollapsed = collapsedDays.has(date);
              const isToday = date === today;

              return (
                <FadeInSection key={date}>
                  <div className="overflow-hidden rounded-2xl border border-border bg-surface lg:grid lg:grid-cols-[12rem_minmax(0,1fr)]">
                    <button
                      onClick={() => toggleDay(date)}
                      aria-expanded={!isCollapsed}
                      aria-controls={`calendar-day-${date}`}
                      className={`w-full flex items-center gap-3 bg-accent/5 px-4 py-3 hover:bg-accent/10 transition-colors text-left focus-visible:-outline-offset-2 ${isCollapsed ? "lg:col-span-2" : "lg:items-start lg:border-r lg:border-border/50 lg:py-5"}`}
                    >
                      <div className={`w-2 h-2 rounded-full shrink-0 ${isCollapsed ? "" : "lg:mt-1.5"} ${isToday ? "bg-accent" : "bg-tertiary"}`} />
                      <span className="flex min-w-0 flex-1 items-center gap-3 lg:flex-col lg:items-start lg:gap-1">
                      <h3 className="text-sm font-bold text-foreground text-balance flex-1 lg:flex-none">
                        {formatted}
                        {isToday && <span className="ml-2 text-[10px] text-accent font-medium uppercase">Today</span>}
                      </h3>
                      <span className="text-xs text-tertiary tabular-nums">
                        {dayGames.length} game{dayGames.length !== 1 ? "s" : ""}
                      </span>
                      </span>
                      <motion.span animate={{ rotate: isCollapsed ? -90 : 0 }} className="text-tertiary">
                        <ChevronDown aria-hidden="true" className="size-4" />
                      </motion.span>
                    </button>

                    <div id={`calendar-day-${date}`} hidden={isCollapsed}>
                      {!isCollapsed && (
                        <motion.div
                          initial={false}
                          animate={undefined}
                          exit={undefined}
                          transition={{ duration: 0.2 }}
                          className="overflow-hidden"
                        >
                          <div className="divide-y divide-border">
                            {dayGames.map((game) => {
                              const status = getCalendarStatus(game, today);
                              const contextBadge = getCalendarContextBadge(game, status.label);
                              const contextNote = getCalendarContextNote(game);
                              const primaryHref = game.calendarHasDetailPage && game.slug ? `/game/${game.slug}` : game.calendarUrl;
                              const primaryIsExternal = !game.calendarHasDetailPage && Boolean(game.calendarUrl);
                              const externalHref = game.calendarHasDetailPage ? game.calendarUrl : null;
                              const rowClassName = "flex flex-wrap items-center gap-2 px-3 py-3.5 sm:flex-nowrap sm:gap-4 sm:px-4";
                              const mainContentClassName = `flex min-w-0 flex-1 items-start gap-3 sm:items-center sm:gap-4 ${primaryHref ? "group hover:bg-surface-2 transition-colors rounded-xl -m-2 p-2" : ""}`;

                              const rowContent = (
                                <>
                                  <CalendarArtwork key={JSON.stringify([game.headerImage, game.coverImage])} game={game} />

                                  <div className="flex-1 min-w-0 space-y-1.5">
                                    <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                                      <h4 className={`[overflow-wrap:anywhere] text-base font-semibold leading-snug text-foreground sm:text-base ${primaryHref ? "group-hover:text-accent transition-colors" : ""}`}>
                                        {game.title}
                                      </h4>
                                      {primaryIsExternal && <ArrowUpRight className="w-3.5 h-3.5 text-tertiary shrink-0" />}
                                      {status.label && <span className={`inline-flex text-xs font-medium px-2 py-1 rounded-lg ${status.className}`}>{status.label}</span>}
                                    </div>
                                    {(contextBadge || contextNote) && (
                                      <div className="flex items-center gap-2 flex-wrap">
                                        {contextBadge && (
                                          <span
                                            className="text-[10px] font-medium px-2 py-1 rounded-lg border bg-surface-2 text-secondary"
                                            style={{
                                              borderColor: contextBadge.color ?? undefined,
                                            }}
                                          >
                                            {contextBadge.label}
                                          </span>
                                        )}
                                        {contextNote && (
                                          <span className="text-[11px] text-secondary">
                                            {contextNote}
                                          </span>
                                        )}
                                      </div>
                                    )}

                                    <div className="flex items-center gap-2 flex-wrap">
                                      <PlatformMarks platforms={game.calendarEntryPlatforms ?? game.platforms} limit={4} size={12} />
                                      {game.genres.slice(0, 2).map((genre) => (
                                        <span key={genre} className="text-[10px] text-tertiary bg-surface-2 px-1.5 py-0.5 rounded">
                                          {genre}
                                        </span>
                                      ))}
                                    </div>
                                  </div>

                                  <div className="shrink-0 text-right">
                                    {status.group === "Confirmed" && game.score > 0 && !game.isProvisional && game.verdictLabel !== "COMING SOON" &&
                                      !(game.releaseDate && game.releaseDate.slice(0, 10) > today) ? (
                                      <div className="text-center">
                                        <p className={`text-lg font-bold tabular-nums ${
                                          game.score >= 80 ? "text-score-great" :
                                          game.score >= 65 ? "text-score-good" :
                                          game.score >= 45 ? "text-score-mixed" : "text-score-bad"
                                        }`}>
                                          {game.score}
                                        </p>
                                        <p className="text-[8px] text-tertiary uppercase">Verdict</p>
                                      </div>
                                    ) : null}
                                  </div>
                                </>
                              );

                              return (
                                <div key={game.id} className={rowClassName}>
                                  {primaryHref ? (
                                    <CatalogueCardDestination
                                      href={primaryHref}
                                      className={mainContentClassName}
                                    >
                                      {rowContent}
                                    </CatalogueCardDestination>
                                  ) : (
                                    <div className={mainContentClassName}>
                                      {rowContent}
                                    </div>
                                  )}

                                  {externalHref && (
                                    <a
                                      href={externalHref}
                                      target="_blank"
                                      rel="noreferrer"
                                      className="shrink-0 inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-[11px] font-medium text-secondary border border-border bg-surface-2 hover:text-accent hover:border-accent/30 hover:bg-accent/5 transition-colors"
                                    >
                                      {getCalendarExternalLabel(game)}
                                      <ArrowUpRight className="w-3.5 h-3.5" />
                                    </a>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        </motion.div>
                      )}
                    </div>
                  </div>
                </FadeInSection>
              );
            })}
          </motion.div>
        ) : (
          <motion.div
            key="empty"
            initial={false}
            animate={{ opacity: 1 }}
            exit={undefined}
            className={`text-center py-16 space-y-4 transition-opacity ${isMonthLoading ? "opacity-60" : ""}`}
          >
            <CalendarX className="w-10 h-10 text-accent mx-auto" />
            <p className="text-foreground font-semibold text-lg">{monthData.unavailable ? "Release calendar is temporarily unavailable" : view !== 'All' || future || selectedPlatform !== 'All' ? 'No releases match these filters' : "No releases found for this period"}</p>
            {monthData.unavailable && <button type="button" onClick={() => void loadMonth(selectedMonth, range ? { range, day: today } : undefined)}
              className="min-h-11 rounded-xl bg-accent px-4 text-sm font-medium text-accent-foreground">Retry calendar</button>}
            {!range && monthIndex >= 0 && monthIndex + 1 < monthOptions.length && (
              <button type="button" onClick={() => handleMonthChange(monthOptions[monthIndex + 1].key)}
                className="min-h-11 rounded-xl px-4 text-sm font-medium text-accent hover:bg-accent/10">
                See {monthOptions[monthIndex + 1].label} <ChevronRight aria-hidden="true" className="inline size-4" />
              </button>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
