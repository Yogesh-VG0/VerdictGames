import type { ExploreSort, RawgListType, RawgListResponse } from '@/lib/api';
import { CANONICAL_PLATFORMS } from '@/lib/utils/platform';

export const EXPLORE_PAGE_SIZE = 24;
export const EXPLORE_PAGE_SIZES = [EXPLORE_PAGE_SIZE] as const;
export const EXPLORE_MAX_PAGE = 250;
export const EXPLORE_GENRES = {
  'role-playing-games-rpg': 'RPG', action: 'Action', adventure: 'Adventure', shooter: 'Shooter',
  strategy: 'Strategy', simulation: 'Simulation', puzzle: 'Puzzle', racing: 'Racing',
  sports: 'Sports', fighting: 'Fighting', platformer: 'Platformer', indie: 'Indie',
} as Record<string, string>;
export const EXPLORE_TYPES = new Set(['best-of-year', 'popular-in-year', 'all-time', 'recent', 'genre']);
export const EXPLORE_PLATFORMS: ReadonlySet<string> = new Set(CANONICAL_PLATFORMS);

const alphabetical = [
  { label: 'Name A–Z', value: 'name-asc' },
  { label: 'Name Z–A', value: 'name-desc' },
] as const;
const verdict = { label: 'Verdict ranking', value: 'rating' } as const;
const reviews = { label: 'Popularity by reviews', value: 'popular' } as const;
const added = { label: 'Added to catalogue', value: 'added' } as const;
const newest = { label: 'Release newest', value: 'newest' } as const;
const oldest = { label: 'Release oldest', value: 'oldest' } as const;

export function exploreSortOptions(type: RawgListType): ReadonlyArray<{ label: string; value: ExploreSort }> {
  switch (type) {
    case 'best-of-year': return [{ label: 'Library additions', value: 'default' },
      { label: 'Include Early Access', value: 'with-early-access' },
      { label: 'Popular Coming Soon', value: 'confirmed' },
      { label: 'Want to play', value: 'want-to-play' }, ...alphabetical, newest, oldest];
    case 'all-time': return [{ label: 'RAWG community ranking', value: 'default' }, { ...verdict, label: 'Verdict Top 250' }];
    case 'popular-in-year': return [verdict,{ label: 'RAWG community ranking', value: 'default' }, reviews, ...alphabetical, newest, oldest, added];
    case 'recent': return [{ label: 'Player interest by reviews', value: 'default' }, verdict, ...alphabetical, newest, oldest, added];
    case 'genre': return [{ label: 'Popularity by reviews', value: 'default' }, verdict, ...alphabetical, newest, oldest, added];
  }
}

export function defaultExploreSort(type: RawgListType): ExploreSort {
  if (type === 'popular-in-year') return 'rating';
  return 'default';
}

export function normalizeExploreSort(type: RawgListType, value: string): ExploreSort | null {
  if ((type === 'best-of-year' || type === 'genre') && value === 'popular' || type === 'recent' && value === 'popular') return 'default';
  return exploreSortOptions(type).find(option => option.value === value)?.value ?? null;
}

// Until July, the latest full year is the useful "best of the year" list.
export function bestOfYear(now = new Date()) {
  return now.getUTCFullYear() - (now.getUTCMonth() < 6 ? 1 : 0);
}

export function parseExploreFilters(get: (key: string) => string | null, currentYear = new Date().getUTCFullYear()) {
  const getInt = (key: string, fallback: number) => {
    const value = get(key);
    return value && Number.isFinite(Number(value)) ? Math.floor(Number(value)) : fallback;
  };
  const requestedType = get('type') ?? '';
  const type = (EXPLORE_TYPES.has(requestedType) ? requestedType : 'best-of-year') as RawgListType;
  // Accept the plain name too. "rpg" used to fall back to Action in silence.
  const genreName = (get('genre') ?? '').toLowerCase();
  const requestedGenre = genreName === 'rpg' ? 'role-playing-games-rpg' : genreName;
  const requestedPlatform = get('platform') ?? '';
  return {
    type,
    page: Math.max(1, Math.min(EXPLORE_MAX_PAGE, getInt('page', 1))),
    pageSize: EXPLORE_PAGE_SIZES.find(n => String(n) === get('pageSize')) ?? EXPLORE_PAGE_SIZE,
    year: Math.max(1970, Math.min(currentYear, getInt('year', currentYear - 1))),
    genre: Object.hasOwn(EXPLORE_GENRES, requestedGenre) ? requestedGenre : 'action',
    platform: EXPLORE_PLATFORMS.has(requestedPlatform) ? requestedPlatform : '',
    sort: normalizeExploreSort(type, get('sort') ?? defaultExploreSort(type)) ?? defaultExploreSort(type),
  };
}

