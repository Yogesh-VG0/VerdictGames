import type { CalendarGame, Game, Platform } from '@/lib/types';
import { gxCalendarToGame } from './gx-calendar';
import { normalizeTitle, slugify } from './slugify';
import { storeReleases, storeReleasePatch } from './store-release-history.mjs';
import type { GameRow } from '@/lib/supabase/types';

// Public product pages reviewed 26 December 2026. Each date is the storefront's
// own release day. These receipts never imply a worldwide date or a game claim.
type Receipt = { id: string; title: string; date: string; source: string; url: string;
  platforms: Platform[]; image?: string; steam?: number; port?: boolean };
const steam = (steam: number, title: string, date: string, image: string): Receipt => ({
  id: 'steam-' + steam, title, date, image, steam, source: 'Steam', platforms: ['PC'],
  url: 'https://store.steampowered.com/app/' + steam + '/',
});
const releases: Receipt[] = [
  steam(3891160, 'CRYMELIGHT', '2026-12-01',
    'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/3891160/94a480b65a72e911aaff1914891be42832db28d9/header.jpg?t=1796694535'),
  steam(3161310, 'Hela: of Mice & Magic', '2026-12-01',
    'https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/3161310/868b1938e4540924707c8db978d494322757e28d/header.jpg?t=1798027027'),
  steam(2686570, 'Waltz and Jam', '2026-12-02',
    'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/2686570/b64566030dcd0842a3f0c8eb4ed21681b828ed85/header.jpg?t=1796709170'),
  steam(2272360, 'Warhammer 40,000: Dawn of War IV', '2026-12-03',
    'https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/2272360/f50a309da98ef75cbdae400a7d492e36314ce415/header.jpg?t=1797861289'),
  { id: 'nintendo-uk-3246037', title: 'Professor Layton and the New World of Steam',
    date: '2026-12-09', source: 'Nintendo UK', platforms: ['Nintendo Switch 2'],
    url: 'https://www.nintendo.com/en-gb/Games/Nintendo-Switch-2-games/Professor-Layton-and-the-New-World-of-Steam-3246037.html' },
  { id: 'nintendo-uk-3266033', title: 'Dome Keeper', date: '2026-12-14',
    source: 'Nintendo UK', platforms: ['Nintendo Switch'], port: true,
    url: 'https://www.nintendo.com/en-gb/Games/Nintendo-Switch-download-software/Dome-Keeper-3266033.html' },
  { id: 'nintendo-uk-3246461', title: 'Coral Island', date: '2026-12-07',
    source: 'Nintendo UK', platforms: ['Nintendo Switch 2'], port: true,
    url: 'https://www.nintendo.com/en-gb/Games/Nintendo-Switch-2-games/Coral-Island-3246461.html' },
];

