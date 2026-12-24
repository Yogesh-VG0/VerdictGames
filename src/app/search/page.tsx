import DeferredResults from '@/components/DeferredResults';
import type { Metadata } from "next";
import { connection } from "next/server";
import SearchClientPage from "@/components/SearchClientPage";
import { buildSearchPagePath, getSearchRobotsRule, getSearchSeoCopy, hasDiscoveryScope, parseSearchPageState } from "@/lib/search";
import { loadSearchResults, SEARCH_REVALIDATE_SECONDS } from "@/lib/services/search";
import { boundedHomepageRead } from "@/lib/services/homepage-budget";
import { withBrowseTimings } from "@/lib/services/homepage-timing";
import { hasPublicSupabaseEnv } from "@/lib/supabase/public";
import { buildSocialMetadata, SITE_URL } from "@/lib/seo";

export const revalidate = 300;
export const maxDuration = 30;

if (!SEARCH_REVALIDATE_SECONDS) {
  throw new Error("Search page requires the shared search loader revalidate contract.");
}

if (SEARCH_REVALIDATE_SECONDS !== revalidate) {
  throw new Error("Search page revalidate must match the shared search loader contract.");
}

interface SearchPageProps {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}

export async function generateMetadata({ searchParams }: SearchPageProps): Promise<Metadata> {
  const resolvedSearchParams = searchParams ? await searchParams : undefined;
  if (process.env.VERDICT_CF_PREPARE === '1' && resolvedSearchParams?.__vg_prepare === 'search')
    return {title:'Browse Games',robots:{index:false,follow:true},alternates:{canonical:'/search'}};
  const state = parseSearchPageState(resolvedSearchParams);
  const canonicalPath = buildSearchPagePath(state);
  const pageUrl = `${SITE_URL}${canonicalPath}`;
  const { title, description } = getSearchSeoCopy(state);
  const robotsRule = getSearchRobotsRule(state);

  return {
    title,
    description,
    keywords: ["search games", "game reviews", "game filter", "verdict scores", "game discovery"],
    alternates: { canonical: canonicalPath },
    robots: robotsRule === "index,follow" ? { index: true, follow: true } : { index: false, follow: true },
    ...buildSocialMetadata({
      title,
      description,
      url: pageUrl,
    }),
  };
}

export default async function SearchPage({ searchParams }: SearchPageProps) {
  const resolvedSearchParams = searchParams ? await searchParams : undefined;
  const state = parseSearchPageState(resolvedSearchParams);
  if (process.env.VERDICT_CF_PREPARE === '1' && resolvedSearchParams?.__vg_prepare === 'search')
    return <DeferredResults view="search"/>;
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
      yearOptions={await years}
      key={buildSearchPagePath(state)}
      initialState={state}
      initialGamesData={initialGamesData}
    />
  );
}
