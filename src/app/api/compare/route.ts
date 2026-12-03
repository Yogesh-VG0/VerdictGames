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
import { readPreparedComparison, usesIndexedCatalogue } from '@/lib/services/edge-prepared-browse';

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
        const evidence = prepared && Date.now() < prepared.expiresAt && (position === 0 || position === 1) &&
          row.slug === (position === 0 ? g1 : g2) ? prepared.ratings[position] : null;
        if (evidence && row.igdb_id === evidence.id && row.rawg_metacritic === null && row.score_source === 'steam' &&
            row.igdb_rating === row.critic_score && Date.parse(row.last_enriched_at ?? '') < evidence.observedAt) {
          return mapGameRow({ ...row, igdb_rating: evidence.rating, critic_score: evidence.rating });
        }
        return mapGameRow(row);
      });
    };
    const indexed = prepared ? await project('id', prepared.ids) : [];
    const matches = prepared && Date.now() < prepared.expiresAt && indexed.some(g => g.slug === g1 && g.id === prepared.ids[0]) &&
      indexed.some(g => g.slug === g2 && g.id === prepared.ids[1]);
    const games = matches ? indexed : await project('slug', [g1, g2]);

    const game1 = games.find((g) => g.slug === g1);
    const game2 = games.find((g) => g.slug === g2);

    if (!game1 || !game2) return jsonNotFound("One or both games");

    return jsonOk({ game1, game2 }, 200, usesIndexedCatalogue() ? { cacheControl: 'no-store' } : undefined);
  } catch (err) {
    unstable_rethrow(err);
    return jsonUnavailable("Comparison is temporarily unavailable.");
  }
}
