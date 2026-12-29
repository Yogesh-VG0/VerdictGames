import { withdrawnCatalogueFallback } from '@/lib/catalogue-withdrawal-fallback';
import { NextRequest } from "next/server";
import { jsonOk, jsonUnavailable } from "@/lib/api/response";
import { getPublicSupabase } from "@/lib/supabase/public";
import { boundedHomepageRead, homepageSignal } from "@/lib/services/homepage-budget";
import { gameApiFailureReason } from "@/lib/services/game-api-errors";
import { createRelatedReadCoalescer } from "@/lib/services/related-read";

export const maxDuration = 10;

async function readPublishedEditorial(slug: string) {
  const { data: reviews, error } = await getPublicSupabase()
    .from("editorial_reviews")
    .select(`
      id,
      title,
      content,
      score,
      verdict_label,
      pros,
      cons,
      playtime_hours,
      platform_played,
      version_reviewed,
      is_featured,
      published_at,
      profiles!inner(id, username, display_name, avatar_url),
      games!inner()
    `)
    .eq("games.slug", slug)
    .eq("is_published", true)
    .order("is_featured", { ascending: false })
    .order("published_at", { ascending: false })
    .abortSignal(homepageSignal(AbortSignal.timeout(3200)));
  if (error) throw error;
  return reviews ?? [];
}
const coalesceEditorial = createRelatedReadCoalescer<Awaited<ReturnType<typeof readPublishedEditorial>>>();

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ slug: string }> }
) {
  try {
    const { slug } = await params;
    const withdrawal = withdrawnCatalogueFallback('/game/' + slug);
    if (withdrawal) return withdrawal;
    const reviews = await boundedHomepageRead(3500, () =>
      coalesceEditorial(slug, () => readPublishedEditorial(slug)));
    return jsonOk({ reviews });
  } catch (error) {
    console.error("[Editorial reviews] Request failed", { stage: "published-review-query", reason: gameApiFailureReason(error) });
    return jsonUnavailable("Editorial reviews temporarily unavailable");
  }
}
