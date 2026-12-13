import type { CalendarGame, Platform } from '@/lib/types';
import { buildCalendarPagePath, parseCalendarPageState } from './gx-calendar';

const keys = {
  pc: 'PC', playstation: 'PlayStation 5', xbox: 'Xbox Series X|S', switch: 'Nintendo Switch',
  'switch-2': 'Nintendo Switch 2', android: 'Android', ios: 'iOS', mac: 'macOS', linux: 'Linux',
} as const satisfies Record<string, Platform>;

export function calendarFilters(params: URLSearchParams) {
  const value = params.get('platform') ?? '';
  const platform = Object.hasOwn(keys, value) ? keys[value as keyof typeof keys] : 'All';
  return { month: parseCalendarPageState(params).month, platform, future: params.get('from') === 'today' } as const;
}

export function calendarDestination(month: string, platform: Platform | 'All', future: boolean) {
  const path = buildCalendarPagePath(month);
  const params = new URLSearchParams(path.split('?')[1]);
  const key = Object.entries(keys).find(([, name]) => name === platform)?.[0];
  if (key) params.set('platform', key);
  if (future) params.set('from', 'today');
  return params.size ? '/calendar?' + params : '/calendar';
}

export function matchesCalendarEntry(game: Pick<CalendarGame,'releaseDate'|'calendarEntryPlatforms'|'platforms'>, platforms: Platform[], since?: string) {
  if (since && game.releaseDate.slice(0,10) < since) return false;
  const available = game.calendarEntryPlatforms ?? game.platforms;
  return !platforms.length || platforms.some(platform => available.includes(platform));
}
