import { toBrowseCard } from "@/lib/ui/homepage-props";
import { connection } from "next/server";
import SearchClientPage from "@/components/SearchClientPage";
import { buildSearchPagePath, hasDiscoveryScope, type SearchPageState } from "@/lib/search";
import { loadSearchResults } from "@/lib/services/search";
import { boundedHomepageRead } from "@/lib/services/homepage-budget";
import { withBrowseTimings } from "@/lib/services/homepage-timing";
import { hasPublicSupabaseEnv } from "@/lib/supabase/public";

export default async function CatalogueResults({ state, explore = false }: {
  state: SearchPageState; explore?: boolean;
}) {
  if (hasDiscoveryScope(state.games)) await connection();
  const years = state.browseTab==='games' && process.env.VERDICT_SUPABASE_DISCOVERY==='1' &&
    (await import('@/lib/services/homepage-isr')).verifiedVercelHome()
    ? boundedHomepageRead(8000,async()=>{
        const { catalogueYears } = await import('@/lib/services/public-discovery');
        const [all,released,upcoming] = await Promise.all([catalogueYears(),catalogueYears('released'),catalogueYears('upcoming')]);
        return {all,released,upcoming};
      }).catch(()=>undefined) : undefined;
  const initialGamesData = state.browseTab === "games" && !state.games.discoveryError && hasPublicSupabaseEnv()
    ? await withBrowseTimings("page", () => boundedHomepageRead(8500, () => loadSearchResults(state.games))).catch(() => null)
    : null;
  return (
    <SearchClientPage
      explore={explore}
      yearOptions={years}
      key={buildSearchPagePath(state)}
      initialState={state}
      initialGamesData={initialGamesData && {
        ...initialGamesData,
        items: initialGamesData.items.map(game => toBrowseCard(game, state.games.sort === "trending")),
      }}
    />
  );
}
