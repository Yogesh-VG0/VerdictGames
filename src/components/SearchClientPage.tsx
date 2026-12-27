"use client";

import { dealSortOptions, orderDeals, type DealsSortMode } from "@/lib/utils/deal-order";
import { preferredScrollBehavior } from '@/lib/utils/motion';
import { ExploreHeader } from './ExploreNavigation';
import DiscoverySidebar from './DiscoverySidebar';
import LayoutToggle from './ui/LayoutToggle';
import { isExploreChart } from '@/lib/utils/explore-filters';
import { Suspense, use, useState, useEffect, useCallback, useMemo, useRef, useSyncExternalStore } from "react";
import Pagination, { PageLink } from "./ui/Pagination";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { motion, AnimatePresence } from "framer-motion";
import { Calendar, ChevronLeft, ChevronRight, Clock, ExternalLink, Flame, Gamepad2, Gift, RotateCcw, Search as SearchIcon, Sparkles, Tag, Trophy } from "lucide-react";
import StudioPicker from "@/components/StudioPicker";
import FilterChips from "@/components/ui/FilterChips";
import GameGrid from "@/components/GameGrid";
import GameCard, { GameListHeading } from "@/components/GameCard";
import GXDealCard from "@/components/GXDealCard";
import SectionHeader from "@/components/SectionHeader";
import SortDropdown from "@/components/ui/SortDropdown";
import { DiscoveryResultsSkeleton } from "@/components/DiscoveryLoading";
import { OrientedCardImage } from "@/components/CatalogueCardArtwork";
import { PLATFORM_FILTER_OPTIONS, platformFilterIcon } from "@/components/ui/PlatformIcon";
import { searchGames, getGXDeals, getGXFreeToPlay, getGXTopGames } from "@/lib/api";
import type { ChartFilters } from "@/lib/types";
import { chartFilters, chartFields } from "@/lib/utils/chart-filters.mjs";
import { CHART_SORTS, chartFor, ACTIVITY_MODES, TOP_RATED_DESCRIPTION, BROWSE_QUERY_EVENT, buildSearchApiPath, buildSearchPagePath, DISCOVERY_MODES, discoveryScopeError,
  hasDiscoveryScope, MINIMUM_REVIEW_COUNTS, normalizeSearchGamesState, parseSearchPageState, SEARCH_GENRE_OPTIONS,
  SITE_SEARCH_EVENT, searchGamesStateToFilters, type ActivityMode, type SearchBrowseTab, type SearchPageState } from "@/lib/search";
import type { Game, GXDeal, GXFreeGame, GXTopGame, MonetizationType, Platform, SortOption, PaginatedResponse } from "@/lib/types";
import { cn } from "@/lib/utils";

const chartLabels = { developer: 'Developer', publisher: 'Publisher', fromYear: 'From', toYear: 'Through', minScore: 'Minimum score' };

type FreeSubTab = "free" | "subscriptions";



const GX_QUERY_STALE_TIME = 5 * 60 * 1000;
const MONETIZATION_OPTIONS = ["All", "Free", "Paid"] as const;
const RESET_FILTERS_LABEL = "Reset filters";
const RESET_FILTERS_BUTTON_CLASS = "inline-flex items-center gap-1.5 px-4 py-2 text-sm text-accent border border-accent rounded-full hover:bg-accent/10 transition-colors";

function getSearchPageHeader(browseTab: SearchBrowseTab, freeSubTab: FreeSubTab, sort: SortOption, activity: ActivityMode) {
  if (browseTab === "deals") {
    return {
      title: "Game Deals",
      subtitle: "Browse store offers and published discounts by retailer or genre.",
      gradient: "linear-gradient(90deg, #22c55e 0%, #84cc16 50%, #f59e0b 100%)",
      icon: <Tag className="w-6 h-6 text-pixel-green" />,
    };
  }

  if (browseTab === "free") {
    if (freeSubTab === "subscriptions") {
      return {
        title: "Included with Subscription",
        subtitle: "US Game Pass and PlayStation Plus listings. Check the provider for platform and plan availability.",
        gradient: "linear-gradient(90deg, #8b5cf6 0%, #6366f1 50%, #06b6d4 100%)",
        icon: <Gamepad2 className="w-6 h-6 text-accent" />,
      };
    }

    return {
      title: "Free to Play",
      subtitle: "Browse free games across platforms and narrow the list by genre.",
      gradient: "linear-gradient(90deg, #06b6d4 0%, #22c55e 50%, #38bdf8 100%)",
      icon: <Gift className="w-6 h-6 text-pixel-cyan" />,
    };
  }

  switch (sort) {
    case "trending": {
      const mode = ACTIVITY_MODES.find(entry => entry.key === activity)!;
      return {
        title: (mode.key==='popular' ? 'Most Played' : mode.label),
        subtitle: mode.description,
        gradient: "var(--rail-trending)",
        icon: <Flame className="w-6 h-6 text-orange-500" />,
      };
    }
    case "top-rated":
      return {
        title: "Verdict Picks",
        subtitle: TOP_RATED_DESCRIPTION,
        gradient: "var(--rail-picks)",
        icon: <Trophy className="w-6 h-6 text-yellow-500" />,
      };
    case "highest-rated":
    case "most-reviewed":
    case "hidden-gems": {
      const chart = chartFor(sort)!;
      return { title: chart.label, subtitle: chart.description,
        gradient: "linear-gradient(90deg, #facc15, #f97316, #22c55e)", icon: <Trophy className="w-6 h-6 text-yellow-500" /> };
    }
    case "catalogue-rank":
      return {
        title: "Catalogue Rank",
        subtitle: "Games ordered by Verdict score within your selected filters.",
        gradient: "linear-gradient(90deg, #facc15, #f97316, #22c55e)",
        icon: <Trophy className="w-6 h-6 text-yellow-500" />,
      };
    case "newest":
      return {
        title: "New Releases",
        subtitle: "The latest released games, sorted by release date.",
        gradient: "var(--rail-releases)",
        icon: <Sparkles className="w-6 h-6 text-cyan-500" />,
      };
    case "upcoming":
      return {
        title: "Upcoming Games",
        subtitle: "Upcoming releases and games still in Early Access.",
        gradient: "linear-gradient(90deg, #a855f7, #6366f1, #ec4899)",
        icon: <Calendar className="w-6 h-6 text-purple-500" />,
      };
    case "recently-added":
      return {
        title: "Recently Added",
        subtitle: "Latest games added to Verdict — not necessarily new releases.",
        gradient: "linear-gradient(90deg, #3b82f6, #06b6d4, #3b82f6)",
        icon: <Clock className="w-6 h-6 text-blue-500" />,
      };
    default:
      return {
        title: "Browse",
        subtitle: "Search every game, or narrow by platform, genre and year.",
        gradient: "linear-gradient(90deg, #6366f1 0%, #8b5cf6 25%, #a78bfa 50%, #8b5cf6 75%, #6366f1 100%)",
        icon: <SearchIcon className="w-6 h-6 text-accent" />,
      };
  }
}

type YearOptions = {all:number[]; released:number[]; upcoming:number[]};

function YearChoices({ options, scope, selected, extra = [], grouped = false, ...props }: {
  options: SearchClientPageProps['yearOptions']; scope: keyof YearOptions; selected?: string; extra?: number[]; grouped?: boolean;
} & React.SelectHTMLAttributes<HTMLSelectElement>) {
  const available = options && 'then' in options ? use(options) : options;
  const years = [...new Set([...(available?.[scope] ?? []), ...extra])].sort((a,b)=>b-a).map(String);
  const option = (value:string) => <option key={value} value={value}>{value}</option>;
  return <select {...props}>
    <option value="">{grouped ? 'All Years' : 'Any year'}</option>
    {selected && !years.includes(selected) && <option value={selected}>{selected} (selected)</option>}
    {grouped ? [...new Set(years.map(value=>value.slice(0,3)))].map(decade => (
      <optgroup key={decade} label={decade+'0s'}>{years.filter(value=>value.startsWith(decade)).map(option)}</optgroup>
    )) : years.map(option)}
  </select>;
}

function pagePath(state: SearchPageState, explore: boolean) {
  const path = buildSearchPagePath(state);
  return explore ? path.replace(/^\/search/, '/explore') : path;
}

interface SearchClientPageProps {
  explore?: boolean;
  yearOptions?: YearOptions | Promise<YearOptions | undefined>;
  initialState: SearchPageState;
  initialGamesData: PaginatedResponse<Game> | null;
  initialDealsData?: GXDeal[] | null;
  initialFreeData?: GXFreeGame[] | null;
  initialTopGamesData?: GXTopGame[] | null;
}

function getSearchClientPageStateKey(initialState: SearchPageState): string {
  return JSON.stringify(initialState);
}

export default function SearchClientPage({
  explore = false,
  yearOptions,
  initialState,
  initialGamesData,
  initialDealsData,
  initialFreeData,
  initialTopGamesData,
}: SearchClientPageProps) {
  return (
    <SearchClientPageContent
      key={getSearchClientPageStateKey(initialState)}
      explore={explore}
      yearOptions={yearOptions}
      initialState={initialState}
      initialGamesData={initialGamesData}
      initialDealsData={initialDealsData}
      initialFreeData={initialFreeData}
      initialTopGamesData={initialTopGamesData}
    />
  );
}

