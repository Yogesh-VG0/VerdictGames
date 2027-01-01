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
        const { catalogueYearOptions } = await import('@/lib/services/public-discovery');
        return catalogueYearOptions();
      }).catch(()=>undefined) : undefined;
  const initialGamesData = state.browseTab === "games" && !state.games.discoveryError && hasPublicSupabaseEnv()
    ? await withBrowseTimings("page", () => boundedHomepageRead(8500, () => loadSearchResults(state.games))).catch(() => null)
    : null;
  // Deliver a feed with its page. Otherwise phones wait for scripts, then the
  // list, then the first poster. A miss still falls back to the client request.
  const feed = async <T,>(tab: SearchPageState["browseTab"], read: (feeds: typeof import('@/lib/services/gx-feeds')) => Promise<T>) =>
    state.browseTab === tab
      ? boundedHomepageRead(2500, async () => read(await import('@/lib/services/gx-feeds'))).catch(() => null) : null;
  const [deals, free, subscriptions] = await Promise.all([
    feed("deals", feeds => feeds.pageDeals()),
    feed("free", feeds => feeds.pageFree()),
    feed("subscriptions", feeds => feeds.pageSubscriptions()),
  ]);
  return (
    <SearchClientPage
      explore={explore}
      yearOptions={years}
      key={buildSearchPagePath(state)}
      initialState={state}
      initialDealsData={deals?.length ? deals : null}
      initialFreeData={free?.length ? free : null}
      initialTopGamesData={subscriptions?.length ? subscriptions : null}
      initialGamesData={initialGamesData && {
        ...initialGamesData,
        items: initialGamesData.items.map(game => toBrowseCard(game, state.games.sort === "trending")),
      }}
    />
  );
}
