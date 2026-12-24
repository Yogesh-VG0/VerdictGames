import type { ExploreSort, RawgListType } from '@/lib/api';
import { CANONICAL_PLATFORMS } from '@/lib/utils/platform';

export const EXPLORE_PAGE_SIZE = 20;
export const EXPLORE_PAGE_SIZES = [EXPLORE_PAGE_SIZE, 40] as const;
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
    case 'best-of-year': return [{ label: 'Community interest', value: 'default' },
      { label: 'Want to play', value: 'want-to-play' }, ...alphabetical, newest, oldest];
    case 'all-time': return [{ label: 'RAWG community ranking', value: 'default' }, { ...verdict, label: 'Verdict Top 250' }];
    case 'popular-in-year': return [{ label: 'RAWG community ranking', value: 'default' }, verdict, reviews, ...alphabetical, newest, oldest, added];
    case 'recent': return [{ label: 'Release newest', value: 'default' }, verdict, reviews, ...alphabetical, oldest, added];
    case 'genre': return [{ label: 'Popularity by reviews', value: 'default' }, verdict, ...alphabetical, newest, oldest, added];
  }
}

export function defaultExploreSort(type: RawgListType): ExploreSort {
  if (type === 'popular-in-year') return 'popular';
  return 'default';
}

export function normalizeExploreSort(type: RawgListType, value: string): ExploreSort | null {
  if ((type === 'best-of-year' || type === 'genre') && value === 'popular' || type === 'recent' && value === 'newest') return 'default';
  return exploreSortOptions(type).find(option => option.value === value)?.value ?? null;
}

export function parseExploreFilters(get: (key: string) => string | null, currentYear = new Date().getUTCFullYear()) {
  const getInt = (key: string, fallback: number) => {
    const value = get(key);
    return value && Number.isFinite(Number(value)) ? Math.floor(Number(value)) : fallback;
  };
  const requestedType = get('type') ?? '';
  const type = (EXPLORE_TYPES.has(requestedType) ? requestedType : 'best-of-year') as RawgListType;
  const requestedGenre = get('genre') ?? '';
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

export function discoveryGroups(filters: ReturnType<typeof parseExploreFilters>, currentYear: number, charts: boolean) {
  const { platform, pageSize, type, year, sort } = filters;
  const link = (label: string, href: string, active = false) => ({
    label, href: discoveryLink(href, platform), active,
  });
  const annual = (value: number) => {
    const params = new URLSearchParams({ type: 'popular-in-year', year: String(value) });
    if (pageSize !== EXPLORE_PAGE_SIZE) params.set('pageSize', String(pageSize));
    if (type === 'popular-in-year' && sort !== 'popular') params.set('sort', sort);
    return link(`Best of ${value}${value === currentYear ? ' so far' : ''}`, '/explore?' + params,
      type === 'popular-in-year' && value === year);
  };
  const chartScope = platform !== 'Android' && platform !== 'iOS';
  return [
    { title: 'By year', links: [annual(currentYear), annual(currentYear - 1)] },
    { title: 'Discover', links: [
      link('Upcoming by date', '/search?sort=upcoming'),
      link('Verdict Picks', '/search?sort=top-rated'),
      ...(charts && chartScope ? [
        link('Highest Verdict score', '/search?sort=highest-rated'),
        link('Hidden gems', '/search?sort=hidden-gems'),
      ] : []),
    ] },
    { title: 'Steam activity', links: [
      link('Steam player growth', '/search?sort=trending'),
      link('Recent Steam players', '/search?sort=trending&activity=popular'),
    ] },
    ...(charts ? [{ title: 'Studios', links: [
      link('Game developers', '/developers'),
      link(chartScope ? 'Chart credits' : 'Chart credits · All platforms', '/search?sort=most-reviewed#studios'),
    ] }] : []),
  ];
}
