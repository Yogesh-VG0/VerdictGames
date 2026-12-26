import { jsonOk, jsonUnavailable } from "@/lib/api/response";
import { getGXTopLiked, isGXTopLikedGame } from "@/lib/external/gxcorner";
import { gxFetchWithCache } from "@/lib/external/gx-cache";
import {
  GX_FEEDS_API_CACHE_CONTROL,
  GX_FEEDS_REVALIDATE_SECONDS,
} from "@/lib/services/gx-feeds";
import type { GXMostLiked } from "@/lib/types";

export const revalidate = 300;
// This route depends on an external provider. Keep its CDN/data cache, but do
// not make a provider outage block a production build.
export const dynamic = "force-dynamic";

if (GX_FEEDS_REVALIDATE_SECONDS !== revalidate) {
  throw new Error("GX top-liked API route revalidate must match the shared GX feeds contract.");
}

const acceptsLikes = (payload: unknown) => Array.isArray(payload) && payload.some(isGXTopLikedGame);

export async function GET() {
  const { data: raw, source } = await gxFetchWithCache(
    "top_liked",
    getGXTopLiked,
    undefined,
    acceptsLikes
  );
  const valid = Array.isArray(raw) ? raw.filter(isGXTopLikedGame) : [];
  if (source === "empty" || !valid.length) return jsonUnavailable("Popular games feed is temporarily unavailable.");
  const games: GXMostLiked[] = valid.map((g) => ({
    id: g.id,
    title: g.title,
    slug: g.slug,
    cover: g.imageSrc,
    url: g.url,
    releaseDate: g.releaseDate,
    likes: g.likesCount,
    genres: g.genres.map((ge) => ge.name),
  }));
  return jsonOk(games, 200, { cacheControl: GX_FEEDS_API_CACHE_CONTROL });
}