// Official store capsule URLs checked against the app, edition and product page.
// Prefer them to gameplay screenshots with illegible HUD text at thumbnail size.
const capsules = new Map<number, { title: string; image: string }>([
  [1600110, { title: "Void Skirmisher", image: 'https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/1600110/0d798223d4261d39672650be46908d649a1d8139/header.jpg?t=1797339450' }],
  [2716830, { title: "Don't Fret", image: 'https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/2716830/4e7219a9e7033d739b1a0dd750463e05b1bb04fb/header.jpg?t=1798136966' }],
  [3465440, { title: "CitaDrill", image: 'https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/3465440/db00878b6305c818cf29468d247866d62a935f61/header.jpg?t=1797541777' }],
  [3890260, { title: "Edenwound", image: 'https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/3890260/958f1d1d016db9b0e2fb0060c7a43a507f268a9f/header.jpg?t=1796164175' }],
  [4050260, { title: "King's Haven", image: 'https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/4050260/90f8139bc17f7875dc7b99d039bae1ab0b72ae05/header.jpg?t=1796407219' }],
  [4150720, { title: "Drunken Goddess Reflux", image: 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/4150720/7d4ab50bd6073a912094cb2b17d0617415e002d3/header.jpg?t=1797536596' }],
  [4247170, { title: "We Need More Nails", image: 'https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/4247170/762dfa9afcc9dcd3945b85247644dc7e6848dc1d/header.jpg?t=1796907106' }],
  [4943150, { title: "Kaperfahrt", image: 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/4943150/3212910d1269e4370f5d02d62d8d455f28b4c328/header.jpg?t=1796921706' }],
  [5711280, { title: "Vampire Party", image: 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/5711280/621a051d00730c1833ef5745e105aeb2fa2803b2/header.jpg?t=1797637102' }],
]);

function withStoreCapsule(game: CalendarGame) {
  if (game.isFeaturedManual || game.releaseStatus !== 'released') return game;
  const link = game.calendarUrl?.match(/^https:\/\/store\.steampowered\.com\/app\/(\d+)\//)?.[1];
  if (link && game.steamAppId && Number(link) !== game.steamAppId) return game;
  const capsule = capsules.get(game.steamAppId ?? Number(link));
  if (!capsule || capsule.title !== game.title) return game;
  return { ...game, headerImage: capsule.image };
}

export function reviewedCalendarEntries(games: CalendarGame[], month: string, today: string): CalendarGame[] {
  if (today < '2026-12-26') return games;
  const entries = games.map(withStoreCapsule);
  for (const row of releases) {
    if (!row.date.startsWith(month + '-') || row.date > today) continue;
    // Refuse to attach a receipt to a homonym, different date or edition.
    // When a live provider covers this game, keep its own evidence instead.
    if (entries.some(game => (row.steam && game.steamAppId === row.steam) || game.calendarUrl === row.url ||
      normalizeTitle(game.title) === normalizeTitle(row.title) || game.slug === slugify(row.title))) continue;
    const game = gxCalendarToGame({ title: row.title, slug: slugify(row.title), releaseDate: row.date,
      originalReleaseDate: null, hotGame: false, cover: row.image ?? null, url: row.url, ctaLabel: row.source,
      tagLabel: row.port ? 'Platform launch' : 'Full release', tagColor: null, genres: [], platforms: row.platforms });
    entries.push({ ...game, id: 'store-calendar:' + row.id, scoreSource: undefined,
      releaseStatus: 'released', releaseTiming: {precision: 'day', value: row.date} });
  }
  return entries;
}

// A verified Steam Early Access milestone can coexist with a later full
// launch. Never attach the current review score or other platforms to it.
export function earlyAccessMilestone(row: GameRow, game: Game, month: string, today: string): CalendarGame | undefined {
  const source = storeReleases.find(entry => entry.id === row.id && entry.early?.startsWith(month + '-'));
  const knownEarlyAccess = source && !source.full && row.release_date === source.early &&
    row.release_status?.replace('_','-') === 'early-access' && (row.rawg_id == null || source.rawg === row.rawg_id);
  if (!source?.early || source.early > today || !(knownEarlyAccess || storeReleasePatch(row).release_status) ||
      !game.platforms.includes('PC') || game.slug !== row.slug || game.steamAppId !== source.app) return;
  return {
    ...gxCalendarToGame({ title: game.title, slug: game.slug, releaseDate: source.early,
      originalReleaseDate: null, hotGame: false, cover: game.coverImage, url: source.source,
      ctaLabel: 'Steam', tagLabel: 'Early Access launch', tagColor: null, genres: game.genres, platforms: ['PC'] }),
    headerImage: game.headerImage, steamAppId: source.app,
    id: 'steam-early:' + source.app, releaseTiming: { precision: 'day', value: source.early },
    releaseStatus: 'early-access', calendarEntryTag: 'Early Access launch', calendarHasDetailPage: true,
    platforms: ['PC'], calendarEntryPlatforms: ['PC'], calendarEntryPlatformNames: ['PC'],
    calendarUrl: source.source, calendarCtaLabel: 'Steam', score: 0, reviewCount: 0, isProvisional: true,
    verdictLabel: 'NOT YET RATED', scoreSource: undefined, verdictSummary: '',
  };
}
