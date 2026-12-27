import { sharePending } from './saved-snapshot';
import { readCalendarSnapshot, appendCalendarObservations } from './calendar-snapshot';
import { utcDay, dailyCacheControl } from '@/lib/utils/utc-day';
import { reconcileCalendarEvents } from '../utils/calendar-events';
import { storeReleases } from '../utils/store-release-history.mjs';
import { earlyAccessMilestone, reviewedCalendarEntries } from '../utils/reviewed-calendar';
import { compactPublicCache } from './compact-public-cache';
import { REVIEWED_CARD_COLUMNS_WITH_DESC } from "@/lib/db/columns";
import { mapGameRow } from "@/lib/db/mappers";
import { gxFetchCalendarMonthSnapshot } from "@/lib/external/gx-cache";
import { getGXCalendar } from "@/lib/external/gxcorner";
import { getPublicSupabase, hasPublicSupabaseEnv } from "@/lib/supabase/public";
import type { CalendarMonthResponse } from "@/lib/types";
import type { GameRow } from "@/lib/supabase/types";
import { getCalendarMonthKey, gxCalendarToGame, mergeCalendarGames } from "@/lib/utils/gx-calendar";
import { loadExplore } from '@/lib/services/explore';
import { boundedHomepageRead } from '@/lib/services/homepage-budget';
import { normalizeTitle } from '@/lib/utils/slugify';
import { withdrawnCatalogueFallback } from '@/lib/catalogue-withdrawal-fallback';
import { isPublicSafeGame } from "@/lib/utils/publicSafety";
import { IncompleteCatalogueRead } from "@/lib/db/cached-catalogue";
import { releaseTimingMonth, resolveReleaseTiming } from '@/lib/utils/release-timing';
import { getReviewedReleaseTiming, getReviewedStoreLaunch } from '@/lib/utils/reviewed-release-timing';
import { reviewedUpcomingArtwork } from '@/lib/utils/reviewed-upcoming-artwork';
import { matchReviewedNintendoPreview } from '@/lib/utils/reviewed-nintendo-release.mjs';
import { previewEdgeGX } from '@/lib/services/preview-edge-gx';

export const CALENDAR_REVALIDATE_SECONDS = 300;
export const calendarApiCacheControl = (started: number) => dailyCacheControl(started, CALENDAR_REVALIDATE_SECONDS, 3600);
export const CALENDAR_DEFAULT_LIMIT = 200;
export const CALENDAR_MAX_LIMIT = 200;
const CALENDAR_MONTH_CACHE_NAMESPACE = "calendar-month-v21";

export function normalizeCalendarLimit(limit?: number): number {
  return Number.isFinite(limit) && Number(limit) > 0
    ? Math.min(Number(limit), CALENDAR_MAX_LIMIT)
    : CALENDAR_DEFAULT_LIMIT;
}

export function createEmptyCalendarMonthResponse(month: string): CalendarMonthResponse {
  return {
    month,
    items: [],
    gxSource: "empty",
    gxCount: 0,
    dbCount: 0,
  };
}

function dedupeRowsById(rows: GameRow[]): GameRow[] {
  const byId = new Map<string, GameRow>();
  for (const row of rows) {
    byId.set(row.id, row);
  }
  return Array.from(byId.values());
}

async function fetchCalendarContextMatches(args: {
  supabase: ReturnType<typeof getPublicSupabase>;
  slugs: string[];
  titles: string[];
}): Promise<{ rows: GameRow[]; incomplete: boolean }> {
  const queries: Array<Promise<{ data: GameRow[] | null; error: unknown }>> = [];

  if (args.slugs.length > 0) {
    queries.push(
      args.supabase
        .from("games")
        .select(REVIEWED_CARD_COLUMNS_WITH_DESC)
        .in("slug", args.slugs)
        .limit(Math.min(200, Math.max(args.slugs.length * 2, 25)))
        .abortSignal(AbortSignal.timeout(1800)) as unknown as Promise<{ data: GameRow[] | null; error: unknown }>
    );
  }

  if (args.titles.length > 0) {
    queries.push(
      args.supabase
        .from("games")
        .select(REVIEWED_CARD_COLUMNS_WITH_DESC)
        .in("title", args.titles)
        .limit(Math.min(200, Math.max(args.titles.length * 2, 25)))
        .abortSignal(AbortSignal.timeout(1800)) as unknown as Promise<{ data: GameRow[] | null; error: unknown }>
    );
  }

  if (queries.length === 0) {
    return { rows: [], incomplete: false };
  }

  const results = await Promise.allSettled(queries);
  const rows = results.flatMap(result => result.status === "fulfilled" && !result.value.error ? result.value.data ?? [] : []);
  return { rows: dedupeRowsById(rows), incomplete: results.some(result => result.status === "rejected" || Boolean(result.value.error) || !Array.isArray(result.value.data)) };
}

