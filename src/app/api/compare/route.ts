/**
 * GET /api/compare — Compare two games side by side
 *
 * Query params: g1 (slug), g2 (slug)
 */

import { NextRequest } from "next/server";
import { unstable_rethrow } from "next/navigation";
import { jsonOk, jsonBadRequest, jsonNotFound, jsonUnavailable } from "@/lib/api/response";
import { comparisonSlug, readComparison, readPageComparison } from '@/app/compare/read-comparison';
import { readPublicationProjection } from '@/lib/services/edge-prepared-browse';

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const g1 = params.get("g1");
  const g2 = params.get("g2");
  if (!g1 || !g2 || !comparisonSlug.test(g1) || !comparisonSlug.test(g2)) {
    return jsonBadRequest("Both g1 and g2 must be valid game slugs.");
  }

  try {
    const publication = readPublicationProjection(request.headers);
    const result = !publication && params.get("view") === "page"
      ? await readPageComparison(g1, g2)
      : await readComparison(g1, g2, publication);
    if (!result) return jsonNotFound("One or both games");
    const response = jsonOk(result.games, 200, { cacheControl: "no-store" });
    if (result.certificate) {
      response.headers.set('X-Verdict-Projection-Certificate', result.certificate);
      if (publication) response.headers.set('X-Verdict-Projection-Admission', 'reserved');
    }
    return response;
  } catch (err) {
    unstable_rethrow(err);
    return jsonUnavailable("Comparison is temporarily unavailable.");
  }
}
