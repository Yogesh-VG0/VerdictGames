/**
 * GET /api/compare — Compare two games side by side
 *
 * Query params: g1 (slug), g2 (slug)
 */

export const revalidate = 300; // ISR: revalidate every 5 minutes

import { NextRequest } from "next/server";
import { unstable_rethrow } from "next/navigation";
import { jsonOk, jsonBadRequest, jsonNotFound, jsonUnavailable } from "@/lib/api/response";
import { mapGameRow } from "@/lib/db/mappers";
import { getPublicSupabase, hasPublicSupabaseEnv } from "@/lib/supabase/public";
import { isPublicSafeGame } from "@/lib/utils/publicSafety";
import { hasUnavailableStatus } from "@/lib/utils/release-status";
import type { GameRow } from "@/lib/supabase/types";
import { applyPublishedIgdb, applyPublishedMetadata, readPreparedComparison, readPublicationProjection,
  usesIndexedCatalogue } from '@/lib/services/edge-prepared-browse';

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const g1 = params.get("g1");
  const g2 = params.get("g2");

  const slug = /^[a-z0-9-]{1,100}$/;
  if (!g1 || !g2 || !slug.test(g1) || !slug.test(g2)) return jsonBadRequest("Both g1 and g2 must be valid game slugs.");
  if (!hasPublicSupabaseEnv()) return jsonUnavailable("Comparison is temporarily unavailable.");

  try {
    const supabase = getPublicSupabase();
    const publication = readPublicationProjection(request.headers);
    const prepared = await readPreparedComparison(g1, g2, publication);

    const read = async (column: 'id' | 'slug', values: string[]) => {
      const { data, error } = await supabase.from('games').select('*').in(column, values) as { data: GameRow[] | null; error: unknown };
      if (error) throw error;
      return (data ?? []).filter(row => isPublicSafeGame(row) && !hasUnavailableStatus(row));
    };
    if (prepared) {
      const indexed = await read('id', prepared.ids);
      const first = indexed.find(row => row.slug === g1 && row.id === prepared.ids[0]);
      const second = indexed.find(row => row.slug === g2 && row.id === prepared.ids[1]);
      if (first && second && Date.now() < prepared.expiresAt) {
        const project = (row: GameRow, position: 0 | 1) =>
          mapGameRow(applyPublishedMetadata(applyPublishedIgdb(row, prepared.ratings[position]), prepared.metadata[position]));
        const response = jsonOk({ game1: project(first, 0), game2: project(second, 1) }, 200, { cacheControl: 'no-store' });
        response.headers.set('X-Verdict-Projection-Certificate', prepared.certificate);
        if (publication) response.headers.set('X-Verdict-Projection-Admission', 'reserved');
        return response;
      }
    }
    if (publication) return jsonUnavailable("Reserved comparison projection is unavailable.");
    const fallback = await read('slug', [g1, g2]);
    const first = fallback.find(row => row.slug === g1);
    const second = fallback.find(row => row.slug === g2);
    if (!first || !second) return jsonNotFound("One or both games");
    return jsonOk({ game1: mapGameRow(first), game2: mapGameRow(second) }, 200,
      usesIndexedCatalogue() ? { cacheControl: 'no-store' } : undefined);
  } catch (err) {
    unstable_rethrow(err);
    return jsonUnavailable("Comparison is temporarily unavailable.");
  }
}
