import { NextRequest, NextResponse } from 'next/server';
import { unstable_rethrow } from 'next/navigation';
import { jsonBadRequest, jsonUnavailable } from '@/lib/api/response';
import { parseSearchPageState } from '@/lib/search';
import { boundedHomepageRead } from '@/lib/services/homepage-budget';
import { loadSearchSuggestions } from '@/lib/services/search';
import { sharePending } from '@/lib/services/saved-snapshot';
import { hasPublicSupabaseEnv } from '@/lib/supabase/public';

const readOnce = sharePending<Awaited<ReturnType<typeof loadSearchSuggestions>>>(24);
export const maxDuration = 15;

// Titles change at most a few times a day, so the CDN can answer repeats.
const CACHE_CONTROL = 's-maxage=3600, stale-while-revalidate=86400';

export async function GET(request: NextRequest) {
  const { query } = parseSearchPageState(request.nextUrl.searchParams).games;
  if (query.length < 2 || query.length > 80) return jsonBadRequest('Enter between 2 and 80 characters.');
  if (!hasPublicSupabaseEnv()) return jsonUnavailable('Suggestions are temporarily unavailable.');
  try {
    const games = await readOnce(query.toLowerCase(), () => boundedHomepageRead(6000, () => loadSearchSuggestions(query)));
    return NextResponse.json({ success: true, data: games.map(({ id, slug, title, coverImage, headerImage, releaseDate, releaseDateTba, releaseTiming, developer, platforms, score, isProvisional }) =>
      ({ id, slug, title, coverImage, headerImage, releaseDate, releaseDateTba, releaseTiming, developer, platforms, score, isProvisional })) },
    { headers: { 'Cache-Control': CACHE_CONTROL } });
  } catch (error) {
    unstable_rethrow(error);
    console.warn('[API] Search suggestions unavailable');
    return jsonUnavailable('Suggestions are temporarily unavailable.');
  }
}
