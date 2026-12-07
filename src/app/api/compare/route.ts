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
import { applyPublishedIgdb, applyPublishedMetadata, readPreparedComparison, usesIndexedCatalogue } from '@/lib/services/edge-prepared-browse';

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const g1 = params.get("g1");
  const g2 = params.get("g2");

  const slug = /^[a-z0-9-]{1,100}$/;
  if (!g1 || !g2 || !slug.test(g1) || !slug.test(g2)) return jsonBadRequest("Both g1 and g2 must be valid game slugs.");
  if (!hasPublicSupabaseEnv()) return jsonUnavailable("Comparison is temporarily unavailable.");

  try {
    const supabase = getPublicSupabase();
    const prepared = await readPreparedComparison(g1, g2);

    const project = async (column: 'id' | 'slug', values: string[]) => {
      const { data, error } = await supabase.from('games').select('*').in(column, values) as { data: GameRow[] | null; error: unknown };
      if (error) throw error;
      return (data ?? []).filter(row => isPublicSafeGame(row) && !hasUnavailableStatus(row)).map(row => {
        const position = prepared?.ids.indexOf(row.id) ?? -1;
        if (!prepared || Date.now() >= prepared.expiresAt || position < 0 || row.slug !== (position === 0 ? g1 : g2)) {
          return mapGameRow(row);
        }
        return mapGameRow(applyPublishedMetadata(applyPublishedIgdb(row, prepared.ratings[position]), prepared.metadata[position]));
      });
    };
    const indexed = prepared ? await project('id', prepared.ids) : [];
    const matches = prepared && Date.now() < prepared.expiresAt && indexed.some(g => g.slug === g1 && g.id === prepared.ids[0]) &&
      indexed.some(g => g.slug === g2 && g.id === prepared.ids[1]);
    const games = matches ? indexed : await project('slug', [g1, g2]);

    const game1 = games.find((g) => g.slug === g1);
    const game2 = games.find((g) => g.slug === g2);

    if (!game1 || !game2) return jsonNotFound("One or both games");

    const response = jsonOk({ game1, game2 }, 200, usesIndexedCatalogue() ? { cacheControl: 'no-store' } : undefined);
    if (prepared && matches && Date.now() < prepared.expiresAt) {
      response.headers.set('X-Verdict-Projection-Certificate', prepared.certificate);
    }
    return response;
  } catch (err) {
    unstable_rethrow(err);
    return jsonUnavailable("Comparison is temporarily unavailable.");
  }
}
