import { permanentRedirect } from 'next/navigation';
import { utcDay } from '@/lib/utils/utc-day';
import type { Metadata } from 'next';
import { buildSocialMetadata, SITE_URL } from '@/lib/seo';
import DeferredResults from '@/components/DeferredResults';
import ExploreClientPage from '@/components/ExploreClientPage';
import { loadExplore } from '@/lib/services/explore';
import CatalogueResults from '@/components/CatalogueResults';
import { parseSearchPageState, getSearchSeoCopy } from '@/lib/search';
import { isExploreChart, exploreFilterKey, parseExploreFilters } from '@/lib/utils/explore-filters';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

export async function generateMetadata({searchParams}: {searchParams:Promise<Record<string,string|string[]|undefined>>}): Promise<Metadata> {
  const params=await searchParams;
  if(params.collection==='features') return {title:'Game features',robots:{index:false,follow:true},alternates:{canonical:'/explore?collection=features'}};
  if(!Object.keys(params).length) return {};
  if (isExploreChart(params)) {
    const state = parseSearchPageState({ sort: params.sort, activity: params.activity });
    const { title, description } = getSearchSeoCopy(state);
    const path = '/explore?sort=' + state.games.sort + (state.games.activity ? '&activity=' + state.games.activity : '');
    const index = !Object.values(params).some(Array.isArray) &&
      new URLSearchParams(params as Record<string, string>).toString() === path.split('?')[1];
    return { title, description, robots: { index, follow: true }, alternates: { canonical: path },
      ...buildSocialMetadata({ title, description, url: SITE_URL + path }) };
  }
  const {type,sort,year}=parseExploreFilters(k=>typeof params[k]==='string'?params[k]:null);
  const title=type==='all-time' ? sort==='rating' ? 'Verdict Top 250' : 'RAWG Community Top 250'
    : type==='recent' ? sort==='default' ? 'Hot New Releases' : 'New Game Releases'
    : type==='popular-in-year' ? (sort==='rating' ? 'Best Games of ' : 'Games released in ')+year
    : type==='best-of-year' && sort==='confirmed' ? 'Popular Coming Soon'
    : type==='genre' ? 'Games by Genre' : 'Most Anticipated Games';
  const chart=type==='all-time'||type==='recent'||type==='popular-in-year';
  const path=chart ? '/explore?type='+type+(type==='popular-in-year'?'&year='+year:'')+(type==='all-time'&&sort==='rating'?'&sort=rating':'') : '/explore';
  const canonical=chart && !Object.values(params).some(Array.isArray)
    && new URLSearchParams(params as Record<string,string>).toString()===path.split('?')[1];
  const description=type==='all-time' ? sort==='rating' ? 'Explore the Verdict ranking and compare game scores and review counts.' : 'See RAWG community favourites with their original rank positions.'
    : type==='popular-in-year' && sort==='rating' ? 'Top-rated games of ' + year + ' with at least 100 reviews.'
    : type==='recent' && sort==='default' ? 'New releases from the past 12 weeks ranked by review count.'
    : type==='best-of-year' && sort==='confirmed' ? 'Popular upcoming games with confirmed release dates.'
    : 'Explore games by release window, genre and platform.';
  return { title,description,robots:{index:canonical,follow:true},alternates:{canonical:path},
    ...buildSocialMetadata({title,description,url:SITE_URL+path}) };
}

export default async function ExplorePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  if(params.collection==='features' || (!params.type && (params.sort==='highest-rated'||params.sort==='most-reviewed'||params.sort==='top-rated'))) {
    const next = new URLSearchParams();
    for(const [key,value] of Object.entries(params)) if(typeof value==='string' && key!=='collection') next.set(key,value);
    if(params.sort==='top-rated') permanentRedirect('/explore?type=all-time&sort=rating');
    permanentRedirect('/search'+(next.size?'?'+next:''));
  }
  if (process.env.VERDICT_CF_PREPARE === '1' && params.__vg_prepare === 'genre')
    return <DeferredResults view="genre"/>;
  if (isExploreChart(params)) return <CatalogueResults state={parseSearchPageState(params)} explore />;
  const initialDay = utcDay();
  const filters = parseExploreFilters(key => typeof params[key] === 'string' ? params[key] : null, Number(initialDay.slice(0, 4)));
  const { type, page, year, genre, sort, platform } = filters;
  // Let the annual selector stream independently of the chart on a cold discovery index.
  const years = type === 'popular-in-year'
    ? import('@/lib/services/public-discovery').then(({catalogueYears}) => catalogueYears('annual', platform || 'All')).catch(() => [])
    : undefined;
  const initialData = await loadExplore(type, page, filters.pageSize, year, genre, sort, platform).catch(() => undefined);
  return <ExploreClientPage initialDay={initialDay} years={years} initialData={initialData} initialKey={exploreFilterKey(filters)} />;
}
