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

export function loadPublicSteamGame(slug: string) {
  if (!hasPublicSupabaseEnv()) throw new Error("Public game data is unavailable");
  return /^[a-z0-9-]{1,100}$/i.test(slug) ? coalesceSteamGame(slug, () => readSteamGame(slug)) : Promise.resolve(null);
}