async function fetchCalendarMonth(month: string, today: string): Promise<CalendarMonthResponse> {

  const supabase = getPublicSupabase();
  const [year, mon] = month.split("-");
  const start = `${year}-${mon}-01`;
  const lastDay = new Date(Date.UTC(Number.parseInt(year, 10), Number.parseInt(mon, 10), 0)).getUTCDate();
  const end = `${year}-${mon}-${String(lastDay).padStart(2, "0")}`;

  const moved = storeReleases.filter(r => r.full?.startsWith(month) || r.early?.startsWith(month)).map(r=>r.id);
  const base = supabase.from("games").select(REVIEWED_CARD_COLUMNS_WITH_DESC);
  const query = (moved.length ? base.or(`and(release_date.gte.${start},release_date.lte.${end}),id.in.(${moved.join(',')})`)
    : base.gte("release_date", start).lte("release_date", end))
    .order("release_date", { ascending: true })
    .limit(CALENDAR_MAX_LIMIT * 2)
    .abortSignal(AbortSignal.timeout(4000));
  const dbQuery = Promise.resolve(query).then((result) => result as { data: GameRow[] | null; error: unknown });
  const current = new Date();
  const previous = new Date(Date.UTC(current.getUTCFullYear(), current.getUTCMonth() - 1, 1));
  const useProviderSnapshot = month >= getCalendarMonthKey(previous);

  const [dbResult, gxResult, upcoming, observations] = await Promise.all([
    dbQuery.catch(() => ({ data: null, error: new Error('Catalogue calendar unavailable') })),
    boundedHomepageRead(6500, () => gxFetchCalendarMonthSnapshot(month, getGXCalendar)).catch(() => null),
    useProviderSnapshot ? boundedHomepageRead(4200, () => loadExplore('best-of-year', 1, CALENDAR_MAX_LIMIT, undefined, undefined, 'oldest', '', undefined, { snapshotOnly: true, calendar: true, releaseMonth: month })).catch(() => null) : null,
    readCalendarSnapshot(month).catch(() => null),
  ]);
  const { data, error } = dbResult;
  const gxCalendar = gxResult ?? { items: [], source: 'empty' as const, fetchedAt: undefined, feedAvailable: false };

  const monthRows = (data ?? []).filter(row => isPublicSafeGame(row)
    && !["cancelled", "canceled", "delisted", "tba"].includes(row.release_status ?? ""));

  const gxSlugs = Array.from(new Set(gxCalendar.items.map((item) => item.slug).filter((slug): slug is string => Boolean(slug))));
  const gxTitles = Array.from(new Set(gxCalendar.items.map((item) => item.title).filter(Boolean)));

  const context = await fetchCalendarContextMatches({ supabase, slugs: gxSlugs, titles: gxTitles });
  const contextRows = context.rows.filter(row => isPublicSafeGame(row) &&
    !["cancelled", "canceled", "delisted", "tba"].includes(row.release_status ?? ""));

  const dbMonthGames = monthRows.map(mapGameRow);
  const dbContextGames = contextRows.map(mapGameRow);
  const dbGames = Array.from(new Map([...dbMonthGames, ...dbContextGames].map((game) => [game.id, game])).values());

  const items = mergeCalendarGames(dbGames, gxCalendar.items).filter(game => game.releaseDate?.slice(0, 7) === month);
  for (const [index, row] of monthRows.entries()) {
    const milestone = earlyAccessMilestone(row, dbMonthGames[index], month, today);
    if (!milestone) continue;
    const existing = items.findIndex(game => game.steamAppId === milestone.steamAppId &&
      game.releaseDate.slice(0, 10) === milestone.releaseDate);
    if (existing < 0) items.push(milestone);
    else if (items[existing].releaseStatus === 'early-access') items[existing] = milestone;
  }
  for (const game of items) {
    if (!game.releaseTiming) {
      game.releaseTiming = resolveReleaseTiming(game.releaseDate, { upcoming: game.releaseDate > today });
    }
  }
  const upcomingAge = upcoming?.fetchedAt ? Date.now() - Date.parse(upcoming.fetchedAt) : Infinity;
  const usableUpcoming = upcoming?.source === 'rawg' && upcomingAge >= 0 && upcomingAge <= 12 * 60 * 60 * 1000;
  if (usableUpcoming && upcoming) {
    for (const game of upcoming.items) {
      if (!isPublicSafeGame({ title: game.name, tags: game.tags, genres: game.genres })) continue;
      const timing = game.releaseTiming ?? resolveReleaseTiming(game.released, { upcoming: true, tba: game.tba });
      const titleKey = normalizeTitle(game.name);
      // Do not transfer a date or launch milestone across homonyms or editions.
      const matches = items.filter(entry => {
        if (entry.rawgId && game.rawgId && entry.rawgId !== game.rawgId) return false;
        if (game.catalogueId && entry.calendarHasDetailPage && !entry.id.startsWith('gx-cal:')) return entry.id === game.catalogueId;
        return Boolean(entry.slug && entry.slug === game.slug && titleKey && normalizeTitle(entry.title) === titleKey);
      });
      if (matches.length) {
        for (const match of matches) {
          const date = timing.precision === 'day' ? timing.value : game.released;
          if (match.releaseDate.slice(0, 10) !== date && match.releaseTiming?.precision === 'day') continue;
          if (match.releaseStatus === 'released') continue;
          match.releaseTiming = timing;
          if (game.landscapeImage && game.catalogueId && game.catalogueId === match.id && (!match.headerImage || match.headerImage === match.coverImage)) {
            match.headerImage = game.landscapeImage;
          }
          if (game.earlyAccessLaunch) match.calendarEntryTag = 'Early Access launch';
          else if (game.earlyAccess) match.calendarEntryTag = 'Full release pending';
        }
        continue;
      }
      if (releaseTimingMonth(timing) !== month) continue;
      const nintendo = matchReviewedNintendoPreview({ id: game.rawgId, slug: game.slug, name: game.name, released: game.released });
      const reviewed = reviewedUpcomingArtwork(game.rawgId, game.name);
      const official = nintendo?.url ?? reviewed?.source ?? null;
      // An exact storefront milestone is useful even after the release date.
      // This does not create a game, a score, or an internal detail link.
      const launch = getReviewedStoreLaunch(game.rawgId, game.released);
      const verifiedLaunch = !game.catalogueId && launch && timing.precision === 'day' &&
        timing.value === launch.date && launch.date <= today &&
        reviewed?.source.startsWith(`https://store.steampowered.com/app/${launch.steam}/`);
      const entry = gxCalendarToGame({ title: game.name, slug: game.slug, cover: game.image,
        releaseDate: timing.precision === 'day' ? timing.value : game.released ?? '', originalReleaseDate: null, hotGame: false,
        url: official, ctaLabel: official ? 'Official page' : null, tagLabel: game.earlyAccessLaunch ? 'Early Access launch' : game.earlyAccess ? 'Full release pending' : null, tagColor: null,
        genres: game.genres, platforms: game.platforms });
      items.push({ ...entry, headerImage: game.landscapeImage ?? entry.headerImage, rawgId: game.rawgId, scoreSource: 'rawg', calendarHasDetailPage: Boolean(game.catalogueId),
        ...(verifiedLaunch && {
          developer: reviewed?.developer ?? entry.developer,
          publisher: reviewed?.publisher ?? entry.publisher,
          releaseStatus: launch.earlyAccess ? 'early-access' : 'released',
          calendarEntryTag: launch.earlyAccess ? 'Early Access launch' : 'Full release',
        }),
        releaseTiming: timing });
    }
  }
  for (const entry of items) {
    const full = getReviewedReleaseTiming(entry.rawgId, entry.releaseDate.slice(0, 10), undefined, entry.steamAppId);
    if (full?.precision === 'day' && full.value === entry.releaseDate.slice(0, 10) && full.value >= today) {
      entry.releaseTiming = full;
      entry.calendarEntryTag = getReviewedStoreLaunch(entry.rawgId, entry.releaseDate, entry.steamAppId)?.earlyAccess
        ? 'Early Access launch' : 'Full release';
    }
  }
  const unavailable = [
    ...(error || !Array.isArray(data) || (data?.length ?? 0) >= CALENDAR_MAX_LIMIT * 2 ? ['catalogue'] : []),
    ...(context.incomplete ? ['catalogue calendar matches'] : []),
    ...(observations === null || observations?.capped ? ['IGDB release dates'] : []),
    ...(gxCalendar.source === 'empty' && !gxCalendar.feedAvailable ? ['GX calendar'] : []),
    ...(useProviderSnapshot && (!usableUpcoming || upcoming?.degraded || upcoming?.hasNext) ? ['upcoming snapshot'] : []),
  ];
  const events = reviewedCalendarEntries(reconcileCalendarEvents(items, today), month, today)
    .filter(game => game.releaseTiming && releaseTimingMonth(game.releaseTiming) === month);
  if (observations) appendCalendarObservations(events, observations.rows);
  events.sort((a, b) => (a.releaseDate || '9999').localeCompare(b.releaseDate || '9999') || a.title.localeCompare(b.title));
  if (events.length > CALENDAR_MAX_LIMIT) unavailable.push('month limit');
  const dataForMonth: CalendarMonthResponse = {
    month,
    // Match and evaluate safety before trimming detail-only strings.
    items: events.slice(0, CALENDAR_MAX_LIMIT).map(game => ({
      ...game, description: '', screenshots: [], pros: [], cons: [], verdictSummary: '', performanceNotes: '', monetizationNotes: '',
    })),
    gxSource: gxCalendar.source,
    gxCount: gxCalendar.items.length,
    dbCount: dbMonthGames.length,
    gxFetchedAt: gxCalendar.fetchedAt,
  };
  if (unavailable.length) {
    throw new IncompleteCatalogueRead({ ...dataForMonth, unavailable: true }, unavailable);
  }
  return dataForMonth;
}

