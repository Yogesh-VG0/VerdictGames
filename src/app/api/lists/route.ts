import { listFilters } from '@/lib/api/list-filters';
import { NextRequest } from 'next/server';
import { jsonOk, jsonPrivateOk, jsonError } from '@/lib/api/response';
import { getCurrentUser, getAuthSupabase } from '@/lib/supabase/auth';
import { loadPublicListSummaries, readListSummaries } from '@/lib/services/lists';

export const dynamic = 'force-dynamic';
export async function GET(request: NextRequest) {
  const filters = listFilters(request.nextUrl.searchParams);
  if (filters.error) return jsonError(filters.error, 400);
  const { page, scope, owner, kind, summaryView } = filters;
  try {
    if (scope === 'mine') {
      const db = await getAuthSupabase();
      const user = await getCurrentUser({ strict: true }, db);
      if (!user) return jsonError('Not authenticated.', 401);
      const result = await readListSummaries(db, page, user.profileId, true, kind);
      return jsonPrivateOk(summaryView ? result : result.items);
    }
    const result = await loadPublicListSummaries(page, owner, kind);
    return jsonOk(summaryView ? result : result.items, 200, { cacheControl: 'public, s-maxage=300, stale-while-revalidate=300' });
  } catch {
    return jsonError('Collections are temporarily unavailable. Please retry.', 503);
  }
}
