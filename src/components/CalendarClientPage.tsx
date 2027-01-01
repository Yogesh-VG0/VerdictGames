"use client";

import Link from 'next/link';
import { loadReleaseWindow, releaseWindow, type ReleaseRange } from '@/lib/utils/release-window';
import { preferredScrollBehavior } from '@/lib/utils/motion';
import { useState, useMemo, useRef, useEffect, useCallback } from "react";
import CatalogueCardDestination from "@/components/CatalogueCardDestination";
import { CalendarPreview, EventCards, EventRows, countLabel, type CalendarPreviewData } from './CalendarPreview';
import LayoutToggle from '@/components/ui/LayoutToggle';
import RowEnd from './RowEnd';
import type { Showcase } from '@/app/events/Showcases';
import { OrientedCardImage } from "@/components/CatalogueCardArtwork";
import PlatformIcon, {
  PlatformMarks,
  PLATFORM_FILTER_OPTIONS,
  getFilterPlatforms,
} from "@/components/ui/PlatformIcon";
import { getCalendarGames } from "@/lib/api";
import { observeUtcDay } from "@/lib/utils/utc-day";
import { syncCalendarMetadata } from "@/lib/utils/calendar-metadata";
import { buildCalendarMonthOptions, isValidCalendarMonthKey } from "@/lib/utils/gx-calendar";
import { type CalendarView, calendarView, calendarDestination, calendarFilters, getCalendarStatus, matchesCalendarEntry } from "@/lib/utils/calendar-filters";
import { type EventSelection, type EventKind, eventKind, eventKinds, eventSelection, isNotableRelease } from "@/lib/utils/calendar-filters";
import type { CalendarGame, CalendarMonthResponse, Platform } from "@/lib/types";
import { ChevronDown, ChevronLeft, ChevronRight, SlidersHorizontal, CalendarX } from "lucide-react";

// Keep one frame across dates. A failed wide asset can fall back to the
// same game's portrait cover without cropping its title or stretching it.
function CalendarArtwork({ game, priority }: { game: CalendarGame; priority: boolean }) {
  return (
    <div className="catalogue-poster-frame relative w-16 shrink-0 self-start overflow-hidden rounded-lg bg-surface-2 sm:w-20">
      <OrientedCardImage priority={priority} layout="portrait" image={game.coverImage ?? null} wideArt={game.headerImage || game.coverImage}
        title={game.title} alternate={game.headerImage ?? undefined} sizes="(max-width: 639px) 64px, 80px" />
    </div>
  );
}

import CatalogueCardArtwork from '@/components/CatalogueCardArtwork';
interface CalendarClientPageProps {
  showcases?:Showcase[]; releasesOnly?:boolean;
  weekly?: Array<{slug:string;day:string;name:string;platforms:string[];cover:string;interest:number}>;
  range?: ReleaseRange;
  serverFacet?: boolean;
  initialMonth: string;
  initialPlatform?: Platform | "All";
  initialFuture?: boolean;
  initialView?: CalendarView;
  initialSelection?: EventSelection;
  initialMonthData: CalendarMonthResponse;
  today: string;
  currentMonth: string;
  now?: number;
  /** Start with the dated list instead of posters. */
  initialList?: boolean;
}

const weekdayFormatter = new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: 'UTC' });
const weekday = (day: string) => weekdayFormatter.format(new Date(day + 'T00:00:00Z'));
const entryDay = (game: CalendarGame) => game.releaseTiming
  ? game.releaseTiming.precision === 'day' ? game.releaseTiming.value : 'TBA' : game.releaseDate?.slice(0, 10) || 'TBA';

