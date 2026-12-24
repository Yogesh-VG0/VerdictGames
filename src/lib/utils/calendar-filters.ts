import type { CalendarGame, Platform } from '@/lib/types';
import { buildCalendarPagePath, parseCalendarPageState } from './gx-calendar';

const keys = {
  pc: 'PC', playstation: 'PlayStation 5', xbox: 'Xbox Series X|S', switch: 'Nintendo Switch',
  'switch-2': 'Nintendo Switch 2', android: 'Android', ios: 'iOS', mac: 'macOS', linux: 'Linux',
} as const satisfies Record<string, Platform>;

export type CalendarView = 'All' | 'Confirmed' | 'Scheduled' | 'Unconfirmed';

export function calendarView(value: unknown): CalendarView {
  switch (value) {
    case 'confirmed': return 'Confirmed';
    case 'scheduled': return 'Scheduled';
    case 'unconfirmed': return 'Unconfirmed';
    default: return 'All';
  }
}

export function calendarFilters(params: URLSearchParams) {
  const value = params.get('platform') ?? '';
  const platform = Object.hasOwn(keys, value) ? keys[value as keyof typeof keys] : 'All';
  return { month: parseCalendarPageState(params).month, platform, future: params.get('range') !== 'last30' && params.get('from') === 'today' } as const;
}

export function calendarDestination(month: string, platform: Platform | 'All', future: boolean, range?: 'week' | 'last30', view: CalendarView = 'All') {
  const path = buildCalendarPagePath(month);
  const params = new URLSearchParams(path.split('?')[1]);
  const key = Object.entries(keys).find(([, name]) => name === platform)?.[0];
  if (range) {
    params.delete('month');
    params.set('range',range);
  }
  if (key) params.set('platform', key);
  if (future && range !== 'last30') params.set('from', 'today');
  if (view !== 'All') params.set('status', view.toLowerCase());
  return params.size ? '/calendar?' + params : '/calendar';
}

export function matchesCalendarEntry(game: Pick<CalendarGame,'releaseDate'|'calendarEntryPlatforms'|'platforms'>, platforms: Platform[], since?: string) {
  if (since && game.releaseDate.slice(0,10) < since) return false;
  const available = game.calendarEntryPlatforms ?? game.platforms;
  return !platforms.length || platforms.some(platform => available.includes(platform));
}

export function getCalendarStatus(game: Pick<CalendarGame, "releaseDate" | "calendarHasDetailPage" | "calendarOriginalReleaseDate" | "calendarEntryTag" | "releaseStatus" | "score">, today: string): { label: string; className: string } {
  if (!game.releaseDate) {
    return { label: "TBA", className: "text-tertiary bg-surface-2" };
  }

  const entryDay = game.releaseDate.slice(0, 10);
  // The event badge already explains the milestone. A scheduled date passing
  // is not evidence that an Early Access title has graduated.
  const event = game.calendarEntryTag?.trim().toLowerCase();
  if (event === "full release pending" || event === "early access launch" ||
      (event === "full release" && game.releaseStatus === "released")) {
    return { label: "", className: "" };
  }
  const originalDay = game.calendarOriginalReleaseDate?.slice(0, 10);
  if (game.releaseStatus === "early-access" && (!originalDay || originalDay === entryDay)) {
    return { label: entryDay > today ? "Early Access launch" : "Early Access", className: "text-accent bg-accent/10" };
  }
  if (entryDay > today) {
    return { label: "Coming Soon", className: "text-accent bg-accent/10" };
  }

  // Calendar snapshots include provider targets that may have slipped. Do
  // not convert an unmatched report into a confirmed release at midnight.
  if (game.calendarHasDetailPage === false && game.releaseStatus !== 'released') {
    return { label: "Unconfirmed", className: "text-tertiary bg-surface-2" };
  }
  if ((!originalDay || originalDay === entryDay) &&
      ["upcoming", "announced", "tba"].includes(game.releaseStatus ?? "")) {
    return { label: "Unconfirmed", className: "text-tertiary bg-surface-2" };
  }

  if (game.score > 0) {
    return { label: "", className: "" };
  }

  return { label: "Released", className: "text-score-good bg-score-good/10" };
}
