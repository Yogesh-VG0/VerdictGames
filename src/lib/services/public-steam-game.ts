import { getPublicSupabase, hasPublicSupabaseEnv } from "@/lib/supabase/public";
import { homepageSignal } from "./homepage-budget";
import { createRelatedReadCoalescer } from "./related-read";
import { steamPanelApp } from "./steam-panel";
import { isPublicSafeGame } from "@/lib/utils/publicSafety";

async function readSteamGame(slug: string) {
  const { data, error } = await getPublicSupabase().from("games")
    .select("id, steam_app_id, title, cover_image, header_image, steam_total_count, is_adult, tags, genres, description")
    .eq("slug", slug).abortSignal(homepageSignal(AbortSignal.timeout(1500))).maybeSingle();
  if (error) throw error;
  if (!data || !isPublicSafeGame(data)) return null;
  const app = steamPanelApp({ id: data.id, slug, steamAppId: data.steam_app_id ?? undefined });
  return app === null ? { ...data, steam_app_id: null } : data;
}

const coalesceSteamGame = createRelatedReadCoalescer<Awaited<ReturnType<typeof readSteamGame>>>();

export function loadPublicSteamGame(slug: string) {
  if (!hasPublicSupabaseEnv()) throw new Error("Public game data is unavailable");
  return /^[a-z0-9-]{1,100}$/i.test(slug) ? coalesceSteamGame(slug, () => readSteamGame(slug)) : Promise.resolve(null);
}
