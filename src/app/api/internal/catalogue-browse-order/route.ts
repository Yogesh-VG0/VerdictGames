import { timingSafeEqual } from 'node:crypto';
import { type NextRequest } from 'next/server';
import { jsonBadRequest, jsonNotFound, jsonPrivateOk, jsonUnavailable } from '@/lib/api/response';
import { boundedHomepageRead } from '@/lib/services/homepage-budget';
import { readPublicationBrowseOrder } from '@/lib/services/search';
import { hasPublicSupabaseEnv } from '@/lib/supabase/public';

export const dynamic = 'force-dynamic';
export const maxDuration = 15;

export async function GET(request: NextRequest) {
  const key = process.env.VERDICT_EDGE_BROWSE_KEY ?? '';
  const authorization = request.headers.get('authorization') ?? '';
  if (request.nextUrl.origin !== 'https://www.verdict.games' || request.headers.has('origin') ||
      !/^[a-f0-9]{64}$/.test(key) || !/^Bearer [a-f0-9]{64}$/.test(authorization) ||
      !timingSafeEqual(Buffer.from(key), Buffer.from(authorization.slice(7)))) return jsonNotFound();

  const params = [...request.nextUrl.searchParams];
  const sort = request.nextUrl.searchParams.get('sort');
  if (params.length !== 1 || (sort !== 'newest' && sort !== 'top-rated')) return jsonBadRequest();
  if (!hasPublicSupabaseEnv()) return jsonUnavailable('Browse ordering is temporarily unavailable.');
  try {
    return jsonPrivateOk(await boundedHomepageRead(8500, () => readPublicationBrowseOrder(sort)));
  } catch {
    return jsonUnavailable('Browse ordering is temporarily unavailable.');
  }
}
