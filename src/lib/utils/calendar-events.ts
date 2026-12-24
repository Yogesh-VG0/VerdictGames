import type { CalendarGame, Platform } from '@/lib/types';

type Launch = {
  rawg: number; title: string; slug: string; day: string; platforms: Platform[];
  kind: 'Full release' | 'Remaster' | 'Platform launch'; source: string;
  original?: string;
};

// These sources establish individual platform events, never catalogue ownership.
// A port cannot move the first launch or inherit a different platform's score.
const launches: Launch[] = [
  { rawg: 1021444, title: 'Aeterna Lucis', slug: 'aeterna-lucis', day: '2026-12-03',
    kind: 'Full release', platforms: ['PC'], source: 'https://store.steampowered.com/app/2710920/Aeterna_Lucis/' },
  { rawg: 1021444, title: 'Aeterna Lucis', slug: 'aeterna-lucis', day: '2026-12-14',
    original: '2026-12-03', kind: 'Platform launch', platforms: ['Nintendo Switch 2'],
    source: 'https://www.nintendo.com/en-gb/Games/Nintendo-Switch-2-games/Aeterna-Lucis-3249731.html' },
  { rawg: 1020678, title: 'Thief: The Dark Project Remastered', slug: 'thief-the-dark-project-remastered',
    day: '2026-12-03', kind: 'Remaster', platforms: ['PC'],
    source: 'https://store.steampowered.com/app/4200960/Thief_The_Dark_Project_Remastered/' },
  { rawg: 1019798, title: 'Silver Palace', slug: 'silver-palace', day: '2026-12-14',
    kind: 'Full release', platforms: ['PC','PlayStation 5','iOS','Android'],
    source: 'https://www.gamespress.com/ja-JP/Silver-Palace-Officially-Launches-Today' },
];

export function reconcileCalendarEvents(items: CalendarGame[], today: string): CalendarGame[] {
  const output = [...items];
  for (const launch of launches) {
    if (today < launch.day) continue;
    const identity = (row: CalendarGame) => row.rawgId === launch.rawg &&
      row.slug === launch.slug && row.title === launch.title;
    const candidates = output.filter(row => identity(row) && row.releaseTiming?.precision === 'day'
      && row.releaseTiming.value === (launch.original ?? launch.day) &&
      row.releaseDate === (launch.original ?? launch.day));
    const [base] = candidates;
    if (candidates.length !== 1 || base.calendarHasDetailPage !== false || base.score > 0 ||
        base.releaseStatus === 'early-access' || base.calendarEntryTag === 'Full release pending') continue;
    if (launch.original && output.some(row => identity(row) && row.releaseDate === launch.day)) continue;
    const event: CalendarGame = {
      ...base, releaseStatus:'released', releaseDate:launch.day,
      releaseTiming:{precision:'day', value:launch.day},
      calendarEntryTag:launch.kind, calendarUrl:launch.source, calendarCtaLabel:'Launch source',
      calendarEntryPlatforms:launch.platforms, calendarEntryPlatformNames:launch.platforms,
      ...(launch.original ? { id:base.id+'-'+launch.day, calendarOriginalReleaseDate:launch.original } : {}),
    };
    if (launch.original) output.push(event);
    else output[output.indexOf(base)] = event;
  }
  return output;
}
