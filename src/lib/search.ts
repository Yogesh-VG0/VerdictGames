import { searchSpelling } from './utils/catalogue-spelling.mjs';
import { chartFields, chartFilters, validChartFilters } from "@/lib/utils/chart-filters.mjs";
import type { ChartFilters, MonetizationType, Platform, SearchFilters, SortOption } from "@/lib/types";
import { SEARCH_GENRE_OPTIONS } from "@/lib/utils/search-genres.mjs";
export { SEARCH_GENRE_OPTIONS };

export type SearchBrowseTab = "games" | "deals" | "free" | "subscriptions";
export const TOP_RATED_DESCRIPTION = "Confidence-weighted picks based on reviews, critic coverage, release age and player activity.";
export const MINIMUM_REVIEW_COUNTS = ['100', '1000', '10000'] as const;
export const DISCOVERY_MODES = [
  { key: 'co-op', label: 'Co-op' },
  { key: 'multiplayer', label: 'Multiplayer' },
] as const;
export const DISCOVERY_CURSOR = /^[a-f0-9]{64}\.[1-9]\d{0,15}$/;
export const ACTIVITY_MODES = [
  { key: 'popular', label: 'Popular Now', description: 'Steam player counts observed in the past 24 hours.' },
  { key: 'rising', label: 'Trending Up', description: 'Steam player growth observed in the past 24 hours. The estimated baseline uses the closest available count 21–27 hours before each observation.' },
  { key: 'past', label: 'Past Momentum', description: 'Earlier qualifying Steam player growth observed within seven days.' },
  { key: 'established', label: 'Established Popularity', description: 'Games with substantial Steam review history.' },
  { key: 'editorial', label: "Editor's Pick", description: 'Editorial selections.' },
] as const;
export type ActivityMode = typeof ACTIVITY_MODES[number]['key'];
export const SITE_SEARCH_EVENT = 'verdict:site-search';
export const BROWSE_QUERY_EVENT = 'verdict:browse-query';

export interface SearchGamesState extends ChartFilters {
  query: string;
  platform: Platform | "All";
  genre: string;
  year: string;
  monetization: MonetizationType | "All";
  sort: SortOption;
  activity?: ActivityMode;
  minReviews?: string;
  mode?: string;
  after?: string;
  discoveryError?: string;
  page: number;
}

export interface SearchPageState {
  browseTab: SearchBrowseTab;
  games: SearchGamesState;
}

type SearchParamRecord = Record<string, string | string[] | undefined>;

type SearchParamSource =
  | URLSearchParams
  | SearchParamRecord
  | { get(name: string): string | null }
  | null
  | undefined;

const VALID_BROWSE_TABS = new Set<SearchBrowseTab>(["games", "deals", "free", "subscriptions"]);
export const CHART_SORTS = [
  { value: 'highest-rated', label: 'Highest Rated', description: 'Released games with at least 100 reviews, ordered by Verdict score and then review count.' },
  { value: 'most-reviewed', label: 'Most reviewed', description: 'Released games with at least 100 reviews, ordered by the review count used for scoring. Historical listings of reassigned Steam apps are excluded.' },
  { value: 'hidden-gems', label: 'Hidden gems', description: 'Released games scoring at least 80 with 100 to 999 reviews, ordered by Verdict score.' },
] as const;
export const chartFor = (sort: SortOption) => CHART_SORTS.find(chart => chart.value === sort);

