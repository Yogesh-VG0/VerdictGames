import { unstable_cache } from "next/cache";
import { getPublicSupabase, hasPublicSupabaseEnv } from "@/lib/supabase/public";
import { homepageSignal } from "./homepage-budget";
import { createRelatedReadCoalescer } from "./related-read";

async function readSteamGame(slug: string) {
  const { data, error } = await getPublicSupabase().from("games")
    .select("id, steam_app_id, title, cover_image, header_image, steam_total_count")
    .eq("slug", slug).abortSignal(homepageSignal(AbortSignal.timeout(1500))).maybeSingle();
  if (error) throw error;
  return data;
}

const coalesceSteamGame = createRelatedReadCoalescer<Awaited<ReturnType<typeof readSteamGame>>>();
const cachedSteamGame = unstable_cache(
  (slug: string) => coalesceSteamGame(slug, () => readSteamGame(slug)),
  ["public-steam-game-v1"], { revalidate: 300 },
);

export function loadPublicSteamGame(slug: string) {
  if (!hasPublicSupabaseEnv()) throw new Error("Public game data is unavailable");
  return /^[a-z0-9-]{1,100}$/i.test(slug) ? cachedSteamGame(slug) : Promise.resolve(null);
}