function readListPreference() {
  try { return sessionStorage.getItem('verdict.browse.layout') === 'list'; }
  catch { return false; }
}
function subscribeToLayout(refresh: () => void) {
  window.addEventListener('pageshow', refresh);
  return () => window.removeEventListener('pageshow', refresh);
}

function SearchClientPageContent({
  explore = false,
  yearOptions,
  initialState,
  initialGamesData,
  initialDealsData,
  initialFreeData,
  initialTopGamesData,
}: SearchClientPageProps) {
  const [browseTab, setBrowseTab] = useState<SearchBrowseTab>(initialState.browseTab);
  const initialList = useSyncExternalStore(subscribeToLayout, readListPreference, () => false);
  const [chosenList, setChosenList] = useState<boolean>();
  const compact = chosenList ?? initialList;
  function chooseLayout(list: boolean) {
    setChosenList(list);
    try {
      sessionStorage.setItem('verdict.browse.layout', list ? 'list' : 'grid');
    } catch { /* Keep the in-memory selection. */ }
  }
  const [query, setQuery] = useState(initialState.games.query);
  const [debouncedQuery, setDebouncedQuery] = useState(initialState.games.query);
  const [platform, setPlatform] = useState<Platform | "All">(initialState.games.platform);
  const [genre, setGenre] = useState(initialState.games.genre);
  const [advanced, setAdvanced] = useState<ChartFilters>(() => chartFilters(initialState.games));
  const [year, setYear] = useState(initialState.games.year);
  const [monetization, setMonetization] = useState<MonetizationType | "All">(initialState.games.monetization);
  const [sort, setSort] = useState<SortOption>(initialState.games.sort);
  const scope = sort === 'upcoming' ? 'upcoming' : ['highest-rated','most-reviewed','hidden-gems','newest','catalogue-rank','top-rated'].includes(sort) ? 'released' : 'all';

  const [activity, setActivity] = useState<ActivityMode>(initialState.games.activity ?? "rising");
  const [page, setPage] = useState(initialState.games.page);
  const [minReviews, setMinReviews] = useState(initialState.games.minReviews);
  const [mode, setMode] = useState(initialState.games.mode);
  const applied = { platform, monetization, genre, year, minReviews, mode, advanced };
  type Selection = typeof applied;
  const [draft, setDraft] = useState<Selection | null>(null);
  const selection = draft ?? applied;
  const [after, setAfter] = useState(initialState.games.after);
  const [invalidLink, setInvalidLink] = useState(initialState.games.discoveryError);
  const [previousDiscoveryPages, setPreviousDiscoveryPages] = useState(() => new Map<string, { page: number; after?: string }>());
  const historyReady = useRef(false);
  const resetGamePage = useCallback(() => {
    setPage(1);
    setAfter(undefined);
    setInvalidLink(undefined);
  }, []);

  const [gxGenre, setGxGenre] = useState<string>("All");
  const [gxPlatform, setGxPlatform] = useState<string>("All");
  const [gxStore, setGxStore] = useState<string>("All");
  const [dealsSortMode, setDealsSortMode] = useState<DealsSortMode>("discount");
  const [freeSubTab, setFreeSubTab] = useState<FreeSubTab>("free");
  const [gxService, setGxService] = useState<string>("All");

  const dealsGenreRef = useRef<HTMLDivElement>(null);
  const freeGenreRef = useRef<HTMLDivElement>(null);

  const scrollContainer = (ref: React.RefObject<HTMLDivElement | null>, direction: "left" | "right") => {
    if (!ref.current) return;
    const scrollAmount = 200;
    ref.current.scrollBy({
      left: direction === "left" ? -scrollAmount : scrollAmount,
      behavior: preferredScrollBehavior(),
    });
  };

  // Preserve the literal input for editing. Only a changed search term
  // needs a timer, a pending indicator or a reset to the first page.
  const normalizedQuery = normalizeSearchGamesState({ query }).query;
  useEffect(() => {
    if (normalizedQuery === debouncedQuery) return;
    const timer = setTimeout(() => {
      setDebouncedQuery(normalizedQuery);
      resetGamePage();
    }, 400);
    return () => clearTimeout(timer);
  }, [debouncedQuery, normalizedQuery, resetGamePage]);

  const normalizedGamesState = useMemo(
    () => normalizeSearchGamesState({ ...advanced, query: debouncedQuery, platform, genre, year, monetization, sort, activity, page, minReviews, mode, after }),
    [advanced, debouncedQuery, platform, genre, year, monetization, sort, activity, page, minReviews, mode, after]
  );
  const discovery = hasDiscoveryScope(normalizedGamesState);
  const discoveryError = invalidLink ?? discoveryScopeError(normalizedGamesState);
  const filters = useMemo(() => searchGamesStateToFilters(normalizedGamesState), [normalizedGamesState]);
  const searchApiPath = useMemo(() => buildSearchApiPath(filters), [filters]);
  const initialSearchApiPath = useMemo(
    () => buildSearchApiPath(searchGamesStateToFilters(initialState.games)),
    [initialState.games]
  );
  const normalizedPagePath = useMemo(
    () => pagePath({ browseTab, games: normalizedGamesState }, explore),
    [browseTab, normalizedGamesState, explore]
  );
  const shouldUseInitialGamesData = browseTab === "games" && searchApiPath === initialSearchApiPath;

  const { data, error, isError, isLoading, isFetching, refetch } = useQuery({
    queryKey: ["search", searchApiPath],
    queryFn: ({ signal }) => searchGames(filters, signal),
    enabled: browseTab === "games" && !discoveryError,
    initialData: shouldUseInitialGamesData ? initialGamesData ?? undefined : undefined,
    staleTime: 30_000,
    gcTime: discovery ? 0 : undefined,
    retry: false,
  });

  const results = discoveryError || (discovery && isError) ? [] : data?.items ?? [];
  const games = sort === 'trending' ? results : results.map(game => game.trendingReason ? { ...game, trendingReason: undefined } : game);
  const totalCount = data?.total ?? 0;

  const totalPages = Math.ceil(totalCount / (data?.pageSize ?? 25));

  const { data: dealsData, isLoading: dealsLoading, isError: dealsError, refetch: retryDeals } = useQuery({
    queryKey: ["gx-deals-browse"],
    queryFn: ({ signal }) => getGXDeals(signal),
    retry: false,
    initialData: browseTab === "deals" ? initialDealsData ?? undefined : undefined,
    staleTime: GX_QUERY_STALE_TIME,
    enabled: browseTab === "deals",
  });

  const { data: freeData, isLoading: freeLoading, isError: freeError, refetch: retryFree } = useQuery({
    queryKey: ["gx-free-browse"],
    queryFn: ({ signal }) => getGXFreeToPlay(signal),
    retry: false,
    initialData: browseTab === "free" ? initialFreeData ?? undefined : undefined,
    staleTime: GX_QUERY_STALE_TIME,
    enabled: browseTab === "free" && freeSubTab === "free",
  });

  const { data: topGamesData, isLoading: topGamesLoading, isError: subscriptionsError, refetch: retrySubscriptions } = useQuery({
    queryKey: ["gx-top-games-browse"],
    queryFn: ({ signal }) => getGXTopGames(signal),
    retry: false,
    initialData: browseTab === "free" ? initialTopGamesData ?? undefined : undefined,
    staleTime: GX_QUERY_STALE_TIME,
    enabled: browseTab === "free" && freeSubTab === "subscriptions",
  });

  const availableStores = useMemo(() => {
    if (!dealsData) return [];
    const set = new Set<string>();
    dealsData.forEach((deal) => {
      if (deal.storeName) set.add(deal.storeName);
    });
    return Array.from(set).sort();
  }, [dealsData]);

  const availableServices = useMemo(() => {
    if (!topGamesData) return [];
    const set = new Set<string>();
    topGamesData.forEach((game) => {
      if (game.serviceName) set.add(game.serviceName);
    });
    return Array.from(set).sort();
  }, [topGamesData]);

  const availableDealsGenres = useMemo(() => {
    if (!dealsData) return [];
    const set = new Set<string>();
    dealsData.forEach((deal) => deal.genres.forEach((candidate) => set.add(candidate)));
    return Array.from(set).sort();
  }, [dealsData]);

  const availableFreeGenres = useMemo(() => {
    const source = freeSubTab === "free" ? freeData : topGamesData;
    if (!source) return [];
    const set = new Set<string>();
    source.forEach((game) => game.genres.forEach((candidate) => set.add(candidate)));
    return Array.from(set).sort();
  }, [freeData, topGamesData, freeSubTab]);

  const filteredDeals = useMemo(() => {
    if (!dealsData) return [];
    const result = dealsData.filter((deal) => {
      if (gxStore !== "All" && deal.storeName !== gxStore) return false;
      if (gxGenre !== "All") {
        const hasGenre = deal.genres.some((candidate) => candidate.toLowerCase().includes(gxGenre.toLowerCase()));
        if (!hasGenre) return false;
      }
      if (gxPlatform !== "All") {
        const hasPlatform = deal.platforms.some((candidate) => candidate.toLowerCase().includes(gxPlatform.toLowerCase()));
        if (!hasPlatform) return false;
      }
      return true;
    });

    return orderDeals(result, dealsSortMode);
  }, [dealsData, gxGenre, gxPlatform, gxStore, dealsSortMode]);
  const listingSorts = dealSortOptions(filteredDeals);
  const activeListingSort = listingSorts.find(option => option.value === dealsSortMode) ?? listingSorts[0];

  const filteredFreeGames = useMemo(() => {
    if (!freeData) return [];
    return freeData.filter((game) => {
      if (gxGenre !== "All") {
        const hasGenre = game.genres.some((candidate) => candidate.toLowerCase().includes(gxGenre.toLowerCase()));
        if (!hasGenre) return false;
      }
      if (gxPlatform !== "All") {
        const hasPlatform = game.platforms.some((candidate) => candidate.toLowerCase().includes(gxPlatform.toLowerCase()));
        if (!hasPlatform) return false;
      }
      return true;
    });
  }, [freeData, gxGenre, gxPlatform]);

  const filteredSubscriptionGames = useMemo(() => {
    if (!topGamesData) return [];
    return topGamesData.filter((game) => {
      if (gxService !== "All" && game.serviceName !== gxService) return false;
      if (gxGenre !== "All") {
        const hasGenre = game.genres.some((candidate) => candidate.toLowerCase().includes(gxGenre.toLowerCase()));
        if (!hasGenre) return false;
      }
      if (gxPlatform !== "All") {
        const hasPlatform = game.platforms.some((candidate) => candidate.toLowerCase().includes(gxPlatform.toLowerCase()));
        if (!hasPlatform) return false;
      }
      return true;
    });
  }, [topGamesData, gxGenre, gxPlatform, gxService]);

  const handleFreeSubTabChange = (tab: FreeSubTab) => {
    setFreeSubTab(tab);
    setGxGenre("All");
    setGxPlatform("All");
    setGxService("All");
  };

  useEffect(() => {
    const initial = !historyReady.current;
    historyReady.current = true;
    const currentPath = `${window.location.pathname}${window.location.search}`;
    if (!invalidLink && currentPath !== normalizedPagePath) {
      if (initial) window.history.replaceState(window.history.state, "", normalizedPagePath);
      else window.history.pushState(window.history.state, "", normalizedPagePath);
    }
    window.dispatchEvent(new Event(BROWSE_QUERY_EVENT));
  }, [invalidLink, normalizedPagePath]);

  useEffect(() => {
    const restore = () => {
      if (window.location.pathname !== (explore ? '/explore' : '/search')) return;
      if (explore && !isExploreChart(Object.fromEntries(new URLSearchParams(window.location.search)))) return;
      const state = parseSearchPageState(new URLSearchParams(window.location.search));
      const games = state.games;
      const path = pagePath(state, explore);
      if (!games.discoveryError && `${window.location.pathname}${window.location.search}` !== path) window.history.replaceState(window.history.state, "", path);
      setDraft(null);
      setBrowseTab(state.browseTab);
      setQuery(games.query);
      setDebouncedQuery(games.query);
      setPlatform(games.platform);
      setGenre(games.genre);
      setAdvanced(chartFilters(games));
      setYear(games.year);
      setMonetization(games.monetization);
      setSort(games.sort);
      setActivity(games.activity ?? 'rising');
      setPage(games.page);
      setMinReviews(games.minReviews);
      setMode(games.mode);
      setAfter(games.after);
      setInvalidLink(games.discoveryError);
    };
    const submitSiteSearch = (event: Event) => {
      const value = (event as CustomEvent<unknown>).detail;
      if (typeof value !== 'string') return;
      const { query: nextQuery } = normalizeSearchGamesState({ query: value });
      setBrowseTab('games');
      setSort('relevance');
      setAdvanced({});
      setMode(undefined);
      setMinReviews(undefined);
      setPlatform('All');
      setMonetization('All');
      setGenre('');
      setYear('');
      setDraft(null);
      setQuery(nextQuery);
      setDebouncedQuery(nextQuery);
      resetGamePage();
    };
    window.addEventListener('popstate', restore);
    window.addEventListener(SITE_SEARCH_EVENT, submitSiteSearch);
    return () => {
      window.removeEventListener('popstate', restore);
      window.removeEventListener(SITE_SEARCH_EVENT, submitSiteSearch);
    };
  }, [resetGamePage, explore]);

  const isInitialLoad = browseTab === "games" && !data && (isLoading || isFetching);
  const isResultsRefreshing = browseTab === "games" && !!data && isFetching;
  const searchErrorMessage = discoveryError ?? (browseTab === "games" && isError
    ? error instanceof Error
      ? error.message
      : "Failed to load search results."
    : null);
  const activeGameFilters = Boolean(debouncedQuery || platform !== 'All' || genre || year || monetization !== 'All' ||
    minReviews || mode || chartFields.some(key => advanced[key]) || (!explore && discovery));
  const activeActivity = ACTIVITY_MODES.find(mode => mode.key === activity);
  const pageHeader = useMemo(() => getSearchPageHeader(browseTab, freeSubTab, sort, activity), [browseTab, freeSubTab, sort, activity]);
  function scopedHref(href:string) {
    if (!href.startsWith('/explore?')) return href;
    const params = new URLSearchParams(href.split('?')[1]);
    const target = parseSearchPageState(params).games;
    const scoped = chartFor(target.sort) && chartFor(sort) ? { ...normalizedGamesState, page: 1, after: undefined } : {
      ...target, genre, monetization, year: (target.sort === 'upcoming') === (sort === 'upcoming') ? year : '',
    };
    return pagePath({ browseTab: 'games', games: { ...scoped, sort: target.sort, activity: target.activity } }, true);
  }
  const clearGameFilters = () => {
    setQuery('');
    setDebouncedQuery('');
    setPlatform('All');
    setGenre('');
    setAdvanced({});
    setYear('');
    setMonetization('All');
    setMinReviews(undefined);
    setMode(undefined);
    if (!explore && (sort === 'catalogue-rank' || chartFor(sort))) setSort('relevance');
    resetGamePage();
  };
  const changeDiscoveryFilter = (key: 'reviews' | 'mode', value: string) => {
    const remaining = key === 'reviews' ? mode : minReviews;
    (key === 'reviews' ? setMinReviews : setMode)(value || undefined);
    if (!chartFor(sort)) setSort(value || remaining ? 'catalogue-rank' : 'relevance');
    resetGamePage();
  };
  function selectionSort(next: Selection) {
    if (chartFor(sort)) return sort;
    if (next.minReviews || next.mode) return 'catalogue-rank';
    return sort === 'catalogue-rank' ? 'relevance' : sort;
  }
  function commitSelection(next: Selection) {
    setPlatform(next.platform);
    setMonetization(next.monetization);
    setGenre(next.genre);
    setYear(next.year);
    setAdvanced(next.advanced);
    setMinReviews(next.minReviews);
    setMode(next.mode);
    setSort(selectionSort(next));
    resetGamePage();
  }
  function selectFilter(change: Partial<Selection>) {
    const next = { ...selection, ...change };
    if (draft) setDraft(next);
    else commitSelection(next);
  }
  function chartInput(key: keyof ChartFilters) {
    if (!draft) return { defaultValue: advanced[key] ?? '' };
    return {
      value: draft.advanced[key] ?? '',
      onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
        const next = chartFilters({ ...draft.advanced, [key]: event.currentTarget.value || undefined });
        selectFilter({ advanced: next, year: next.fromYear || next.toYear ? '' : draft.year });
      },
    };
  }
  const draftError = draft && discoveryScopeError({
    ...draft.advanced, query: debouncedQuery, platform: draft.platform, genre: draft.genre, year: draft.year,
    monetization: draft.monetization, sort: selectionSort(draft), activity, page: 1,
    minReviews: draft.minReviews, mode: draft.mode,
  });
  const gamePageHref = (page: number, after?: string) =>
    pagePath({ browseTab, games: { ...normalizedGamesState, page, after } }, explore);
  const moveDiscoveryPage = (nextPage: number, cursor?: string) => {
    setPage(nextPage);
    setAfter(cursor);
    window.scrollTo({ top: 0, behavior: preferredScrollBehavior() });
  };
  const activeFilters = [
    ...chartFields.map(key => ({
      name: chartLabels[key],
      value: advanced[key] && chartLabels[key] + ' ' + advanced[key],
      clear: () => setAdvanced(chartFilters({ ...advanced, [key]: undefined })),
    })),
    { name: 'Platform', value: platform !== 'All' && (PLATFORM_FILTER_OPTIONS.find(item => item.value === platform)?.label ?? platform), clear: () => setPlatform('All') },
    { name: 'Price', value: monetization !== 'All' && monetization, clear: () => setMonetization('All') },
    { name: 'Genre', value: genre, clear: () => setGenre('') },
    { name: 'Year', value: year, clear: () => setYear('') },
    { name: 'Minimum reviews', value: minReviews && Number(minReviews).toLocaleString('en-US') + '+ reviews', clear: () => changeDiscoveryFilter('reviews', '') },
    { name: 'Game mode', value: DISCOVERY_MODES.find(item => item.key === mode)?.label, clear: () => changeDiscoveryFilter('mode', '') },
  ].filter(filter => filter.value);
  const activeFilterCount = activeFilters.length;
  const previousDiscoveryPage = data?.previousCursor && !searchErrorMessage
    ? { page: page-1, after: data.previousCursor } : previousDiscoveryPages.get(searchApiPath);
  const nextCursor = discovery && !searchErrorMessage ? data?.nextCursor : undefined;
  const discoveryPagination = discovery && (page > 1 || nextCursor) && (
    <nav aria-label="Filtered game pages" className="flex flex-wrap items-center justify-center gap-2 pt-8">
      {page > 1 && <PageLink className={RESET_FILTERS_BUTTON_CLASS} href={gamePageHref(1)} rel={page===2 ? 'prev' : undefined}
        onNavigate={() => moveDiscoveryPage(1)}>{page===2?'Previous':'First page'}</PageLink>}
      {page > 2 && previousDiscoveryPage && <PageLink className={RESET_FILTERS_BUTTON_CLASS}
        href={gamePageHref(previousDiscoveryPage.page, previousDiscoveryPage.after)} rel="prev"
        onNavigate={() => moveDiscoveryPage(previousDiscoveryPage.page, previousDiscoveryPage.after)}>Previous</PageLink>}
      <span aria-current="page" className="text-sm tabular-nums">Page {page}</span>
      {nextCursor && <PageLink className={RESET_FILTERS_BUTTON_CLASS} rel="next" href={gamePageHref(page + 1, nextCursor)} onNavigate={() => {
        const nextPath = buildSearchApiPath({ ...filters, page: page + 1, after: nextCursor });
        setPreviousDiscoveryPages(previous => {
          const retained = previous.size < 100 ? new Map(previous) : new Map<string, { page: number; after?: string }>();
          return retained.set(nextPath, { page, after });
        });
        moveDiscoveryPage(page + 1, nextCursor);
      }}>Next</PageLink>}
    </nav>
  );

  const totalLabel = data && !searchErrorMessage && (!discovery || data.totalIsExact)
    ? `${totalCount.toLocaleString('en-US')} ${totalCount === 1 ? 'game' : 'games'}` : undefined;
  const sortControl = (id: string, className?: string) => (
            <SortDropdown
              id={id}
              className={className}
              name="sort"
              options={[
                { label: query.trim() ? "Relevance" : "Default", value: "relevance" as SortOption },
                { label: "Newest Released", value: "newest" as SortOption },
                { label: "Upcoming", value: "upcoming" as SortOption },
                { label: "Recently Added", value: "recently-added" as SortOption },
                { label: "Verdict Picks", value: "top-rated" as SortOption },
                { label: "Player activity", value: "trending" as SortOption },
                ...(process.env.NEXT_PUBLIC_VERDICT_CHARTS === '1' ? CHART_SORTS : CHART_SORTS.filter(chart => chart.value === sort)),
                ...(minReviews || mode ? [{ label: 'Catalogue Rank', value: 'catalogue-rank' as const }] : []),
              ]}
              selected={sort}
              onChange={(value) => {
                if (!chartFor(value) && value !== 'catalogue-rank') {
                  setMinReviews(undefined);
                  setMode(undefined);
                }
                if (!chartFor(value)) setAdvanced({});
                setSort(value);
                if (value === 'trending' && sort !== 'trending') setActivity('popular');
                resetGamePage();
              }}
            />
  );

  const resetDealsFilters = useCallback(() => {
    setGxGenre("All");
    setGxPlatform("All");
    setGxStore("All");
  }, []);

  const resetFreeFilters = useCallback(() => {
    setGxGenre("All");
    setGxPlatform("All");
  }, []);

  const resetSubscriptionFilters = useCallback(() => {
    setGxGenre("All");
    setGxPlatform("All");
    setGxService("All");
  }, []);

  return (
    <div className={cn("max-w-[1400px] mx-auto px-4 overflow-x-clip page-enter",
      "sm:px-6 py-2.5 sm:py-6 space-y-2.5 sm:space-y-4")}>
      {explore ? <ExploreHeader title={pageHeader.title} count={totalLabel}
        description={sort === 'highest-rated' ? 'Verdict score with at least 100 qualifying reviews.'
          : sort === 'top-rated' ? 'High scores, review depth, activity and recency.'
          : sort === 'most-reviewed' ? 'Ordered by qualifying review count.'
          : sort === 'hidden-gems' ? 'Highly rated games with 100–999 qualifying reviews.'
          : sort === 'upcoming' ? 'Upcoming launches in release order.' : undefined}
        platform={platform} sort={sort} activity={activity}
        activeHref={normalizedPagePath} scopedHref={scopedHref} /> :
      <div className="flex flex-wrap items-center gap-x-7 gap-y-2">
        <SectionHeader title={pageHeader.title} gradient={pageHeader.gradient} headingTag="h1" className="mb-0 sm:mb-0" />
        <div role="group" aria-label="Browse collections" className="flex w-full items-center gap-1 rounded-xl border border-border bg-surface p-1 sm:w-auto">
          {([
            { key: "games" as SearchBrowseTab, label: "Games", Icon: Gamepad2, tint: "text-accent" },
            { key: "deals" as SearchBrowseTab, label: "Deals", Icon: Tag, tint: "text-orange-700 dark:text-orange-400" },
            { key: "free" as SearchBrowseTab, label: "Free", Icon: Gift, tint: "text-emerald-700 dark:text-emerald-400" },
          ]).map(({ key, label, Icon, tint }) => (
            <button key={key} type="button" onClick={() => setBrowseTab(key)} aria-pressed={browseTab === key}
              className="inline-flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-lg px-1.5 text-sm font-semibold text-secondary motion-safe:transition-colors hover:bg-surface-2 hover:text-foreground aria-pressed:bg-accent aria-pressed:text-accent-foreground focus-visible:outline-2 focus-visible:outline-accent sm:flex-none sm:px-5">
              <Icon size={17} aria-hidden="true" className={browseTab === key ? undefined : tint} />
              {label}
            </button>
          ))}
        </div>
      </div>}
      {!explore && browseTab === "games" && (
      <div className="min-[1100px]:hidden">
        <div className="relative">
          <svg
            className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-tertiary"
            fill="none"
            viewBox="0 0 24 24"
            strokeWidth={2}
            stroke="currentColor"
          >
            <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-5.197-5.197m0 0A7.5 7.5 0 105.196 5.196a7.5 7.5 0 0010.607 10.607z" />
          </svg>
          <input
            id="search-games-query"
            name="query"
            type="search"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              if (discovery && normalizeSearchGamesState({ query: e.target.value }).query) {
                setMode(undefined);
                setMinReviews(undefined);
                setAdvanced({});
                setSort('relevance');
                resetGamePage();
              }
            }}
            placeholder="Games or studios"
            aria-label="Search games"
            className="w-full h-11 pl-10 pr-14 text-sm rounded-xl border border-border bg-surface-2 text-foreground placeholder:text-tertiary focus:outline-none focus:border-accent/50 focus:ring-1 focus:ring-accent/20 transition-all"
            autoFocus={false}
          />
          {normalizedQuery !== debouncedQuery && (
            <div aria-hidden="true" data-search-pending className="pointer-events-none absolute right-8 top-1/2 -translate-y-1/2">
              <div className="flex gap-0.5">
                <span className="w-1.5 h-1.5 bg-accent rounded-full animate-bounce motion-reduce:animate-none" style={{ animationDelay: "0ms" }} />
                <span className="w-1.5 h-1.5 bg-accent rounded-full animate-bounce motion-reduce:animate-none" style={{ animationDelay: "150ms" }} />
                <span className="w-1.5 h-1.5 bg-accent rounded-full animate-bounce motion-reduce:animate-none" style={{ animationDelay: "300ms" }} />
              </div>
            </div>
          )}
        </div>
      </div>
      )}

      {browseTab === "games" && (
      <div className="discovery-layout">
      <div className={explore ? "min-w-0 lg:sticky lg:top-20 lg:max-h-[calc(100dvh-6rem)] lg:space-y-5 lg:overflow-y-auto lg:[scrollbar-width:thin] lg:[&_.discovery-sidebar]:static! lg:[&_.discovery-sidebar]:max-h-none!" : "contents"}>
            <DiscoverySidebar label="Game filters" count={activeFilterCount} onClear={() => setDraft({ platform: 'All', monetization: 'All', genre: '', year: '', advanced: {}, minReviews: undefined, mode: undefined })}
        draft={{ begin: () => setDraft(applied), cancel: () => setDraft(null), error: draftError || undefined,
          apply: () => {
            if (draft && (Object.keys(applied) as (keyof Selection)[]).some(key => applied[key] !== draft[key])) commitSelection(draft);
            setDraft(null);
          } }}
        chips={activeFilterCount > 0 && (
          <div role="group" aria-label="Active filters" className="flex gap-2 overflow-x-auto scrollbar-hide lg:flex-wrap">
            {activeFilters.map(filter => (
              <button key={filter.name} type="button" aria-label={`Remove ${filter.name.toLowerCase()} filter, ${filter.value}`}
                className="inline-flex min-h-10 shrink-0 items-center gap-2 rounded-full border border-control-border bg-surface-2 px-3 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-accent"
                onClick={event => {
                  const target = event.currentTarget.nextElementSibling ?? event.currentTarget.previousElementSibling;
                  filter.clear();
                  resetGamePage();
                  if (target instanceof HTMLButtonElement) {
                    target.focus();
                  } else {
                    const query = document.getElementById('search-games-query');
                    if (query?.getClientRects().length) query.focus({ preventScroll: true });
                    else document.getElementById('discovery-filters')?.focus();
                  }
                }}>
                <span className="lg:break-all">{filter.value}</span><span aria-hidden="true">×</span>
              </button>
            ))}
          </div>
        )}
        desktopOnly={!explore && <div className="space-y-2">
          <label htmlFor="search-sort" className="block text-xs font-medium text-secondary">Sort</label>
          {sortControl('search-sort')}
        </div>}
        toolbar={<>
          {explore ? <span className="flex-1" /> : <div className="min-w-0 flex-1">
            <label htmlFor="search-sort-bar" className="sr-only">Sort</label>{sortControl('search-sort-bar', 'w-full min-w-0!')}
          </div>}
          <LayoutToggle compact={compact} onChange={chooseLayout} />
        </>}>
        <div className="space-y-2">
          <label className="text-sm text-foreground font-semibold block">
            Platform
          </label>
          <div className="overflow-x-auto scrollbar-hide -mx-4 px-4 sm:mx-0 sm:px-0">
            <FilterChips
              label="Platform"
              options={PLATFORM_FILTER_OPTIONS.filter(option => !chartFor(sort) || !['Android','iOS'].includes(option.value)).map(option => option.value)}
              selected={selection.platform}
              onChange={(value) => {
                selectFilter({ platform: value });
              }}
              labelFn={(value) => PLATFORM_FILTER_OPTIONS.find((option) => option.value === value)?.label ?? value}
              iconFn={(value) => platformFilterIcon(value)}
            />
          </div>
        </div>

        <div className="space-y-2">
          <label className="text-sm text-foreground font-semibold block">
            Price
          </label>
          <div className="overflow-x-auto scrollbar-hide -mx-4 px-4 sm:mx-0 sm:px-0">
            <FilterChips
              label="Price"
              options={MONETIZATION_OPTIONS as unknown as string[]}
              selected={selection.monetization}
              onChange={(value) => {
                selectFilter({ monetization: value as MonetizationType | "All" });
              }}
            />
          </div>
        </div>

        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-1">
          <div className="space-y-2">
            <label htmlFor="search-genre-filter" className="block text-sm text-foreground font-medium">
              Genre
            </label>
            <select
              id="search-genre-filter"
              name="genre"
              value={selection.genre}
              onChange={(e) => {
                selectFilter({ genre: e.target.value });
              }}
              className="vg-select text-sm"
            >
              <option value="">All Genres</option>
              {SEARCH_GENRE_OPTIONS.map((candidate) => (
                <option key={candidate} value={candidate}>
                  {candidate}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-2">
            <label htmlFor="search-year-filter" className="block text-sm text-foreground font-medium">
              Year
            </label>
            <Suspense fallback={<select id="search-year-filter" className="vg-select text-sm" disabled><option>{selection.year || 'Loading years?'}</option></select>}>
            <YearChoices options={yearOptions} scope={scope} selected={selection.year} grouped extra={scope==='upcoming'?data?.upcomingYears:undefined}
              id="search-year-filter"
              name="year"
              value={selection.year}
              onChange={(e) => {
                selectFilter({ year: e.target.value, advanced: e.target.value
                  ? chartFilters({ ...selection.advanced, fromYear: undefined, toYear: undefined }) : selection.advanced });
              }}
              className="vg-select text-sm"
            />
            </Suspense>
          </div>

          {(!explore || chartFor(sort)) && <>
          <div className="space-y-2">
            <label htmlFor="search-review-count" className="block text-sm text-foreground font-medium">
              Minimum reviews
            </label>
            <select id="search-review-count" name="minReviews" value={selection.minReviews ?? ''}
              onChange={event => selectFilter({ minReviews: event.target.value || undefined })} className="vg-select text-sm">
              <option value="">Any review count</option>
              {MINIMUM_REVIEW_COUNTS.map(count => <option key={count} value={count}>{Number(count).toLocaleString('en-US')}+</option>)}
            </select>
          </div>

          <div className="space-y-2">
            <label htmlFor="search-game-mode" className="block text-sm text-foreground font-medium">
              Verified game mode
            </label>
            <select id="search-game-mode" name="mode" value={selection.mode ?? ''}
              onChange={event => selectFilter({ mode: event.target.value || undefined })} className="vg-select text-sm">
              <option value="">Any game mode</option>
              {DISCOVERY_MODES.map(({ key, label }) => <option key={key} value={key}>{label}</option>)}
            </select>
          </div>
          </>}

        </div>
        {chartFor(sort) && process.env.NEXT_PUBLIC_VERDICT_CHARTS === '1' && (
          <details className="rounded-xl border border-border px-4 py-3">
            <summary className="cursor-pointer text-sm font-medium">Company, release range and score</summary>
            <p id="chart-filter-help" className="my-3 text-sm text-secondary">
              Use exact company names. Suggestions come from this page. A range includes both years and replaces the single year.
            </p>
            <form key={draft ? "draft" : JSON.stringify(advanced)} aria-label="Chart filters" aria-describedby="chart-filter-help"
              className="grid gap-3 sm:grid-cols-2 lg:grid-cols-1 items-end"
              onSubmit={event => {
                event.preventDefault();
                if (draft) return;
                const form = new FormData(event.currentTarget);
                const next: ChartFilters = {};
                for (const key of chartFields) {
                  const value = String(form.get(key) ?? '').trim();
                  if (value) next[key] = value;
                }
                if (next.fromYear || next.toYear) setYear('');
                setAdvanced(next);
                resetGamePage();
              }}>
              {chartFields.map(key => <div key={key} className="min-w-0 space-y-1">
                <label className="block text-sm" htmlFor={'chart-' + key}>{chartLabels[key]}</label>
                {key === 'developer' || key === 'publisher' ? <>
                  <input className="vg-select w-full" id={'chart-' + key} name={key} list={key + '-names'}
                    maxLength={120} {...chartInput(key)} placeholder="Any company" />
                  <datalist id={key + '-names'}>{[...new Set(games.map(game => game[key]).filter(Boolean))].sort()
                    .map(name => <option key={name} value={name} />)}</datalist>
                </> : key === 'minScore' ?
                  <input className="vg-select w-full" id={'chart-' + key} name={key} {...chartInput(key)}
                    type="number" min="1" max="100" placeholder="Any score" /> :
                  <Suspense fallback={<select className="vg-select w-full" id={'chart-' + key} disabled><option>{advanced[key] || 'Loading years?'}</option></select>}>
                    <YearChoices options={yearOptions} scope={scope} selected={selection.advanced[key]} className="vg-select w-full"
                      id={'chart-' + key} name={key} {...chartInput(key)} />
                  </Suspense>}
              </div>)}
              {!draft && <button type="submit" className={RESET_FILTERS_BUTTON_CLASS}>Apply chart filters</button>}
            </form>
          </details>
        )}
        {discovery && !chartFor(sort) && <p className="text-sm text-secondary">
          Catalogue Rank orders games by Verdict score. Minimum reviews counts the sample used for scoring. Mode filters include editions with verified support. Coverage varies by game and platform.
        </p>}
        {(activeGameFilters || discoveryError) && <button type="button" className={cn(RESET_FILTERS_BUTTON_CLASS, 'max-lg:hidden')}
          onClick={clearGameFilters}>{explore ? 'Clear filters' : 'Clear search and filters'}</button>}
      </DiscoverySidebar>
      </div>
      <div className="min-w-0 space-y-5">
      {process.env.NEXT_PUBLIC_VERDICT_CHARTS === '1' && chartFor(sort) && !!games.length && !isFetching && !searchErrorMessage && (
        <StudioPicker key={searchApiPath} games={games} select={(role, name) => {
          setAdvanced({ ...advanced, [role]: name });
          resetGamePage();
          const trigger = document.getElementById('discovery-filters');
          if (trigger?.offsetWidth) trigger.focus();
          else document.getElementById(explore ? "search-genre-filter" : "search-sort")?.focus({ preventScroll: true });
        }} />
      )}
      {!explore && process.env.NEXT_PUBLIC_VERDICT_CHARTS === '1' && (sort === 'top-rated' || sort === 'highest-rated') && (
        <nav aria-label="Compare rankings" className="flex flex-wrap items-center gap-2 text-sm text-secondary">
          {sort === 'top-rated' ? "Prefer numerical scores?" : "Looking for activity and review context?"}
          <Link prefetch={false} href={sort === 'top-rated' ? '/search?sort=highest-rated' : '/search?sort=top-rated'}
            className="inline-flex min-h-11 items-center font-medium text-accent hover:underline">
            {sort === 'top-rated' ? 'Highest Rated' : 'Verdict Picks'}
          </Link>
        </nav>
      )}
      {sort === "trending" && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Player activity">
            {ACTIVITY_MODES.filter(mode => mode.key !== 'editorial').map(mode => <button key={mode.key} type="button"
              aria-pressed={activity === mode.key} onClick={() => { setActivity(mode.key); setPage(1); }}
              className={cn('min-h-10 rounded-lg px-3 font-medium focus-visible:outline-2 focus-visible:outline-accent',
                mode.key === 'popular' || mode.key === 'rising' ? 'text-sm' : 'text-xs',
                activity === mode.key ? 'bg-action text-action-foreground' : 'text-secondary hover:bg-surface-2 hover:text-foreground')}>
              {(mode.key==='popular' ? 'Most Played' : mode.label)}
            </button>)}
          </div>
          <details className="text-xs leading-relaxed text-secondary">
            <summary className="w-fit cursor-pointer rounded focus-visible:outline-2 focus-visible:outline-accent">How this ranks</summary>
            <ul className="ml-4 mt-1 list-disc space-y-1">
              {ACTIVITY_MODES.filter(mode => mode.key !== 'editorial').map(mode =>
                <li key={mode.key}><strong>{(mode.key==='popular' ? 'Most Played' : mode.label)}.</strong> {mode.description}</li>
              )}
            </ul>
          </details>
        </div>
      )}

        <AnimatePresence mode="wait">
          {isInitialLoad ? (
            <motion.div
              key="loading"
              role="status"
              aria-label="Loading games"
              aria-busy="true"
              initial={false}
              animate={{ opacity: 1 }}
              exit={undefined}
              transition={{ duration: 0.2 }}
              className="space-y-4"
            >
              <DiscoveryResultsSkeleton compact={compact} />
            </motion.div>
          ) : games.length > 0 ? (
            <motion.div
              key={`results-${searchApiPath}`}
              initial={false}
              animate={{ opacity: 1, y: 0 }}
              exit={undefined}
              transition={{ duration: 0.3 }}
              className="transition-opacity relative"
              aria-busy={isResultsRefreshing}
            >
              {searchErrorMessage && (
                <div className="mb-4 rounded-2xl border border-danger/30 bg-danger/10 px-4 py-3 text-sm text-danger">
                  Browse results could not be refreshed just now. Showing the last successful results.
                </div>
              )}
              {data?.notice && <p role="status" className="mb-4 text-sm text-secondary">{data.notice}</p>}
              <div className={cn("mb-2 flex-wrap items-center gap-2 lg:mb-4 lg:flex", explore && totalLabel && !isResultsRefreshing ? "hidden" : "flex")}>
                <p className="text-xs tabular-nums text-secondary">
                  {discovery ? `${games.length} matching game${games.length === 1 ? '' : 's'}${data?.totalIsExact ? '' : ' on this page'}` :
                    `${(page - 1) * (data?.pageSize ?? 25) + 1}–${Math.min(page * (data?.pageSize ?? 25), totalCount)} of ${totalCount.toLocaleString('en-US')} game${totalCount !== 1 ? 's' : ''}${data?.totalIsExact === false ? ' in this selection' : ''}`}
                </p>
                {isResultsRefreshing && (
                  <div className="w-3.5 h-3.5 border-2 border-accent border-t-transparent rounded-full animate-spin" />
                )}
                <LayoutToggle compact={compact} onChange={chooseLayout} className="ml-auto hidden lg:flex" />
              </div>
              <div className="relative min-h-[260px]">
                {compact ? (
                  <>
                    <details className="mb-3 text-sm text-secondary">
                      <summary className="w-fit cursor-pointer py-2 font-medium text-foreground focus-visible:outline-2 focus-visible:outline-accent">
                        How to read these results
                      </summary>
                      {sort === "relevance" && !query.trim() && data?.totalIsExact === true && !["iOS", "Android"].includes(platform) && (
                        <p className="mb-2">The full catalogue sorts by scoring review count, including games with no reviews. Most Reviewed is a separate chart for released games with at least 100 scoring reviews.</p>
                      )}
                      <p>Scoring reviews show the community sample used for a Verdict. Confidence reflects sample size and source coverage. It does not predict how much you’ll like the game.</p>
                      {sort === "top-rated" && <p className="mt-2">Recent releases and active games can place above older games with higher scores. Ties use review evidence, player count, critic coverage, release date and then game ID.</p>}
                    </details>
                    <div className="game-list overflow-hidden rounded-2xl border border-border bg-surface" data-numbered={!discovery}>
                      <GameListHeading numbered={!discovery} />
                      <ol aria-label="Game results" start={discovery ? undefined : (page - 1) * (data?.pageSize ?? 25) + 1}
                        className="divide-y divide-border">
                        {games.map((game, index) => (
                          <li key={game.id}>
                            <GameCard game={game} variant="compact"
                              position={discovery ? undefined : (page - 1) * (data?.pageSize ?? 25) + index + 1} />
                          </li>
                        ))}
                      </ol>
                    </div>
                  </>
                ) : <GameGrid games={games} columns={5} className="discovery-grid motion-safe:transition-opacity duration-200" />}
              </div>

              {discoveryPagination}
              {!discovery && <Pagination currentPage={page} totalPages={totalPages} pageHref={gamePageHref}
                onPageChange={next => {
                  setPage(next);
                  window.scrollTo({ top: 0, behavior: preferredScrollBehavior() });
                }} />}
              {sort !== 'trending' && (explore || chartFor(sort)) && <details className="mt-6 text-sm text-secondary">
                <summary className="w-fit cursor-pointer py-2 font-medium focus-visible:outline-2 focus-visible:outline-accent">How this ranks</summary>
                <p className="max-w-3xl leading-relaxed">{pageHeader.subtitle}</p>
              </details>}
            </motion.div>
          ) : searchErrorMessage ? (
            <motion.div
              key="error"
              role="alert"
              initial={false}
              animate={{ opacity: 1, y: 0 }}
              exit={undefined}
              transition={{ duration: 0.3 }}
              className="text-center py-16 space-y-4"
            >
              <p className="text-foreground font-semibold text-lg">
                {discoveryError ? 'Adjust your Browse filters' : 'Browse results are temporarily unavailable'}
              </p>
              <p className="text-sm text-secondary max-w-md mx-auto">
                {discoveryError ?? 'We couldn’t load this game list right now. Please try again in a moment.'}
              </p>
              <div className="flex flex-wrap justify-center gap-3">
                {!discoveryError && <button type="button" onClick={() => void refetch()} disabled={isFetching} className={RESET_FILTERS_BUTTON_CLASS}>
                  <RotateCcw className="w-4 h-4" />
                  {isFetching ? "Retrying…" : "Retry"}
                </button>}
                {discoveryError && <button type="button" onClick={clearGameFilters} className={RESET_FILTERS_BUTTON_CLASS}>{explore ? 'Clear filters' : 'Clear search and filters'}</button>}
                {page > 1 && (
                  <button type="button" onClick={resetGamePage} className={RESET_FILTERS_BUTTON_CLASS}>Go to first page</button>
                )}
              </div>
            </motion.div>
          ) : !isLoading ? (
            <motion.div
              key="empty"
              initial={false}
              animate={{ opacity: 1, y: 0 }}
              exit={undefined}
              transition={{ duration: 0.3 }}
              className="text-center py-16 space-y-4"
            >
              <p className="text-foreground font-semibold text-lg">
                {discovery && (nextCursor || page > 1) ? 'No matching games on this page'
                  : page > 1 && totalCount > 0 ? 'There are no results on this page'
                  : activeGameFilters ? 'No games match these filters'
                  : sort === 'trending' ? 'No games currently qualify for ' + (activeActivity?.label ?? 'this activity view')
                  : sort === 'upcoming' ? 'No upcoming games in this selection' : 'No games in this selection'}
              </p>
              {data?.notice && <p role="status" className="text-sm text-secondary">{data.notice}</p>}
              {debouncedQuery && <p className="text-sm text-secondary">Search term &quot;{debouncedQuery}&quot;</p>}
              {discoveryPagination}
              {!discovery && page > 1 && totalCount > 0 ? (
                <button type="button" onClick={() => setPage(1)} className={RESET_FILTERS_BUTTON_CLASS}>Go to first page</button>
              ) : !discovery && activeGameFilters ? (
                <button type="button" onClick={clearGameFilters} className={RESET_FILTERS_BUTTON_CLASS}>{explore ? 'Clear filters' : 'Clear search and filters'}</button>
              ) : sort === 'trending' && activity !== 'popular' ? (
                <button type="button" onClick={() => { setActivity('popular'); setPage(1); }} className={RESET_FILTERS_BUTTON_CLASS}>View Most Played</button>
              ) : null}
            </motion.div>
          ) : null}
        </AnimatePresence>
      </div>
      </div>
      )}

      {browseTab === "deals" && (
        <div>
          <div className="space-y-4 mb-6">
            {availableStores.length > 1 && (
              <div className="space-y-2">
                <label className="text-[10px] uppercase tracking-wider text-tertiary font-medium">
                  Store
                </label>
                <div className="flex gap-2 overflow-x-auto scrollbar-hide pb-1 -mx-4 px-4 sm:mx-0 sm:px-0">
                  <button
                    onClick={() => setGxStore("All")}
                    className={cn(
                      "px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition-all",
                      gxStore === "All"
                        ? "bg-pixel-green/20 text-pixel-green border border-pixel-green/30"
                        : "bg-surface-2 text-secondary hover:text-foreground border border-transparent"
                    )}
                  >
                    All Stores
                  </button>
                  {availableStores.map((store) => (
                    <button
                      key={store}
                      onClick={() => setGxStore(store)}
                      className={cn(
                        "px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition-all",
                        gxStore === store
                          ? "bg-pixel-green/20 text-pixel-green border border-pixel-green/30"
                          : "bg-surface-2 text-secondary hover:text-foreground border border-transparent"
                      )}
                    >
                      {store}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {availableDealsGenres.length > 1 && (
              <div className="space-y-2">
                <label className="text-[10px] uppercase tracking-wider text-tertiary font-medium">
                  Genre
                </label>
                <div className="relative group/scroll">
                  <button
                    onClick={() => scrollContainer(dealsGenreRef, "left")}
                    className="hidden sm:flex absolute left-0 top-1/2 -translate-y-1/2 z-10 w-8 h-8 items-center justify-center bg-background/90 backdrop-blur-sm border border-border rounded-full shadow-lg opacity-0 group-hover/scroll:opacity-100 transition-opacity hover:bg-surface-2"
                    aria-label="Scroll left"
                  >
                    <ChevronLeft className="w-4 h-4 text-foreground" />
                  </button>

                  <div
                    ref={dealsGenreRef}
                    className="flex gap-2 overflow-x-auto scrollbar-hide pb-1 -mx-4 px-4 sm:mx-0 sm:px-0 sm:scroll-smooth"
                  >
                    <button
                      onClick={() => setGxGenre("All")}
                      className={cn(
                        "px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition-all",
                        gxGenre === "All"
                          ? "bg-accent/20 text-accent border border-accent/30"
                          : "bg-surface-2 text-secondary hover:text-foreground border border-transparent"
                      )}
                    >
                      All Genres
                    </button>
                    {availableDealsGenres.map((candidate) => (
                      <button
                        key={candidate}
                        onClick={() => setGxGenre(candidate)}
                        className={cn(
                          "px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition-all",
                          gxGenre === candidate
                            ? "bg-accent/20 text-accent border border-accent/30"
                            : "bg-surface-2 text-secondary hover:text-foreground border border-transparent"
                        )}
                      >
                        {candidate}
                      </button>
                    ))}
                  </div>

                  <button
                    onClick={() => scrollContainer(dealsGenreRef, "right")}
                    className="hidden sm:flex absolute right-0 top-1/2 -translate-y-1/2 z-10 w-8 h-8 items-center justify-center bg-background/90 backdrop-blur-sm border border-border rounded-full shadow-lg opacity-0 group-hover/scroll:opacity-100 transition-opacity hover:bg-surface-2"
                    aria-label="Scroll right"
                  >
                    <ChevronRight className="w-4 h-4 text-foreground" />
                  </button>
                </div>
              </div>
            )}

            <div className="flex items-center justify-between pt-1">
              <span className="text-xs text-tertiary">
                {dealsLoading ? "Loading deals…" : `${filteredDeals.length} listing${filteredDeals.length !== 1 ? "s" : ""} found`}
              </span>
              <select
                id="deals-sort"
                name="dealsSort"
                value={activeListingSort.value}
                onChange={(e) => setDealsSortMode(e.target.value as DealsSortMode)}
                aria-label="Sort deals"
                className="text-xs bg-surface-2 border border-border rounded-lg px-3 py-1.5 text-secondary focus:outline-none focus:border-accent/40"
              >
                {listingSorts.map((option) => (
                  <option key={option.value} value={option.value}>{option.label}</option>
                ))}
              </select>
            </div>
          </div>

          {dealsLoading ? (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-4">
              {Array.from({ length: 12 }).map((_, index) => (
                <div key={index} className="rounded-2xl border border-border bg-surface overflow-hidden">
                  <div className="catalogue-poster-frame bg-surface-2 animate-pulse" />
                  <div className="p-3.5 space-y-2">
                    <div className="h-4 w-3/4 bg-surface-2 rounded animate-pulse" />
                    <div className="h-3 w-1/2 bg-surface-2 rounded animate-pulse" />
                  </div>
                </div>
              ))}
            </div>
          ) : filteredDeals.length > 0 ? (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-4">
              {filteredDeals.map((deal, index) => (
                <motion.div
                  key={deal.id}
                  initial={false}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ delay: Math.min(index * 0.03, 0.5), duration: 0.4 }}
                >
                  <GXDealCard deal={deal} priority={index < 5} />
                </motion.div>
              ))}
            </div>
          ) : (
            <div className="py-16 text-center">
              <Tag className="w-12 h-12 text-tertiary mx-auto mb-3" />
              {dealsError ? <button type="button" onClick={() => void retryDeals()}>Deals are temporarily unavailable. Try again</button> : <p className="text-secondary">No deals match your filters.</p>}
              <button
                onClick={resetDealsFilters}
                className={`${RESET_FILTERS_BUTTON_CLASS} mt-3`}
              >
                <RotateCcw className="w-4 h-4" />
                {RESET_FILTERS_LABEL}
              </button>
            </div>
          )}
          <p className="text-center text-[10px] text-tertiary pt-6">
            Deal data powered by <a href="https://gxcorner.games" target="_blank" rel="noopener noreferrer" className="text-accent underline underline-offset-2">GX Corner</a>
          </p>
        </div>
      )}

      {browseTab === "free" && (
        <div>
          <div className="flex gap-2.5 overflow-x-auto scrollbar-hide pb-1 -mx-4 px-4 sm:mx-0 sm:px-0 mb-4">
            <button
              onClick={() => handleFreeSubTabChange("free")}
              className={cn(
                "flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-medium whitespace-nowrap transition-all",
                freeSubTab === "free"
                  ? "bg-pixel-green/20 text-pixel-green border border-pixel-green/30 shadow-sm"
                  : "bg-surface border border-border text-secondary hover:text-foreground hover:border-border-hover"
              )}
            >
              <Gift className="w-4 h-4" />
              Free Games
            </button>
            <button
              onClick={() => handleFreeSubTabChange("subscriptions")}
              className={cn(
                "flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-medium whitespace-nowrap transition-all",
                freeSubTab === "subscriptions"
                  ? "bg-accent/20 text-accent border border-accent/30 shadow-sm"
                  : "bg-surface border border-border text-secondary hover:text-foreground hover:border-border-hover"
              )}
            >
              <Gamepad2 className="w-4 h-4" />
              Game Pass & PS Plus
            </button>
          </div>

          <div className="space-y-3 mb-6">
            <AnimatePresence mode="wait">
              {freeSubTab === "subscriptions" && availableServices.length > 1 && (
                <motion.div
                  initial={false}
                  animate={undefined}
                  exit={undefined}
                  className="overflow-hidden space-y-2"
                >
                  <label className="text-[10px] uppercase tracking-wider text-tertiary font-medium">
                    Service
                  </label>
                  <div className="flex gap-2 overflow-x-auto scrollbar-hide pb-1 -mx-4 px-4 sm:mx-0 sm:px-0">
                    <button
                      onClick={() => setGxService("All")}
                      className={cn(
                        "px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition-all",
                        gxService === "All"
                          ? "bg-accent/20 text-accent border border-accent/30"
                          : "bg-surface-2 text-secondary hover:text-foreground border border-transparent"
                      )}
                    >
                      All Services
                    </button>
                    {availableServices.map((service) => (
                      <button
                        key={service}
                        onClick={() => setGxService(service)}
                        className={cn(
                          "px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition-all",
                          gxService === service
                            ? "bg-accent/20 text-accent border border-accent/30"
                            : "bg-surface-2 text-secondary hover:text-foreground border border-transparent"
                        )}
                      >
                        {service}
                      </button>
                    ))}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>

            {availableFreeGenres.length > 1 && (
              <div className="space-y-2">
                <label className="text-[10px] uppercase tracking-wider text-tertiary font-medium">
                  Genre
                </label>
                <div className="relative group/scroll">
                  <button
                    onClick={() => scrollContainer(freeGenreRef, "left")}
                    className="hidden sm:flex absolute left-0 top-1/2 -translate-y-1/2 z-10 w-8 h-8 items-center justify-center bg-background/90 backdrop-blur-sm border border-border rounded-full shadow-lg opacity-0 group-hover/scroll:opacity-100 transition-opacity hover:bg-surface-2"
                    aria-label="Scroll left"
                  >
                    <ChevronLeft className="w-4 h-4 text-foreground" />
                  </button>

                  <div
                    ref={freeGenreRef}
                    className="flex gap-2 overflow-x-auto scrollbar-hide pb-1 -mx-4 px-4 sm:mx-0 sm:px-0 sm:scroll-smooth"
                  >
                    <button
                      onClick={() => setGxGenre("All")}
                      className={cn(
                        "px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition-all",
                        gxGenre === "All"
                          ? "bg-accent/20 text-accent border border-accent/30"
                          : "bg-surface-2 text-secondary hover:text-foreground border border-transparent"
                      )}
                    >
                      All Genres
                    </button>
                    {availableFreeGenres.map((candidate) => (
                      <button
                        key={candidate}
                        onClick={() => setGxGenre(candidate)}
                        className={cn(
                          "px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition-all",
                          gxGenre === candidate
                            ? "bg-accent/20 text-accent border border-accent/30"
                            : "bg-surface-2 text-secondary hover:text-foreground border border-transparent"
                        )}
                      >
                        {candidate}
                      </button>
                    ))}
                  </div>

                  <button
                    onClick={() => scrollContainer(freeGenreRef, "right")}
                    className="hidden sm:flex absolute right-0 top-1/2 -translate-y-1/2 z-10 w-8 h-8 items-center justify-center bg-background/90 backdrop-blur-sm border border-border rounded-full shadow-lg opacity-0 group-hover/scroll:opacity-100 transition-opacity hover:bg-surface-2"
                    aria-label="Scroll right"
                  >
                    <ChevronRight className="w-4 h-4 text-foreground" />
                  </button>
                </div>
              </div>
            )}

            <div className="flex items-center justify-between pt-1">
              <span className="text-xs text-tertiary">
                {(freeSubTab === "free" ? freeLoading : topGamesLoading)
                  ? "Loading games…"
                  : `${freeSubTab === "free" ? filteredFreeGames.length : filteredSubscriptionGames.length} game${(freeSubTab === "free" ? filteredFreeGames.length : filteredSubscriptionGames.length) !== 1 ? "s" : ""} found`}
              </span>
            </div>
          </div>

          {freeSubTab === "free" && (
            <>
              {freeLoading ? (
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-4">
                  {Array.from({ length: 12 }).map((_, index) => (
                    <div key={index} className="rounded-2xl border border-border bg-surface overflow-hidden">
                      <div className="catalogue-poster-frame bg-surface-2 animate-pulse" />
                      <div className="p-3.5 space-y-2">
                        <div className="h-4 w-3/4 bg-surface-2 rounded animate-pulse" />
                        <div className="h-3 w-1/2 bg-surface-2 rounded animate-pulse" />
                      </div>
                    </div>
                  ))}
                </div>
              ) : filteredFreeGames.length > 0 ? (
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-4">
                  {filteredFreeGames.map((game, index) => {
                    const gameHref = game.gameSlug ? `/game/${game.gameSlug}` : null;
                    const artwork = (
                      <div className="relative catalogue-poster-frame overflow-hidden">
                        {game.cover ? (
                          <OrientedCardImage layout="portrait"
                            image={game.cover}
                            alt={game.title}
                            sizes="(max-width: 640px) 50vw, (max-width: 1024px) 33vw, 20vw"
                            className="transition-transform duration-200 motion-safe:group-hover:scale-[1.03]"
                            priority={index < 5}
                            fallbackClassName="bg-surface-2"
                          />
                        ) : (
                          <div className="w-full h-full bg-surface-2 flex items-center justify-center">
                            <Gamepad2 className="w-8 h-8 text-tertiary" />
                          </div>
                        )}
                        <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/20 to-transparent" />
                        <div className="absolute top-2.5 left-2.5">
                          <span className="text-[10px] font-bold text-white bg-pixel-green/80 backdrop-blur-md px-2 py-0.5 rounded-lg border border-white/10">
                            FREE
                          </span>
                        </div>
                      </div>
                    );

                    return (
                      <motion.div
                        key={game.id}
                        initial={false}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{ delay: Math.min(index * 0.03, 0.5), duration: 0.4 }}
                      >
                        <div className="flex flex-col group rounded-2xl border border-border bg-surface overflow-hidden card-shimmer hover:border-pixel-green/30 hover:shadow-lg transition-all duration-300">
                          {gameHref ? (
                            <Link prefetch={false} href={gameHref} className="block">
                              {artwork}
                            </Link>
                          ) : artwork}
                          <div className="p-3 flex-1 flex flex-col gap-1.5">
                            {gameHref ? (
                              <Link prefetch={false} href={gameHref}>
                                <h3 className="text-sm font-semibold text-foreground leading-tight line-clamp-1 group-hover:text-pixel-green transition-colors">
                                  {game.title}
                                </h3>
                              </Link>
                            ) : (
                              <h3 className="text-sm font-semibold text-foreground leading-tight line-clamp-1 group-hover:text-pixel-green transition-colors">
                                {game.title}
                              </h3>
                            )}
                            <span className="text-[10px] text-tertiary font-medium truncate min-h-[16px]">
                              {game.genres.slice(0, 2).join(" · ") || "\u00A0"}
                            </span>
                            {game.url && (
                              <a
                                href={game.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className={cn(
                                  "mt-auto flex min-h-11 items-center justify-center gap-1.5 w-full px-3 py-2 rounded-xl text-xs font-bold transition-all duration-200",
                                  "bg-pixel-green/15 text-pixel-green border border-pixel-green/20",
                                  "hover:bg-action hover:text-action-foreground hover:border-pixel-green"
                                )}
                              >
                                <ExternalLink className="w-3 h-3" />
                                Play Free
                              </a>
                            )}
                          </div>
                        </div>
                      </motion.div>
                    );
                  })}
                </div>
              ) : (
                <div className="py-16 text-center">
                  <Gift className="w-12 h-12 text-tertiary mx-auto mb-3" />
                  {freeError ? <button type="button" onClick={() => void retryFree()}>Free-to-play games are temporarily unavailable. Try again</button> : <p className="text-secondary">No free games match your filters.</p>}
                  <button
                    onClick={resetFreeFilters}
                    className={`${RESET_FILTERS_BUTTON_CLASS} mt-3`}
                  >
                    <RotateCcw className="w-4 h-4" />
                    {RESET_FILTERS_LABEL}
                  </button>
                </div>
              )}
            </>
          )}

          {freeSubTab === "subscriptions" && (
            <>
              {topGamesLoading ? (
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-4">
                  {Array.from({ length: 12 }).map((_, index) => (
                    <div key={index} className="rounded-2xl border border-border bg-surface overflow-hidden">
                      <div className="catalogue-poster-frame bg-surface-2 animate-pulse" />
                      <div className="p-3.5 space-y-2">
                        <div className="h-4 w-3/4 bg-surface-2 rounded animate-pulse" />
                        <div className="h-3 w-1/2 bg-surface-2 rounded animate-pulse" />
                      </div>
                    </div>
                  ))}
                </div>
              ) : filteredSubscriptionGames.length > 0 ? (
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-4">
                  {filteredSubscriptionGames.map((game, index) => {
                    const gameHref = game.gameSlug ? `/game/${game.gameSlug}` : null;
                    const artwork = (
                      <div className="relative catalogue-poster-frame overflow-hidden">
                        {game.cover ? (
                          <OrientedCardImage layout="portrait"
                            image={game.cover}
                            alt={game.title}
                            sizes="(max-width: 640px) 50vw, (max-width: 1024px) 33vw, 20vw"
                            className="transition-transform duration-200 motion-safe:group-hover:scale-[1.03]"
                            priority={index < 5}
                            fallbackClassName="bg-surface-2"
                          />
                        ) : (
                          <div className="w-full h-full bg-surface-2 flex items-center justify-center">
                            <Gamepad2 className="w-8 h-8 text-tertiary" />
                          </div>
                        )}
                        <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/20 to-transparent" />
                        {game.serviceName && (
                          <div className="absolute top-2.5 left-2.5">
                            <span
                              className="text-[10px] font-bold text-white backdrop-blur-md px-2 py-0.5 rounded-lg border border-white/10"
                              style={{ backgroundColor: game.serviceColor ? `${game.serviceColor}CC` : "rgba(139,92,246,0.8)" }}
                            >
                              {game.serviceName}
                            </span>
                          </div>
                        )}
                        {game.serviceTag && (
                          <div className="absolute top-2.5 right-2.5">
                            <span className="text-[10px] font-bold text-white bg-black/50 backdrop-blur-md px-2 py-0.5 rounded-lg border border-white/10">
                              {game.serviceTag}
                            </span>
                          </div>
                        )}
                      </div>
                    );

                    return (
                      <motion.div
                        key={game.id}
                        initial={false}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{ delay: Math.min(index * 0.03, 0.5), duration: 0.4 }}
                      >
                        <div className="flex flex-col group rounded-2xl border border-border bg-surface overflow-hidden card-shimmer hover:border-accent/30 hover:shadow-lg transition-all duration-300">
                          {gameHref ? (
                            <Link prefetch={false} href={gameHref} className="block">
                              {artwork}
                            </Link>
                          ) : artwork}
                          <div className="p-3 flex-1 flex flex-col gap-1.5">
                            {gameHref ? (
                              <Link prefetch={false} href={gameHref}>
                                <h3 className="text-sm font-semibold text-foreground leading-tight line-clamp-1 group-hover:text-accent transition-colors">
                                  {game.title}
                                </h3>
                              </Link>
                            ) : (
                              <h3 className="text-sm font-semibold text-foreground leading-tight line-clamp-1 group-hover:text-accent transition-colors">
                                {game.title}
                              </h3>
                            )}
                            <span className="text-[10px] text-tertiary font-medium truncate min-h-[16px]">
                              {game.genres.slice(0, 2).join(" · ") || "\u00A0"}
                            </span>
                            {game.url && (
                              <a
                                href={game.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className={cn(
                                  "mt-auto flex min-h-11 items-center justify-center gap-1.5 w-full px-3 py-2 rounded-xl text-xs font-bold transition-all duration-200",
                                  "bg-accent/15 text-accent border border-accent/20",
                                  "hover:bg-accent hover:text-white hover:border-accent"
                                )}
                              >
                                <ExternalLink className="w-3 h-3" />
                                View entitlement
                              </a>
                            )}
                          </div>
                        </div>
                      </motion.div>
                    );
                  })}
                </div>
              ) : (
                <div className="py-16 text-center">
                  <Gamepad2 className="w-12 h-12 text-tertiary mx-auto mb-3" />
                  {subscriptionsError ? <button type="button" onClick={() => void retrySubscriptions()}>Subscription games are temporarily unavailable. Try again</button> : <p className="text-secondary">No subscription games match your filters.</p>}
                  <button
                    onClick={resetSubscriptionFilters}
                    className={`${RESET_FILTERS_BUTTON_CLASS} mt-3`}
                  >
                    <RotateCcw className="w-4 h-4" />
                    {RESET_FILTERS_LABEL}
                  </button>
                </div>
              )}
            </>
          )}

          <p className="text-center text-[10px] text-tertiary pt-6">
            Game data powered by <a href="https://gxcorner.games" target="_blank" rel="noopener noreferrer" className="text-accent underline underline-offset-2">GX Corner</a>
          </p>
        </div>
      )}
    </div>
  );
}