// A corrected identity can change a card between index publication and hydration.
// Reject the page if it no longer supports the published order.
export function matchesChartPage(sort: SortOption, year: string | undefined,
  games: readonly { id: string, reviewCount: number, verdictScore?: number, releaseDate: string, isProvisional?: boolean }[], proof?:readonly (readonly number[]|undefined)[]) {
  return games.every((game, i) => {
    const score = game.verdictScore ?? 0;
    if (game.isProvisional || !Number.isFinite(score) || score <= 0 || score > 100 ||
        !Number.isSafeInteger(game.reviewCount) || game.reviewCount < 100 ||
        (year && !game.releaseDate.startsWith(year + '-')) ||
        (sort === 'hidden-gems' && (score < 80 || game.reviewCount >= 1000))) return false;
    if (proof) {
      const row=proof[i];
      return sort==='highest-rated' && row?.length===3 && Number.isSafeInteger(row[0]) && row[0]>0 &&
        score===row[1] && game.reviewCount===row[2] && (!i || row[0]>(proof[i-1]?.[0]??Infinity));
    }
    if (!i) return true;
    const prior = games[i - 1];
    const rating = (prior.verdictScore ?? 0) - score;
    const volume = prior.reviewCount - game.reviewCount;
    const difference = sort === 'most-reviewed' ? volume || rating : rating || volume;
    return difference > 0 || (difference === 0 && prior.id.localeCompare(game.id) < 0);
  });
}
const VALID_SORTS = new Set<SortOption>(["relevance", "newest", "upcoming", "recently-added", "top-rated", "trending", "catalogue-rank", ...CHART_SORTS.map(chart => chart.value)]);
const VALID_PLATFORMS = new Set<Platform | "All">([
  "All",
  "PC",
  "PlayStation 5",
  "PlayStation 4",
  "Xbox Series X|S",
  "Xbox One",
  "Nintendo Switch",
  "Nintendo Switch 2",
  "Android",
  "iOS",
  "macOS",
  "Linux",
]);
const VALID_MONETIZATION = new Set<MonetizationType | "All">([
  "All",
  "Free",
  "Paid",
  "Free with IAP",
  "Free with Ads",
  "Subscription",
  "Unknown",
]);
const INDEXABLE_SORTS = new Set<SortOption>(["relevance", "newest", "upcoming", "recently-added", "top-rated", "trending"]);
const SEARCH_GENRE_LOOKUP = new Map(
  SEARCH_GENRE_OPTIONS.map((genre) => [normalizeGenreKey(genre), genre])
);

export const DEFAULT_SEARCH_GAMES_STATE: SearchGamesState = {
  query: "",
  platform: "All",
  genre: "",
  year: "",
  monetization: "All",
  sort: "relevance",
  page: 1,
};

export const DEFAULT_SEARCH_PAGE_STATE: SearchPageState = {
  browseTab: "games",
  games: DEFAULT_SEARCH_GAMES_STATE,
};

function isSearchParamRecord(source: SearchParamSource): source is SearchParamRecord {
  return typeof source === "object"
    && source !== null
    && !(source instanceof URLSearchParams)
    && !(("get" in source) && typeof source.get === "function");
}

function readParam(source: SearchParamSource, key: string): string | undefined {
  if (!source) {
    return undefined;
  }

  if (source instanceof URLSearchParams) {
    return source.get(key) ?? undefined;
  }

  if (typeof source === "object" && "get" in source && typeof source.get === "function") {
    return source.get(key) ?? undefined;
  }

  if (!isSearchParamRecord(source)) {
    return undefined;
  }

  const value = source[key];
  return Array.isArray(value) ? value[0] : value;
}

