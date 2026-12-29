import DeferredResults from '@/components/DeferredResults';
import type { Metadata } from "next";
import CatalogueResults from '@/components/CatalogueResults';
import { buildSearchPagePath, getSearchRobotsRule, getSearchSeoCopy, parseSearchPageState } from "@/lib/search";
import { SEARCH_REVALIDATE_SECONDS } from "@/lib/services/search";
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
  // Parsing normalizes unknown, repeated and default values for users. Only
  // the canonical ordering and spelling should qualify for indexing.
  const requested = new URLSearchParams();
  for (const [key, value] of Object.entries(resolvedSearchParams ?? {})) {
    for (const item of Array.isArray(value) ? value : [value]) {
      if (item !== undefined) requested.append(key, item);
    }
  }
  const index = getSearchRobotsRule(state) === "index,follow"
    && requested.toString() === (canonicalPath.split("?")[1] ?? "");

  return {
    title,
    description,
    keywords: ["search games", "game reviews", "game filter", "verdict scores", "game discovery"],
    alternates: { canonical: canonicalPath },
    robots: { index, follow: true },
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
  return <CatalogueResults state={state} />;
}