/** How busy each day is, and a shortcut to it. */
function DayStrip({ days, counts, events, today, selected, choose }: {
  days: string[]; counts: Map<string, number>; events: ReadonlyMap<string, unknown[]>; today: string; selected: string | null; choose: (day: string | null) => void;
}) {
  const strip = useRef<HTMLDivElement>(null);
  // Open a phone at the next day with something on it, not at an empty week.
  const busy = (day: string) => counts.has(day) || events.has(day);
  const focus = days.find(day => day >= today && busy(day)) ?? days.find(busy) ?? days[0];
  useEffect(() => {
    const element = strip.current;
    const target = element?.querySelector<HTMLElement>(`[data-day="${focus}"]`);
    if (element && target) element.scrollLeft = target.offsetLeft - element.clientWidth / 2 + target.offsetWidth / 2;
  }, [focus]);
  return <div ref={strip} role="group" aria-label="Choose a day" className="vg-day-strip relative scrollbar-hide" style={{ '--days': days.length } as React.CSSProperties}>
    {days.map(day => {
      const count = counts.get(day) ?? 0;
      const shows = events.get(day)?.length ?? 0;
      return <button key={day} type="button" data-day={day} disabled={!count && !shows} aria-pressed={selected === day}
        aria-current={day === today ? 'date' : undefined}
        aria-label={formatCalendarDay(day) + ', ' + ([count && countLabel(count, 'release'), shows && countLabel(shows, 'event')].filter(Boolean).join(', ') || 'nothing listed')}
        onClick={() => choose(selected === day ? null : day)}>
        <span>{weekday(day)}</span><strong>{Number(day.slice(-2))}</strong>
        <small>{count || (shows ? '★' : '')}</small>
      </button>;
    })}
  </div>;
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
  if (tag === 'full release pending' || tag === 'full release' && status !== 'Released') return { label: 'Full release target', color: null };
  if (tag === 'early access launch' && status !== 'Early Access') return { label: 'Early Access target', color: null };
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

  return `Original date · ${formatCalendarMetaDate(originalDay)}`;
}

function getCalendarExternalLabel(game: CalendarGame): string {
  const rawLabel = game.calendarCtaLabel?.trim();
  if (!rawLabel) {
    return "Store";
  }

  if (game.calendarUrl?.startsWith('https://store.steampowered.com/app/')) return 'Steam';
  if (game.calendarUrl?.startsWith('https://www.nintendo.com/en-gb/')) return 'Nintendo UK';
  return rawLabel.toLowerCase() === "check" ? "Check Store" : rawLabel;
}

/** A release as a poster with its date, in the same frame as every game card. */
function CalendarCard({ game, today, priority, open }: {
  game: CalendarGame; today: string; priority: boolean; open: (data: CalendarPreviewData) => void;
}) {
  const day = entryDay(game);
  const status = getCalendarStatus(game, today);
  const badge = getCalendarContextBadge(game, status.label)?.label ?? (['Upcoming', 'Released'].includes(status.label ?? '') ? null : status.label);
  const platforms = game.calendarEntryPlatforms ?? game.platforms;
  const scored = status.group === 'Confirmed' && game.score > 0 && !game.isProvisional && game.verdictLabel !== 'COMING SOON';
  const href = game.calendarHasDetailPage && game.slug ? '/game/' + game.slug : null;
  const className = 'group flex h-full w-full flex-col overflow-hidden rounded-2xl border border-border bg-surface text-left hover:border-border-hover focus-visible:outline-2 focus-visible:outline-accent';
  const content = <>
    <span className="catalogue-poster-frame relative block w-full overflow-hidden bg-surface-2">
      <OrientedCardImage priority={priority} layout="portrait" image={game.coverImage ?? null} wideArt={game.headerImage || game.coverImage}
        title={game.title} alternate={game.headerImage ?? undefined} sizes="(max-width: 639px) 46vw, (max-width: 1023px) 31vw, 220px" />
      <span className={'absolute left-2 top-2 grid min-w-11 justify-items-center rounded-lg px-2 py-1 leading-none shadow-lg ' + (day === today ? 'bg-accent text-accent-foreground' : 'bg-black/80 text-white')}>
        {day === 'TBA' ? <span className="py-1 text-xs font-bold">TBA</span> : <time dateTime={day}>
          <span className="block text-center text-[11px] font-semibold uppercase">{day === today ? 'Today' : weekday(day)}</span>
          <span className="mt-0.5 block text-center text-lg font-bold tabular-nums">{Number(day.slice(-2))}</span></time>}
      </span>
    </span>
    <span className="flex flex-1 flex-col gap-2 p-3">
      <span role="heading" aria-level={3} className="line-clamp-2 min-h-[2.5rem] text-sm font-semibold leading-5 [overflow-wrap:anywhere] group-hover:text-accent sm:text-base sm:leading-5">{game.title}</span>
      <span className="flex min-h-6 flex-wrap items-center gap-2 text-xs text-secondary">
        {scored && <span className={'rounded-md bg-surface-2 px-1.5 py-0.5 font-bold tabular-nums ' + (game.score >= 80 ? 'text-score-great' : game.score >= 65 ? 'text-score-good' : game.score >= 45 ? 'text-score-mixed' : 'text-score-bad')}>{game.score}</span>}
        {badge ? <span className="rounded-md bg-accent/10 px-1.5 py-0.5 font-medium text-accent">{badge}</span> : <span className="truncate">{game.genres[0]}</span>}
      </span>
      <span className="mt-auto"><PlatformMarks platforms={platforms} limit={4} size={13} /></span>
    </span>
  </>;
  return <li className="min-w-0">{href ? <CatalogueCardDestination href={href} className={className}>{content}</CatalogueCardDestination>
    : <button type="button" aria-haspopup="dialog" className={className}
      onClick={() => open({ title: game.title, date: day === 'TBA' ? 'Date to be announced' : formatCalendarMetaDate(day), image: game.coverImage || game.headerImage, platforms, url: game.calendarUrl })}>{content}</button>}</li>;
}