function sanitizeSearchQuery(query: string | null | undefined): string {
  return (query ?? "").normalize("NFC")
    .replace(/[%_(),.;'"\\|{}\[\]]/g, "")
    .replace(/[\s\p{Cc}\p{Cf}]+/gu, " ")
    .trim()
    .slice(0, 200)
    .replace(/[\uD800-\uDBFF]$/, "");
}

const NUMBERED_NICKNAMES: Record<string, string> = {
  re: 'Resident Evil', ff: 'Final Fantasy', mgs: 'Metal Gear Solid', dmc: 'Devil May Cry', ds: 'Dark Souls',
};
const SEARCH_NICKNAMES: Record<string, string> = {
  rdr2: 'Red Dead Redemption 2', rdr: 'Red Dead Redemption', botw: 'Breath of the Wild', totk: 'Tears of the Kingdom',
  tlou: 'The Last of Us', tlou2: 'The Last of Us Part II', cod: 'Call of Duty', lol: 'League of Legends', poe: 'Path of Exile',
  poe2: 'Path of Exile 2', dbd: 'Dead by Daylight', bg3: "Baldur's Gate 3", tf2: 'Team Fortress 2', l4d2: 'Left 4 Dead 2',
  hl2: 'Half-Life 2', cp2077: 'Cyberpunk 2077', nfs: 'Need for Speed', kcd2: 'Kingdom Come Deliverance II', e33: 'Clair Obscur', ow: 'Overwatch', ow2: 'Overwatch 2', hots: 'Heroes of the Storm',
};

export function expandGameSearchAlias(query: string): string {
  if (/^nier(?:\s*:\s*|\s+)automata$/i.test(query.trim())) return 'NieR:Automata';
  const compact = query.trim().toLowerCase().replace(/[\s:-]+/g, '');
  if (compact === 'pubg' || compact === 'pubgbattlegrounds') return 'PlayerUnknown';
  if (compact === 'csgo') return 'Global Offensive';
  const spelling = searchSpelling(query);
  if (spelling) return spelling;
  if (compact === 'cs2') return 'Counter Strike 2';
  const known = SEARCH_NICKNAMES[compact];
  if (known) return known;
  const numbered = /^(re|ff|mgs|dmc|ds)(\d{1,2})$/.exec(compact);
  if (numbered) return NUMBERED_NICKNAMES[numbered[1]] + ' ' + numbered[2];
  const gta = /^(?:gta)([3456]|iii|iv|v|vi|sanandreas|vicecity)?$/.exec(compact);
  if (!gta) return query;
  const sequel = ({ '3': 'III', '4': 'IV', '5': 'V', '6': 'VI', sanandreas: 'San Andreas', vicecity: 'Vice City' } as Record<string, string>)[gta[1]] ?? gta[1]?.toUpperCase();
  return sequel ? 'Grand Theft Auto ' + sequel : 'Grand Theft Auto';
}

function normalizeBrowseTab(value: string | null | undefined): SearchBrowseTab {
  return VALID_BROWSE_TABS.has((value ?? "") as SearchBrowseTab) ? (value as SearchBrowseTab) : "games";
}

function normalizePlatform(value: string | null | undefined): Platform | "All" {
  return VALID_PLATFORMS.has((value ?? "") as Platform | "All") ? (value as Platform | "All") : "All";
}

function normalizeMonetization(value: string | null | undefined): MonetizationType | "All" {
  return VALID_MONETIZATION.has((value ?? "") as MonetizationType | "All") ? (value as MonetizationType | "All") : "All";
}

function normalizeSort(value: string | null | undefined): SortOption {
  return VALID_SORTS.has((value ?? "") as SortOption) ? (value as SortOption) : "relevance";
}

function normalizePage(value: number | string | null | undefined, max = 100): number {
  const candidate = typeof value === "number" ? value : /^\d+$/.test(value ?? "") ? Number(value) : 1;
  if (!Number.isSafeInteger(candidate) || candidate < 1) {
    return 1;
  }

  return Math.min(candidate, max);
}

function normalizeYear(value: string | null | undefined): string {
  const candidate = (value ?? "").trim();
  const year = Number(candidate);
  return /^\d{4}$/.test(candidate) && year >= 1970 && year <= new Date().getUTCFullYear() + 5 ? candidate : "";
}

function normalizeGenreKey(value: string | null | undefined): string {
  return (value ?? "")
    .trim()
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .toLowerCase();
}

function normalizeGenre(value: string | null | undefined): string {
  const candidate = (value ?? "").trim().slice(0, 80);
  if (!candidate) {
    return "";
  }

  return SEARCH_GENRE_LOOKUP.get(normalizeGenreKey(candidate)) ?? "";
}

function appendGamesParams(params: URLSearchParams, games: SearchGamesState) {
  if (games.query) {
    params.set("q", games.query);
  }

  if (games.platform !== "All") {
    params.set("platform", games.platform);
  }

  if (games.genre) {
    params.set("genre", games.genre);
  }

  if (games.year) {
    params.set("year", games.year);
  }

  if (games.monetization !== "All") {
    params.set("monetization", games.monetization);
  }

  if (games.sort !== "relevance") {
    params.set("sort", games.sort);
  }
  if (games.sort === 'trending' && games.activity && games.activity !== 'rising') params.set('activity', games.activity);
  for (const key of chartFields) if (games[key] !== undefined) params.set(key, games[key]);
  if (games.minReviews !== undefined) params.set('minReviews', games.minReviews);
  if (games.mode !== undefined) params.set('mode', games.mode);
  if (games.after !== undefined) params.set('after', games.after);

  if (games.page > 1) {
    params.set("page", String(games.page));
  }
}

export function normalizeSearchGamesState(input: ChartFilters & {
  query?: string | null;
  platform?: string | null;
  genre?: string | null;
  year?: string | null;
  monetization?: string | null;
  sort?: string | null;
  activity?: string | null;
  page?: number | string | null;
  minReviews?: string;
  mode?: string;
  after?: string;
}): SearchGamesState {
  const sort = normalizeSort(input.sort ??
    (input.minReviews !== undefined || input.mode !== undefined ? 'catalogue-rank' : undefined));
  const activity = ACTIVITY_MODES.find(mode => mode.key === input.activity)?.key;
  return {
    query: sanitizeSearchQuery(input.query),
    platform: normalizePlatform(input.platform),
    genre: normalizeGenre(input.genre),
    year: normalizeYear(input.year),
    monetization: normalizeMonetization(input.monetization),
    sort,
    ...(sort === 'trending' && activity && activity !== 'rising' && { activity }),
    ...chartFilters(input),
    ...(input.minReviews !== undefined && { minReviews: input.minReviews }),
    ...(input.mode !== undefined && { mode: input.mode }),
    ...(input.after !== undefined && { after: input.after }),
    page: normalizePage(input.page, sort === 'catalogue-rank' || chartFor(sort) ? 10_000 : sort === 'relevance' && !input.query ? 480 : 100),
  };
}

export function parseSearchPageState(source: SearchParamSource): SearchPageState {
  const state = {
    browseTab: normalizeBrowseTab(readParam(source, "tab")),
    games: normalizeSearchGamesState({
      query: readParam(source, "q"),
      platform: readParam(source, "platform"),
      genre: readParam(source, "genre"),
      year: readParam(source, "year"),
      monetization: readParam(source, "monetization"),
      sort: readParam(source, "sort"),
      activity: readParam(source, "activity"),
      page: readParam(source, "page"),
      ...Object.fromEntries(chartFields.map(key => [key, readParam(source, key)])),
      minReviews: readParam(source, "minReviews"),
      mode: readParam(source, "mode"),
      after: readParam(source, "after"),
    }),
  };
  if (hasDiscoveryScope(state.games)) {
    const keys = [...chartFields, 'minReviews', 'mode', 'after', 'q', 'platform', 'genre', 'year', 'monetization', 'sort', 'activity', 'page', 'tab'];
    const duplicate = keys.some(key => source instanceof URLSearchParams ? source.getAll(key).length > 1
      : isSearchParamRecord(source) && Array.isArray(source[key]) && source[key].length > 1);
    const invalid = Object.entries({ platform: state.games.platform, genre: state.games.genre, year: state.games.year,
      monetization: state.games.monetization, sort: state.games.sort, page: String(state.games.page) })
      .some(([key, value]) => { const raw = readParam(source, key); return raw !== undefined && raw !== value; });
    const tab = readParam(source, 'tab');
    state.games.discoveryError = duplicate || invalid || (tab !== undefined && tab !== 'games') || readParam(source, 'activity') !== undefined ||
      Boolean(readParam(source, 'q')?.trim())
      ? 'The Browse link includes an unsupported filter or value.'
      : discoveryScopeError(state.games);
    state.browseTab = 'games';
  }
  return state;
}

export function hasDiscoveryScope(state: SearchGamesState) {
  return chartFields.some(key => state[key] !== undefined) || state.minReviews !== undefined || state.mode !== undefined || state.after !== undefined || state.sort === 'catalogue-rank' || Boolean(chartFor(state.sort));
}

export function discoveryScopeError(state: SearchGamesState): string | undefined {
  if (!hasDiscoveryScope(state)) return;
  if (chartFields.some(key => state[key] !== undefined) && (!chartFor(state.sort) || !validChartFilters(state, state.year)))
    return 'Use a chart with a valid company, score from 1 to 100 and either one year or an ordered year range.';
  if (state.minReviews !== undefined && !MINIMUM_REVIEW_COUNTS.some(value => value === state.minReviews) ||
    state.mode !== undefined && !DISCOVERY_MODES.some(({ key }) => key === state.mode) ||
    state.minReviews === undefined && state.mode === undefined && !chartFor(state.sort) ||
    (state.after !== undefined && (!DISCOVERY_CURSOR.test(state.after) || !Number.isSafeInteger(Number(state.after.split('.')[1])))) ||
    Boolean(state.after) !== (state.page > 1)) return 'The Browse link includes an invalid review, mode or page filter.';
  if (state.query || (!chartFor(state.sort) && state.sort !== 'catalogue-rank') || state.platform === 'Android' || state.platform === 'iOS') {
    if (chartFor(state.sort)) return 'Clear the search box and select All platforms or a supported desktop or console platform for this chart.';
    return 'Review and game mode filters work with Catalogue Rank, an empty search box and supported desktop or console platforms.';
  }
}

export function searchGamesStateToFilters(state: SearchGamesState): SearchFilters {
  return {
    query: state.query || undefined,
    platform: state.platform,
    genre: state.genre || undefined,
    year: state.year || undefined,
    monetization: state.monetization,
    sort: state.sort,
    ...(state.activity && { activity: state.activity }),
    ...chartFilters(state),
    ...(state.minReviews !== undefined && { minReviews: state.minReviews }),
    ...(state.mode !== undefined && { mode: state.mode }),
    ...(state.after !== undefined && { after: state.after }),
    page: state.page,
  };
}

export function buildSearchPageQueryString(state: SearchPageState): string {
  const params = new URLSearchParams();

  if (state.browseTab !== "games") {
    params.set("tab", state.browseTab);
    return params.toString();
  }

  appendGamesParams(params, state.games);
  return params.toString();
}

export function buildSearchPagePath(state: SearchPageState): string {
  const queryString = buildSearchPageQueryString(state);
  return queryString ? `/search?${queryString}` : "/search";
}

export function buildSearchApiPath(filters: SearchFilters): string {
  const params = new URLSearchParams();
  appendGamesParams(
    params,
    normalizeSearchGamesState({
      query: filters.query ?? null,
      platform: filters.platform ?? null,
      genre: filters.genre ?? null,
      year: filters.year ?? null,
      monetization: filters.monetization ?? null,
      sort: filters.sort ?? null,
      activity: filters.activity ?? null,
      page: filters.page ?? null,
      ...chartFilters(filters),
      minReviews: filters.minReviews,
      mode: filters.mode,
      after: filters.after,
    })
  );

  const queryString = params.toString();
  return queryString ? `/api/search?${queryString}` : "/api/search";
}

export function isIndexableSearchState(state: SearchPageState): boolean {
  if(state.browseTab === "deals" || state.browseTab === "free") return buildSearchPagePath(state) === "/search?tab="+state.browseTab;
  return state.browseTab === "games"
    && state.games.page === 1
    && !state.games.query
    && !hasDiscoveryScope(state.games)
    && state.games.platform === "All"
    && !state.games.genre
    && !state.games.year
    && state.games.monetization === "All"
    && INDEXABLE_SORTS.has(state.games.sort);
}

export function getSearchRobotsRule(state: SearchPageState): "index,follow" | "noindex,follow" {
  return isIndexableSearchState(state) ? "index,follow" : "noindex,follow";
}

export function getSearchSeoCopy(state: SearchPageState): { title: string; description: string } {
  const pageSuffix = state.games.page > 1 ? ` - Page ${state.games.page}` : "";

  if (state.browseTab !== "games") {
    if (state.browseTab === "deals") {
      return {
        title: "Game Deals",
        description: "Browse live game deals and discounts on verdict.games.",
      };
    }

    return {
      title: "Free to Play Games",
      description: "Browse free-to-play and subscription-included games on verdict.games.",
    };
  }

  if (state.games.query) {
    return {
      title: `Search results for \"${state.games.query}\"${pageSuffix}`,
      description: `Search results for \"${state.games.query}\" on verdict.games. Filter by platform, genre, year, price, and verdict score.`,
    };
  }

  if (state.games.platform !== "All" || state.games.genre || state.games.year || state.games.monetization !== "All") {
    return {
      title: `Filtered Game Search${pageSuffix}`,
      description: "Search and filter games by platform, genre, year, price, and verdict score on verdict.games.",
    };
  }

  const chart = chartFor(state.games.sort);
  if (chart) return { title: chart.label + pageSuffix, description: chart.description };
  switch (state.games.sort) {
    case "trending": {
      const mode = ACTIVITY_MODES.find(entry => entry.key === (state.games.activity ?? 'rising'))!;
      return {
        title: `${mode.key==='popular' ? 'Most Played' : mode.label}${pageSuffix}`,
        description: mode.description,
      };
    }
    case "top-rated":
      return {
        title: `Verdict Picks${pageSuffix}`,
        description: TOP_RATED_DESCRIPTION,
      };
    case "newest":
      return {
        title: `New Releases${pageSuffix}`,
        description: "Browse the latest released games on verdict.games.",
      };
    case "upcoming":
      return {
        title: `Upcoming Games${pageSuffix}`,
        description: "Browse upcoming games and future releases on verdict.games.",
      };
    case "recently-added":
      return {
        title: `Recently Added Games${pageSuffix}`,
        description: "Browse the latest games added to verdict.games.",
      };
    default:
      return {
        title: `Search Games${pageSuffix}`,
        description: "Search and filter games by genre, platform, year, and more on verdict.games.",
      };
  }
}
