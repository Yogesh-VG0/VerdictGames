import { NextRequest, NextResponse } from "next/server";
import { unstable_rethrow } from "next/navigation";
import { jsonBadRequest, jsonUnavailable } from "@/lib/api/response";
import { hasDiscoveryScope, parseSearchPageState } from "@/lib/search";
import { loadSearchResults, SEARCH_API_CACHE_CONTROL, SEARCH_REVALIDATE_SECONDS } from "@/lib/services/search";
import { boundedHomepageRead } from "@/lib/services/homepage-budget";
import { measureBrowsePhase, withBrowseTimings } from "@/lib/services/homepage-timing";
import { hasPublicSupabaseEnv } from "@/lib/supabase/public";
import { usesEdgePreparedBrowse } from "@/lib/services/edge-prepared-browse";

import { sharePending } from "@/lib/services/saved-snapshot";

// Public normalized filters only. Never share response objects or settled data.
const readOnce = sharePending<Awaited<ReturnType<typeof loadSearchResults>>>(24);

function failureKind(error: unknown) {
  if (error instanceof Error && error.name === "TimeoutError") return "deadline";
  const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
  if (code === "57014") return "query-cancelled";
  if (code === "PGRST003") return "pool-timeout";
  if (code === "PGRST000" || code === "PGRST001") return "connection";
  return "catalogue";
}

export const revalidate = 300;
export const maxDuration = 15;

if (SEARCH_REVALIDATE_SECONDS !== revalidate) {
  throw new Error("Search API route revalidate must match the shared search loader contract.");
}

export async function GET(request: NextRequest) {
  return withBrowseTimings("api", () => readBrowse(request), (response, timing) => {
    response.headers.set("Server-Timing", timing);
  });
}

async function readBrowse(request: NextRequest) {
  const state = parseSearchPageState(request.nextUrl.searchParams);
  if (state.games.discoveryError) return jsonBadRequest(state.games.discoveryError);
  if (!hasPublicSupabaseEnv()) return jsonUnavailable("Browse results are temporarily unavailable.");

  try {
    const data = await readOnce(JSON.stringify(state.games), () =>
      boundedHomepageRead(8500, () => loadSearchResults(state.games)));

    return measureBrowsePhase("browse_serialization", () => NextResponse.json(
      { success: true, data },
      {
        status: 200,
        headers: {
          "Cache-Control": hasDiscoveryScope(state.games) || usesEdgePreparedBrowse(state.games) || state.games.sort === "trending" || data.notice && state.games.sort === "upcoming"
            ? "no-store" : SEARCH_API_CACHE_CONTROL,
        },
      }
    ));
  } catch (error) {
    unstable_rethrow(error);
    console.warn("[API] Browse catalogue read failed", { reason: failureKind(error), sort: state.games.sort });
    return jsonUnavailable("Browse results are temporarily unavailable.");
  }
}