const allEvents: EventSelection = { notable: false, kind: 'all' };
const pageSize = 36;

export default function CalendarClientPage({ initialMonth, initialMonthData, today: initialToday,
  now = 0, initialList = false, range, releasesOnly, showcases = [], weekly = [], serverFacet = false, initialSelection = allEvents, initialView = 'All', initialPlatform = 'All', initialFuture = false }: CalendarClientPageProps) {

  const [today, setToday] = useState(initialToday);
  const span = range && releaseWindow(range, new Date(today));
  const currentMonth = today.slice(0, 7);
  const [selectedMonth, setSelectedMonth] = useState(initialMonth);
  const [monthData, setMonthData] = useState(initialMonthData);
  const [isMonthLoading, setIsMonthLoading] = useState(false);
  const [selectedPlatform, setSelectedPlatform] = useState<Platform | "All">(initialPlatform);
  const [preview,openPreview]=useState<CalendarPreviewData|null>(null);
  const destination=useCallback((...args:Parameters<typeof calendarDestination>)=>{
    const url=calendarDestination(...args);
    return releasesOnly ? url+(url.includes('?')?'&':'?')+'view=releases' : url;
  },[releasesOnly]);
  const [view, setView] = useState<CalendarView>(initialView);
  const [future, setFuture] = useState(initialFuture);
  const [selection, setSelection] = useState(initialSelection);
  const [list, setList] = useState(initialList);
  const [chosenDay, chooseDay] = useState<string | null>(null);
  const [moreFilters, setMoreFilters] = useState(false);
  const extraCount = Number(view !== "All") + Number(selection.kind !== "all") + Number(future);
  const [visible, setVisible] = useState(pageSize);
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
    setSelection(initialSelection);
    setVisible(pageSize);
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

  const eligible = useMemo(() => {
    const familyPlatforms = getFilterPlatforms(selectedPlatform);
    return monthData.items.filter(game => matchesCalendarEntry(game, familyPlatforms, future ? today : undefined)
      && (!future || game.releaseStatus !== 'delayed'));
  }, [monthData.items, selectedPlatform, today, future]);
  const notable = useMemo(() => eligible.filter(isNotableRelease), [eligible]);
  const byPlatform = useMemo(() => (selection.notable && (!range || notable.length) ? notable : eligible)
    .filter(game => selection.kind === 'all' || eventKind(game) === selection.kind), [eligible, notable, selection, range]);
  const showSupplement = !!span && range === 'week' && selectedPlatform === 'All' && view === 'All' && selection.kind === 'all' && !monthData.items.length;
  const thisWeek = showSupplement && span ? weekly.filter(x=>x.day>=span.first && x.day<=span.last && (!future || x.day>=today)) : [];
  const alternative = thisWeek.length ? thisWeek : showSupplement && span ? weekly.filter(x=>x.day>span.last) : [];
  const highlights = [...alternative].sort((a,b)=>b.interest-a.interest||a.day.localeCompare(b.day));
  const filtered = selection.notable || selection.kind !== 'all' || view !== 'All' || future || selectedPlatform !== 'All';

  const monthIndex = monthOptions.findIndex(option=>option.key===selectedMonth);
  const groups = useMemo(()=>{
    const result: Record<'Confirmed'|'Unconfirmed'|'Scheduled', CalendarGame[]> =
      {Confirmed:[], Unconfirmed:[], Scheduled:[]};
    for (const game of byPlatform) {
      result[getCalendarStatus(game, today).group].push(game);
    }
    return result;
  },[byPlatform,today]);
  const games = useMemo(() => {
    const entries = view === 'All' ? byPlatform.filter(game=>!groups.Unconfirmed.includes(game)) : groups[view];
    // Keep the date headings chronological, including across page boundaries.
    return range && !selection.notable ? [...entries].sort((a, b) =>
      (a.releaseDate || 'TBA').slice(0, 10).localeCompare((b.releaseDate || 'TBA').slice(0, 10))
      || Number(isNotableRelease(b)) - Number(isNotableRelease(a))) : entries;
  }, [byPlatform, groups, range, selection.notable, view]);
  const showDays = new Map<string,typeof showcases>();
  if(selectedPlatform==='All'&&view==='All'&&selection.kind==='all')for(const item of showcases){
    const date=new Date(item.start).toISOString().slice(0,10);
    if(future&&date<today)continue;
    if(span ? date<span.first||date>span.last : date.slice(0,7)!==selectedMonth)continue;
    showDays.set(date,[...(showDays.get(date)??[]),item]);
  }
  const perDay = useMemo(() => {
    const counts = new Map<string, number>();
    for (const game of games) counts.set(entryDay(game), (counts.get(entryDay(game)) ?? 0) + 1);
    counts.delete('TBA');
    return counts;
  }, [games]);
  const stripDays: string[] = [];
  const firstDay = span ? span.first : selectedMonth + '-01';
  for (let time = Date.parse(firstDay + 'T00:00:00Z'); stripDays.length < 31; time += 86_400_000) {
    const day = new Date(time).toISOString().slice(0, 10);
    if (span ? day > span.last : day.slice(0, 7) !== selectedMonth) break;
    stripDays.push(day);
  }
  // A filter or month change can remove the chosen day. Ignore it then.
  const day = chosenDay && stripDays.includes(chosenDay) && (perDay.has(chosenDay) || showDays.has(chosenDay)) ? chosenDay : null;
  const shown = useMemo(() => day ? games.filter(game => entryDay(game) === day) : games.slice(0, visible), [games, visible, day]);
  const posters = useMemo(() => [...shown].sort((a, b) => entryDay(a).localeCompare(entryDay(b))), [shown]);
  const shownEvents = [...showDays].filter(([date]) => !day || date === day).flatMap(([, items]) => items);
  const grouped = useMemo(() => {
    const map: Record<string, CalendarGame[]> = {};
    for (const game of shown) (map[entryDay(game)] ??= []).push(game);
    return Object.fromEntries(Object.entries(map).sort(([left], [right]) => left.localeCompare(right)));
  }, [shown]);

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
    setVisible(pageSize);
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

  // Native history avoids another server render on every filter change.
  useEffect(() => {
    if (!range) return syncCalendarMetadata(document, selectedMonth, serverFacet);
  }, [range, selectedMonth, selectedPlatform, future, view, selection, serverFacet]);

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
    window.history.pushState(null, "", destination(month, selectedPlatform, onwards, undefined, view, true, selection));
    void loadMonth(month);
  }, [loadMonth, selectedMonth, selectedPlatform, future, view, currentMonth, selection,destination]);

  function changeFilters(platform: Platform | 'All', upcoming: boolean, nextView = view, nextSelection = selection) {
    if (selectedPlatform === platform && future === upcoming && view === nextView && nextSelection === selection) return;
    setSelection(nextSelection);
    setVisible(pageSize);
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
    window.history.pushState(null, '', destination(month, platform, upcoming, range, nextView, pinned, nextSelection));
  }

  useEffect(() => {
    const restore = () => {
      if (window.location.pathname !== '/calendar') return;
      const params = new URLSearchParams(window.location.search);
      const state = calendarFilters(params);
      setView(calendarView(params.get("status")));
      setSelection(eventSelection(params));
      setVisible(pageSize);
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
    <div className="max-w-[1400px] mx-auto px-4 lg:px-6 pb-7 space-y-3 sm:space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        {preview && <CalendarPreview data={preview} close={()=>openPreview(null)}/>}
        <div className="flex flex-wrap items-baseline gap-x-3">
          <h2 className="text-lg font-semibold tracking-tight">{span ? (range === 'week' ? 'This week' : 'Last 30 days') : monthOptions[monthIndex]?.label}</h2>
          <span role="status" className="text-sm text-secondary tabular-nums">
            {isMonthLoading ? "Loading…" : !games.length && alternative.length ? (selection.notable ? Math.min(alternative.length,12) : alternative.length) + " IGDB releases"
              : countLabel(games.length,"release")+(showDays.size>0 ? " · "+countLabel([...showDays.values()].flat().length,"event") : "")}
          </span>
        </div>
        <nav aria-label="Calendar period" className="flex flex-wrap items-center gap-1 text-sm max-[416px]:text-xs max-[416px]:[&>*]:px-1 max-[416px]:gap-0.5">
          {([undefined, 'week', 'last30'] as const).map((period,i)=>(
            <Link prefetch={false} key={i} aria-current={range===period?'page':undefined}
              href={destination(currentMonth,selectedPlatform,period==='last30'?false:future,period,view,false,period !== range ? { ...selection, notable: Boolean(period) } : selection)}
              className={`inline-flex min-h-11 items-center rounded-xl px-2 sm:px-3 font-medium ${range===period?'bg-accent/10 text-accent':'text-secondary hover:bg-surface hover:text-foreground'}`}>
              {['Monthly','This week','Last 30 days'][i]}
            </Link>
          ))}
          {!range && selectedMonth !== currentMonth && (
            <button type="button" className="ml-auto min-h-11 rounded-xl px-3 font-medium text-accent hover:bg-accent/10"
              onClick={() => {
                if (selectedMonth !== currentMonth) {
                  setSelectedMonth(currentMonth);
                  void loadMonth(currentMonth);
                }
                setCollapsedDays(new Set());
                setFuture(false);
                window.history.pushState(null, '', destination(currentMonth, selectedPlatform, false, undefined, view, false, selection));
              }}>This month</button>
          )}
        </nav>
      </div>
      <div className="space-y-1 border-y border-border py-2">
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
                    ? "bg-accent text-accent-foreground font-semibold"
                    : isCurrent
                      ? "bg-accent/10 border border-accent/30 text-accent"
                      : "text-secondary hover:bg-surface-2 hover:text-foreground"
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

        <div role="group" aria-label="Filter calendar by platform" className="hidden flex-wrap gap-1 lg:flex">
          {PLATFORM_FILTER_OPTIONS.map((platformOption) => (
            <button
              key={platformOption.value}
              type="button"
              aria-pressed={platformOption.value === selectedPlatform}
              onClick={() => changeFilters(platformOption.value, future)}
              className={`inline-flex min-h-9 flex-auto items-center justify-center gap-1 rounded-lg px-2 py-1.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent ${
                platformOption.value === selectedPlatform
                  ? "bg-accent/15 text-accent border border-accent/30"
                  : "text-secondary border border-transparent hover:text-foreground hover:bg-surface-2"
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
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <div role="group" aria-label="Release highlights" className="inline-flex w-full items-center gap-2 sm:w-auto">
          {(range ? [true, false] : [false, true]).map(highlights =>
            <button type="button" key={String(highlights)}
              className={`min-h-11 flex-1 whitespace-nowrap border-b-2 px-1 text-sm font-semibold sm:px-2 ${highlights === selection.notable ? 'border-accent text-accent' : 'border-transparent text-secondary hover:text-foreground'}`}
              aria-pressed={highlights === selection.notable}
              onClick={() => changeFilters(selectedPlatform, future, view, {...selection, notable: highlights})}>
              {highlights ? 'Notable releases' : range ? 'Show all' : 'All releases'}
              {!isMonthLoading && <span className="ml-1 tabular-nums">{alternative.length ? (highlights ? Math.min(12, alternative.length) : alternative.length) : highlights ? notable.length : eligible.length}</span>}
            </button>)}
        </div>
        <div className="flex w-full flex-wrap items-center gap-2 text-xs text-secondary lg:w-auto">
          <label className="min-w-0 flex-1 lg:hidden">
            <span className="sr-only">Platform</span>
            <select className="min-h-11 w-full rounded-lg bg-surface-2 px-1 text-foreground" value={selectedPlatform}
              onChange={event => changeFilters(event.target.value as Platform | "All", future)}>
              {PLATFORM_FILTER_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.value === "All" ? "All platforms" : option.label}</option>)}
            </select>
          </label>
          <button type="button" aria-expanded={moreFilters} aria-controls="calendar-more"
            onClick={() => setMoreFilters(open => !open)}
            className="flex min-h-11 flex-1 items-center justify-center gap-2 rounded-lg border border-accent/40 bg-accent/10 font-semibold text-accent lg:hidden">
            <SlidersHorizontal size={15} aria-hidden="true" /> Filters{extraCount > 0 && ' (' + extraCount + ')'}
            <ChevronDown aria-hidden="true" size={14} className={moreFilters ? 'rotate-180' : ''} />
          </button>
          <div id="calendar-more" className={`${moreFilters ? 'flex' : 'hidden'} w-full flex-wrap items-center gap-2 lg:flex lg:w-auto`}>
          <label className="min-w-0 flex-1 sm:flex-none">
            <span className="sr-only">Event type</span>
            <select aria-label="Event type" className="min-h-11 w-full rounded-lg bg-surface-2 px-1 text-foreground sm:px-2"
              value={selection.kind} onChange={e => changeFilters(selectedPlatform, future, view, {...selection, kind:e.target.value as EventKind})}>
              {Object.entries(eventKinds).map(([key,label]) => <option key={key} value={key}>{label}</option>)}
            </select>
          </label>
          <label className="min-w-0 flex-1 sm:flex-none">
            <span className="sr-only">Filter by release evidence</span>
            <select className="min-h-11 w-full rounded-lg bg-surface-2 px-1 text-foreground sm:px-2"
              value={view} onChange={e=>changeFilters(selectedPlatform, future, calendarView(e.target.value.toLowerCase()))}>
              <option value="All">Any status</option>
              {(['Confirmed','Scheduled','Unconfirmed'] as const).map(key =>
                <option key={key} value={key}>{key === 'Scheduled' ? 'Upcoming' : key}</option>)}
            </select>
          </label>
          {range!=='last30' && <label className="inline-flex min-h-11 cursor-pointer items-center gap-2 sm:ml-1 max-sm:basis-full">
            <input type="checkbox" checked={future} className="size-5 accent-accent"
              onChange={e => changeFilters(selectedPlatform, e.target.checked)} />
            Show upcoming releases only
          </label>}
          </div>
          <LayoutToggle compact={list} onChange={setList} className="ml-auto" />
        </div>
        </div>
        {range && selection.notable && !notable.length && eligible.length > 0 && <p role="status">No highlights qualify. Showing all releases for this period.</p>}
        {filtered && <button type="button" onClick={() => changeFilters('All', false, 'All', allEvents)}
          className="min-h-10 text-sm font-medium text-accent underline underline-offset-4">Clear filters</button>}
        {(range || selection.notable) && <p className="mt-1 text-xs text-secondary">Notable releases include featured, trending and multi-platform launches.</p>}
        {future && <p className="mt-1 text-xs text-secondary">Includes today, {formatCalendarMetaDate(today)} UTC. Dates may change.</p>}
      </div>
      {!isMonthLoading && (games.length > 0 || showDays.size > 0) && !alternative.length &&
        <DayStrip days={stripDays} counts={perDay} events={showDays} today={today} selected={day} choose={chooseDay} />}
      {!isMonthLoading && monthData.unavailable && (games.length > 0 || (showDays.size>0 && !alternative.length)) && (
        <p role="status" className="text-sm text-secondary">Some release sources are incomplete. Showing available dates.{' '}
          <button type="button" className="min-h-10 text-accent underline underline-offset-4" onClick={() => void loadMonth(selectedMonth, range ? { range, day: today } : undefined)}>Retry calendar</button>
        </p>
      )}
      <>
        {isMonthLoading ? (
          <p key="month-loading" role="status" className="py-16 text-center text-secondary">Loading releases…</p>
        ) : !list && (games.length > 0 || (showDays.size>0 && !alternative.length)) ? (
          <div key={selectedMonth + '-posters'} className="space-y-6">
            {shownEvents.length > 0 && <section aria-label="Showcases and events">
              <h3 className="mb-3 flex items-baseline gap-3 font-semibold">Showcases and events
                <Link prefetch={false} href="/calendar?view=events" className="text-sm font-medium text-accent">See all</Link></h3>
              <EventCards items={day ? shownEvents : shownEvents.slice(0, 3)} now={now} heading="h4" />
            </section>}
            {posters.length > 0 && <ul className="vg-game-grid" aria-label="Game releases">
              {posters.map((game, index) => <CalendarCard key={game.id} game={game} today={today} priority={index === 0} open={openPreview} />)}
              {(day || games.length <= visible) && <li className="contents"><RowEnd count={posters.length}
                {...(day ? { title: 'Showing ' + formatCalendarDay(day) + ' only.', label: 'Show every day', onClick: () => chooseDay(null) }
                  : !range && monthIndex >= 0 && monthIndex + 1 < monthOptions.length
                    ? { title: 'That’s ' + monthOptions[monthIndex].label + '.', label: 'See ' + monthOptions[monthIndex + 1].label, onClick: () => handleMonthChange(monthOptions[monthIndex + 1].key) }
                    : { title: 'Looking further ahead?', label: 'Open the full calendar', href: '/calendar' })} /></li>}
            </ul>}
            {!day && games.length > visible && <button type="button" className="min-h-11 w-full rounded-xl border border-border bg-surface text-sm font-semibold hover:bg-surface-2"
              onClick={() => setVisible(count => count + pageSize)}>Show more releases ({games.length - visible} remaining)</button>}
          </div>
        ) : games.length > 0 || (showDays.size>0 && !alternative.length) ? (
          <div
            key={selectedMonth}
            className={`space-y-2 transition-opacity ${isMonthLoading ? "opacity-60" : ""}`}
          >
            {[...new Set([...Object.keys(grouped),...showDays.keys()])].filter(date=>!day||date===day).sort().map((date,dayIndex) => {
              const dayGames=grouped[date]??[];
              const events=showDays.get(date)??[];
              const formatted = date === "TBA"
                  ? "Day to be announced"
                : formatCalendarDay(date);
              const isCollapsed = collapsedDays.has(date);
              const isToday = date === today;

              return (
                <section key={date} className="border-t border-border">
                  <div className="md:grid md:grid-cols-[8rem_minmax(0,1fr)] md:gap-x-4">
                    <h3 className={isCollapsed ? "md:col-span-2" : "md:self-start"}>
                      <button
                        onClick={() => toggleDay(date)}
                        aria-expanded={!isCollapsed}
                        aria-controls={`calendar-day-${date}`}
                        className="group flex min-h-12 w-full items-center gap-2 rounded-lg py-2 text-left hover:text-accent focus-visible:-outline-offset-2 md:py-4"
                      >
                        <span className="flex min-w-0 flex-1 items-center gap-2 md:flex-col md:items-start md:gap-1">
                          {date === "TBA" ? formatted : (
                            <time dateTime={date} className="flex items-center gap-2 md:flex-col md:items-start md:gap-0">
                              <span aria-hidden="true" className="text-xl font-bold tracking-tight tabular-nums text-accent md:text-3xl">{date.slice(-2)}</span>
                              <span className="text-sm font-semibold">{formatted.split(",")[0]}<span className="sr-only">{formatted.slice(formatted.indexOf(","))}</span></span>
                              {span && <span aria-hidden="true" className="text-sm">{formatted.split(", ")[1]?.split(" ")[0]}</span>}
                            </time>
                          )}
                          {isToday && <span className="text-xs font-semibold text-accent">Today</span>}
                          <span className="text-xs tabular-nums text-secondary">{[dayGames.length>0 && countLabel(dayGames.length,"release"),events.length>0 && countLabel(events.length,"event")].filter(Boolean).join(" · ")}</span>
                        </span>
                        <ChevronDown aria-hidden="true" className={`size-4 text-secondary motion-safe:transition-transform ${isCollapsed ? "-rotate-90" : ""}`} />
                      </button>
                    </h3>

                    <div id={`calendar-day-${date}`} hidden={isCollapsed}>
                      {!isCollapsed && <EventRows items={events}/>}
                      {!isCollapsed && (
                        <div
                          className="min-w-0"
                        >
                          <div className="divide-y divide-border/70">
                            {dayGames.map((game, gameIndex) => {
                              const status = getCalendarStatus(game, today);
                              const contextBadge = getCalendarContextBadge(game, status.label);
                              const contextNote = getCalendarContextNote(game);
                              const primaryHref = game.calendarHasDetailPage && game.slug ? `/game/${game.slug}` : null;
                              const rowClassName = "flex flex-wrap items-center gap-2 py-3 sm:gap-3 sm:px-2";
                              const mainContentClassName = `flex min-w-0 flex-1 items-start gap-3 sm:items-center sm:gap-5 ${primaryHref ? "group hover:bg-surface-2 transition-colors rounded-xl -m-2 p-2" : ""}`;

                              const rowContent = (
                                <>
                                  <CalendarArtwork priority={dayIndex === 0 && gameIndex === 0} key={JSON.stringify([game.headerImage, game.coverImage])} game={game} />

                                  <div className="flex-1 min-w-0 space-y-1.5">
                                    <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                                      <h4 className={`[overflow-wrap:anywhere] text-base font-semibold leading-snug text-foreground sm:text-base ${primaryHref ? "group-hover:text-accent transition-colors" : ""}`}>
                                        {game.title}
                                      </h4>
                                      {status.label && !['Upcoming','Released'].includes(status.label) && <span className={`inline-flex text-xs font-medium px-2 py-0.5 rounded-md sm:ml-auto ${status.className}`}>{status.label}</span>}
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
                                      {game.calendarHasDetailPage === false && game.calendarUrl &&
                                        <span className="text-xs text-secondary">{getCalendarExternalLabel(game)}</span>}
                                      {game.genres.slice(0, 2).map((genre) => (
                                        <span key={genre} className="text-[10px] text-tertiary bg-surface-2 px-1.5 py-0.5 rounded">
                                          {genre}
                                        </span>
                                      ))}
                                    </div>
                                  </div>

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
                                    <button type="button" aria-haspopup="dialog" className={mainContentClassName+" w-full text-left hover:bg-surface-2"}
                                      onClick={()=>openPreview({title:game.title,date:formatCalendarMetaDate(date),
                                        image:game.coverImage || game.headerImage,platforms:game.calendarEntryPlatforms ?? game.platforms,url:game.calendarUrl})}>
                                      {rowContent}
                                    </button>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                </section>
              );
            })}
            {!day && games.length > visible && <button type="button" className="min-h-11 w-full rounded-xl border border-border bg-surface text-sm font-semibold hover:bg-surface-2"
              onClick={() => setVisible(count => count + pageSize)}>
              Show more releases ({games.length - visible} remaining)
            </button>}
          </div>
        ) : alternative.length ? (
          <section className="my-6">
            <h3 className="font-semibold">{thisWeek.length ? 'This week on IGDB' : 'No confirmed dates this week. Next releases on IGDB'}</h3>
            <p className="mb-4 text-sm text-secondary">Confirmed dates from IGDB. These previews are outside the Verdict catalogue.</p>
            <ul className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
              {(selection.notable ? highlights.slice(0,12) : alternative).map(x=><li key={x.slug}><button type="button" className="w-full text-left" aria-haspopup="dialog" onClick={()=>openPreview({title:x.name,date:formatCalendarMetaDate(x.day),image:"https://images.igdb.com/igdb/image/upload/t_cover_big/"+x.cover+".jpg",platforms:x.platforms})}>
                <CatalogueCardArtwork image={'https://images.igdb.com/igdb/image/upload/t_cover_big/'+x.cover+'.jpg'} title={x.name} layout="portrait"/>
                <h4 className="mt-2 font-semibold">{x.name}</h4>
                <time className="text-secondary" dateTime={x.day}>{formatCalendarMetaDate(x.day)}</time>
                <p className="text-xs text-secondary">{x.platforms.join(' · ')}</p></button>
              </li>)}
            </ul>
          </section>
        ) : (
          <div
            key="empty"
            className={`text-center py-16 space-y-2 transition-opacity ${isMonthLoading ? "opacity-60" : ""}`}
          >
            <CalendarX className="w-10 h-10 text-accent mx-auto" />
            <p className="text-foreground font-semibold text-lg">{monthData.unavailable ? "Some release dates are unavailable" : filtered ? 'No releases match these filters' : "No dates listed for this period"}</p>
            <p className="text-sm text-secondary">{filtered ? 'Clear filters to see other dates in this period.' : 'Try another month. New dates are added as sources update.'}</p>
            {monthData.unavailable && <button type="button" onClick={() => void loadMonth(selectedMonth, range ? { range, day: today } : undefined)}
              className="min-h-11 rounded-xl bg-accent px-4 text-sm font-medium text-accent-foreground">Retry calendar</button>}
            {!range && monthIndex >= 0 && monthIndex + 1 < monthOptions.length && (
              <button type="button" onClick={() => handleMonthChange(monthOptions[monthIndex + 1].key)}
                className="min-h-11 rounded-xl px-4 text-sm font-medium text-accent hover:bg-accent/10">
                See {monthOptions[monthIndex + 1].label} <ChevronRight aria-hidden="true" className="inline size-4" />
              </button>
            )}
          </div>
        )}
      </>
    </div>
  );
}
