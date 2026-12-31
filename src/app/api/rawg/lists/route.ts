import { sharePending } from '@/lib/services/saved-snapshot';
import { dailyCacheControl } from '@/lib/utils/utc-day';
import { NextRequest } from 'next/server';
import { jsonOk, jsonError } from '@/lib/api/response';
import { loadExplore } from '@/lib/services/explore';
import { EXPLORE_TYPES, EXPLORE_GENRES, EXPLORE_MAX_PAGE, EXPLORE_PAGE_SIZE, EXPLORE_PLATFORMS, defaultExploreSort, normalizeExploreSort } from '@/lib/utils/explore-filters';
import type { RawgListType } from '@/lib/api';

const pending = sharePending<Awaited<ReturnType<typeof loadExplore>>>(24);

export async function GET(request: NextRequest) {
  const sp = request.nextUrl.searchParams;
  const type = (sp.get('type') ?? 'best-of-year') as RawgListType;
  const page = Number(sp.get('page') ?? 1);
  const requestedSize = Number(sp.get('pageSize') ?? EXPLORE_PAGE_SIZE);
  const pageSize = [20,40].includes(requestedSize) ? EXPLORE_PAGE_SIZE : requestedSize;
  const requestedAt = Date.now();
  const currentYear = new Date(requestedAt).getUTCFullYear();
  const year = Number(sp.get('year') ?? currentYear - 1);
  const genre = sp.get('genre') ?? 'action';
  const sort = EXPLORE_TYPES.has(type) ? normalizeExploreSort(type, sp.get('sort') ?? defaultExploreSort(type)) : null;
  const platform = sp.get('platform') ?? '';
  if (!sort || platform && !EXPLORE_PLATFORMS.has(platform) || type === 'genre' && !Object.hasOwn(EXPLORE_GENRES, genre)) return jsonError('Invalid category sorting or filters.', 400);
  if (!EXPLORE_TYPES.has(type) || !Number.isInteger(page) || page < 1 || page > EXPLORE_MAX_PAGE || !Number.isInteger(pageSize) || pageSize !== EXPLORE_PAGE_SIZE || !Number.isInteger(year) || year < 1970 || year > currentYear || !/^[a-z-]{1,40}$/.test(genre)) return jsonError('Invalid browse filters.', 400);
  const started = performance.now();
  const timings: string[] = [];
  const timed = (response: Response) => {
    response.headers.set('Server-Timing', [...timings, `catalogue_total;dur=${Math.round(performance.now()-started)}`].join(', '));
    return response;
  };
  try {
    const key = JSON.stringify([type,page,pageSize,year,genre,sort,platform,Math.floor(requestedAt/86400000)]);
    const data = await pending(key, async () => loadExplore(type, page, pageSize, year, genre, sort, platform, (phase, milliseconds) => {
      if (timings.length < 8 && /^[a-z_]{1,24}$/.test(phase) && Number.isFinite(milliseconds)) timings.push(`${phase};dur=${Math.max(0,Math.round(milliseconds))}`);
    }));
    const lifetime = data.degraded ? dailyCacheControl(requestedAt, 60, 300)
      : dailyCacheControl(requestedAt, 3600, 86400);
    const cacheControl = type === 'all-time' && data.source === 'catalogue'
      ? 'private, no-store' : lifetime === 'no-store' ? lifetime : 'public, ' + lifetime;
    return timed(jsonOk(data, 200, { cacheControl }));
  } catch (error) {
    console.warn('[Explore] Catalogue read failed', { code: error && typeof error === 'object' && 'code' in error ? error.code : error instanceof Error ? error.name : 'unknown' });
    const ranking = (type === 'all-time' || type === 'popular-in-year') && sort === 'default';
    return timed(jsonError(ranking ? 'RAWG community ranking is temporarily unavailable.' : 'The game catalogue is temporarily unavailable. Please retry shortly.', 503));
  }
}
