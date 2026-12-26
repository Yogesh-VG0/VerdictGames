import type { CalendarGame, Platform } from '@/lib/types';
import { calendarDay } from './release-window';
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

export function calendarDestination(month: string, platform: Platform | 'All', future: boolean, range?: 'week' | 'last30', view: CalendarView = 'All', pinMonth = false) {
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