const shareMonth = sharePending<CalendarMonthResponse>(12);

export async function loadCalendarMonth(month: string, limit = CALENDAR_DEFAULT_LIMIT): Promise<CalendarMonthResponse> {
  const normalizedLimit = normalizeCalendarLimit(limit);
  // Apply after every cache and preview read, including external-only events
  // and the partial-source fallback. Do not mutate a shared cached response.
  const project = (data: CalendarMonthResponse) => ({
    ...data,
    items: data.items.filter(game => !game.slug ||
      withdrawnCatalogueFallback('/game/' + game.slug) === null).slice(0, normalizedLimit),
  });
  if (process.env.VERCEL_ENV === "preview" && process.env.VERDICT_PREVIEW_EDGE_GX === "1") {
    const params = new URLSearchParams({ month, limit: String(normalizedLimit) });
    const response = await previewEdgeGX(new Request(`https://preview.invalid/api/calendar?${params}`), process.env);
    if (response?.ok) {
      const payload = await response.json();
      if (payload?.success === true && payload.data?.month === month && Array.isArray(payload.data.items)) {
        return project(payload.data);
      }
    }
    return { ...createEmptyCalendarMonthResponse(month), unavailable: true };
  }
  if (!hasPublicSupabaseEnv()) return { ...createEmptyCalendarMonthResponse(month), unavailable: true };
  // All limits share one bounded monthly payload. Slice after cache lookup,
  // including partial results, so varying an API limit cannot fan out reads.
  try {
    const today = utcDay();
    const key = [CALENDAR_MONTH_CACHE_NAMESPACE, month, today];
    return project(await shareMonth(JSON.stringify(key), compactPublicCache(
      () => fetchCalendarMonth(month, today),
      key,
      { revalidate: CALENDAR_REVALIDATE_SECONDS, tags: ['public-explore'] }
    )));
  } catch (error) {
    if (error instanceof IncompleteCatalogueRead) return project(error.data as CalendarMonthResponse);
    throw error;
  }
}