export function exploreFilterKey({ type, page, pageSize, year, genre, sort, platform }: ReturnType<typeof parseExploreFilters>) {
  return [type, page, pageSize, type === 'popular-in-year' ? year : '', type === 'genre' ? genre : '', sort, platform].join('|');
}

// Keep the selected family or exact platform when crossing discovery modes.
export function discoveryLink(href: string, platform: string) {
  if (!EXPLORE_PLATFORMS.has(platform)) return href;
  if (href.startsWith('/explore?')) {
    const query = new URLSearchParams(href.slice('/explore?'.length));
    query.set('platform',platform);
    return '/explore?' + query.toString();
  }
  if (!href.startsWith('/search?')) return href;
  const [path, hash] = href.split('#');
  const query = new URLSearchParams(path.slice('/search?'.length));
  if (query.get('sort') === 'most-reviewed' && ['iOS', 'Android'].includes(platform)) return href;
  query.set('platform',platform);
  return '/search?' + query.toString() + (hash ? '#' + hash : '');
}

export function visibleExploreSorts(type: RawgListType, data?: RawgListResponse) {
  const options = exploreSortOptions(type);
  // A fallback describes the current result only. Never offer it as a
  // separate sort that the next healthy request cannot reproduce.
  if (type === 'genre' && data?.fallbackOrder === 'browse') {
    return options.map(option => option.value === 'default' ? { ...option, label: 'Browse order' } : option);
  }
  if (type !== 'best-of-year' || !data) return options;
  if (data.fallbackOrder === 'reviews') {
    return options.filter(option => option.value !== 'want-to-play')
      .map(option => option.value === 'default' ? { ...option, label: 'Review count' } : option);
  }
  const metrics = data.interestMetrics;
  return options.filter(({ value }) => {
    if (value === 'want-to-play') return metrics?.wantToPlay && (!metrics.additions || metrics.distinct);
    if (value === 'default') return metrics?.additions;
    return true;
  });
}

export const EXPLORE_CHART_SORTS = ['top-rated', 'highest-rated', 'hidden-gems', 'most-reviewed', 'trending', 'upcoming'];
export function isExploreChart(params: Record<string, string | string[] | undefined>) {
  return params.type === undefined && params.tab === undefined &&
    typeof params.sort === 'string' && EXPLORE_CHART_SORTS.includes(params.sort);
}

export function discoveryGroups({ platform }: { platform: string }, charts: boolean) {
  const link = (label: string, href: string) => ({ label, href: discoveryLink(href, platform) });
  const chartScope = platform !== 'Android' && platform !== 'iOS';
  return [
    { title: 'Charts', links: [
      link('Verdict Picks', '/explore?sort=top-rated'),
      ...(charts && chartScope ? [
        link('Highest Rated', '/explore?sort=highest-rated'),
        link('Hidden Gems', '/explore?sort=hidden-gems'),
        link('Most Reviewed', '/explore?sort=most-reviewed'),
      ] : []),
    ] },
    { title: 'Steam activity', links: [
      link('Trending Up', '/explore?sort=trending'),
      link('Most Played', '/explore?sort=trending&activity=popular'),
    ] },
    { title: 'Releases and studios', links: [
      link('Upcoming by date', '/explore?sort=upcoming'),
      ...(charts ? [link('Game developers', '/developers')] : []),
    ] },
  ];
}
