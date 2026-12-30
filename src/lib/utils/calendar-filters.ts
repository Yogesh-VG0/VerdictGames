import type { CalendarGame, Platform } from '@/lib/types';
import { calendarDay } from './release-window';
import { buildCalendarPagePath, parseCalendarPageState } from './gx-calendar';

const keys = {
  pc: 'PC', playstation: 'PlayStation 5', xbox: 'Xbox Series X|S', switch: 'Nintendo Switch',
  'switch-2': 'Nintendo Switch 2', android: 'Android', ios: 'iOS', mac: 'macOS', linux: 'Linux',
} as const satisfies Record<string, Platform>;

export type CalendarView = 'All' | 'Confirmed' | 'Scheduled' | 'Unconfirmed';
export const eventKinds = {
  all: 'All event types', launch: 'Full release', early: 'Early Access',
  port: 'Platform launch', remaster: 'Remaster', other: 'Other dates',
} as const;
export type EventKind = keyof typeof eventKinds;
export type EventSelection = { notable: boolean; kind: EventKind };
export function eventSelection(params: URLSearchParams): EventSelection {
  const value = params.get('event') || '';
  const windowed = ['week', 'last30'].includes(params.get('range') ?? '');
  return { notable: params.get('show') === 'notable' || windowed && params.get('show') !== 'all',
    kind: Object.hasOwn(eventKinds, value) ? value as EventKind : 'all' };
}

export function eventKind(game: Pick<CalendarGame, 'calendarEntryTag' | 'releaseStatus' | 'calendarOriginalReleaseDate' | 'releaseDate'>): EventKind {
  const tag = game.calendarEntryTag?.trim().toLowerCase();
  if (tag === 'remaster') return 'remaster';
  if (tag === 'platform launch') return 'port';
  if (tag === 'early access launch') return 'early';
  if (tag === 'full release' || tag === 'full release pending') return 'launch';
  if (game.calendarOriginalReleaseDate && game.calendarOriginalReleaseDate.slice(0, 10) < game.releaseDate?.slice(0, 10)) {
    return tag && /^(pc|windows|playstation|ps5|xbox|switch|switch 2|android|ios|mac|macos|linux|vr)$/.test(tag) ? 'port' : 'other';
  }
  if (game.releaseStatus === 'early-access') return 'early';
  return game.releaseStatus === 'released' ? 'launch' : 'other';
}

// Explicit highlights and launches that reach multiple platform families.
// Avoid ranking by review counts, which are usually missing before launch.
export function isNotableRelease(game: CalendarGame) {
  if (game.featured || game.trending || game.calendarIsHot) return true;
  const families = new Set((game.calendarEntryPlatforms ?? game.platforms).map(platform => {
    if (['PC', 'macOS', 'Linux'].includes(platform)) return 'desktop';
    if (['Android', 'iOS'].includes(platform)) return 'mobile';
    return platform.split(' ')[0];
  }));
  return families.size >= 2;
}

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

export function calendarDestination(month: string, platform: Platform | 'All', future: boolean, range?: 'week' | 'last30', view: CalendarView = 'All', pinMonth = false, selection?: EventSelection) {
  const path = buildCalendarPagePath(month);
  const params = new URLSearchParams(path.split('?')[1]);
  const key = Object.entries(keys).find(([, name]) => name === platform)?.[0];
  if (pinMonth && month) params.set('month', month);
  if (range) {
    params.delete('month');
    params.set('range',range);
  }
  if (key) params.set('platform', key);
  if (future && range !== 'last30') params.set('from', 'today');
  if (view !== 'All') params.set('status', view.toLowerCase());
  if (selection?.notable) params.set('show', 'notable');
  else if (range && selection) params.set('show', 'all');
  if (selection && selection.kind !== 'all') params.set('event', selection.kind);
  return params.size ? '/calendar?' + params : '/calendar';
}

export function matchesCalendarEntry(game: Pick<CalendarGame,'releaseDate'|'releaseTiming'|'calendarEntryPlatforms'|'platforms'>, platforms: Platform[], since?: string) {
  if (since && calendarDay(game) < since) return false;
  const available = game.calendarEntryPlatforms ?? game.platforms;
  return !platforms.length || platforms.some(platform => available.includes(platform));
}

type CalendarEvent = Pick<CalendarGame, 'releaseDate' | 'releaseTiming' | 'calendarHasDetailPage' |
  'calendarOriginalReleaseDate' | 'calendarEntryTag' | 'releaseStatus' | 'score'>;

// Use the same evidence for the badge, filters and count. The base game's
// release and scores cannot establish availability on a different platform.
export function getCalendarStatus(game: CalendarEvent, today: string) {
  const day = calendarDay(game);
  const tag = game.calendarEntryTag?.trim().toLowerCase();
  const unknown = { group: 'Unconfirmed', className: 'text-tertiary bg-surface-2' } as const;
  if (game.releaseStatus === 'delayed') return { ...unknown, label: 'Delayed' };
  if (!day) return { ...unknown, label: 'TBA' };
  if (day > today) return { group: 'Scheduled', label: 'Upcoming', className: 'text-accent bg-accent/10' } as const;
  if (tag === 'full release pending' ||
      (tag === 'early access launch' && game.releaseStatus !== 'early-access') ||
      (tag === 'full release' && game.releaseStatus !== 'released')) {
    return { ...unknown, label: 'Unconfirmed' };
  }
  if (game.releaseStatus === 'early-access') {
    return { group: 'Confirmed', label: 'Early Access', className: 'text-accent bg-accent/10' } as const;
  }
  if (game.releaseStatus === 'released') {
    return { group: 'Confirmed', label: 'Released', className: 'text-score-good bg-score-good/10' } as const;
  }
  return { ...unknown, label: 'Unconfirmed' };
}
