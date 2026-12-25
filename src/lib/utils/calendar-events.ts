import type { CalendarGame, Platform } from '@/lib/types';

type Launch = {
  title: string; slug: string; day: string; platforms: Platform[];
  kind: 'Full release' | 'Remaster' | 'Platform launch'; source: string;
  original?: string;
} & ({ rawg: number } | { gxId: string; artwork: string });

// These sources establish individual platform events, never catalogue ownership.
// A port cannot move the first launch or inherit a different platform's score.
const launches: Launch[] = [
  // Store receipts checked on 2026-12-25. A demo release does not date the full game.
  { rawg: 1021321, title: 'Rule of Iron: Dark Age', slug: 'rule-of-iron-dark-age', day: '2026-12-08',
    kind: 'Full release', platforms: ['PC'], source: 'https://store.steampowered.com/app/4010050/' },
  { rawg: 1021126, title: 'Theatre of War: Rearmed', slug: 'theatre-of-war-rearmed', day: '2026-12-09',
    kind: 'Full release', platforms: ['PC'], source: 'https://store.steampowered.com/app/2097940/' },
  { rawg: 1021383, title: 'Sink My Heart', slug: 'sink-my-heart', day: '2026-12-10',
    kind: 'Full release', platforms: ['PC','Linux'], source: 'https://store.steampowered.com/app/5611890/' },
  // Global launch per 4Divinity. Steam US displays the previous local day.
  { rawg: 1018409, title: 'Guns of Eschaton', slug: 'guns-of-eschaton', day: '2026-12-08',
    kind: 'Full release', platforms: ['PC','PlayStation 5','Xbox Series X|S'],
    source: 'https://www.gamespress.com/Guns-of-Eschaton-is-Out-Now-on-PC-PlayStation-5-and-Xbox-Series-XS' },
  // GX-only event. Bind the exact feed fingerprint to the poncle launch
  // verified against Steam and IGDB 436558. No new catalogue claim.
  { gxId: 'gx-cal:vampire-party:2026-12-18:all:none', title: 'Vampire Party', slug: 'vampire-party',
    artwork: 'https://proxy.gxcorner.games/resizer/assets/vampire_party_cover_e384daa21d.jpg',
    day: '2026-12-18', kind: 'Full release', platforms: ['PC'], source: 'https://store.steampowered.com/app/5711280/' },
  // Steam US app details and matching IGDB PC launch records, checked 2026-12-23.
  { rawg: 1021315, title: "Void Skirmisher", slug: 'void-skirmisher', day: '2026-12-02',
    kind: 'Full release', platforms: ['PC'], source: 'https://store.steampowered.com/app/1600110/' },
  { rawg: 1021140, title: "CitaDrill", slug: 'citadrill', day: '2026-12-03',
    kind: 'Full release', platforms: ['PC'], source: 'https://store.steampowered.com/app/3465440/' },
  { rawg: 1021317, title: "King's Haven", slug: 'kings-haven', day: '2026-12-04',
    kind: 'Full release', platforms: ['PC'], source: 'https://store.steampowered.com/app/4050260/' },
  { rawg: 1021347, title: "Don't Fret", slug: 'dont-fret', day: '2026-12-08',
    kind: 'Full release', platforms: ['PC'], source: 'https://store.steampowered.com/app/2716830/' },
  { rawg: 1021364, title: "Drunken Goddess Reflux", slug: 'drunken-goddess-reflux', day: '2026-12-08',
    kind: 'Full release', platforms: ['PC'], source: 'https://store.steampowered.com/app/4150720/' },
  { rawg: 1021324, title: "We Need More Nails", slug: 'we-need-more-nails', day: '2026-12-09',
    kind: 'Full release', platforms: ['PC'], source: 'https://store.steampowered.com/app/4247170/' },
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
  // Exclude only the observed seasonal event. Console/PC and mobile were already
  // available in September. Keep the game's original and future platform dates.
  // https://funplus.com/aniimo-is-available-now/  https://aniimo.com/newslist/detail/100137
  // https://www.aniimo.com/th/newslist/detail/100386
  const output = items.filter(row => !(row.steamAppId === 4126040 && row.slug === 'aniimo' &&
    row.id === 'gx-cal:aniimo:2026-12-18:xbox.android.windows.ios.playstation:none' &&
    row.calendarOriginalReleaseDate?.slice(0,10) === '2026-09-16' &&
    row.releaseDate?.slice(0,10) === '2026-12-18' && row.calendarUrl === 'https://aniimo.onelink.me/jOqe/ww6x87c0'));
  for (const launch of launches) {
    if (today < launch.day) continue;
    const identity = (row: CalendarGame) => ('rawg' in launch
      ? row.rawgId === launch.rawg
      : row.id === launch.gxId && row.coverImage === launch.artwork && row.scoreSource === 'gx' && !row.rawgId) &&
      row.slug === launch.slug && row.title === launch.title;
    const candidates = output.filter(row => identity(row) && row.releaseTiming?.precision === 'day'
      && row.releaseTiming.value === (launch.original ?? launch.day) &&
      row.releaseDate?.slice(0,10) === (launch.original ?? launch.day));
    const [base] = candidates;
    if (candidates.length !== 1 || base.calendarHasDetailPage !== false || base.score > 0 ||
        base.releaseStatus === 'early-access' || base.calendarEntryTag === 'Full release pending') continue;
    const steam = launch.source.match(/^https:\/\/store\.steampowered\.com\/app\/(\d+)\//)?.[1];
    if (base.steamAppId && String(base.steamAppId) !== steam) continue;
    if (steam && base.calendarUrl?.startsWith('https://store.steampowered.com/app/') &&
        !base.calendarUrl.startsWith('https://store.steampowered.com/app/' + steam + '/')) continue;
    if (base.releaseStatus === 'delayed' || base.calendarEntryTag === 'Early Access launch') continue;
    if (launch.original && output.some(row => identity(row) && row.releaseDate?.slice(0,10) === launch.day)) continue;
    const event: CalendarGame = {
      ...base, releaseStatus:'released', releaseDate:launch.day,
      releaseTiming:{precision:'day', value:launch.day},
      calendarEntryTag:launch.kind, calendarUrl:launch.source, calendarCtaLabel:'Launch source',
      platforms:launch.platforms, calendarEntryPlatforms:launch.platforms, calendarEntryPlatformNames:launch.platforms,
      ...(launch.original ? { id:base.id+'-'+launch.day, calendarOriginalReleaseDate:launch.original } : {}),
    };
    if (launch.original) output.push(event);
    else output[output.indexOf(base)] = event;
  }
  return output;
}
