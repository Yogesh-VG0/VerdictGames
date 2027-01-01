import { retiredCollection } from '@/lib/utils/curatedLists';
import { catalogueProjection } from './catalogue-projection';
import type { GameRow } from '@/lib/supabase/types';
import { completeDiscoverySources } from './complete-discovery-sources';
import { withdrawalRevision, withdrawnCatalogueFallback } from '@/lib/catalogue-withdrawal-fallback';
import { compactPublicCache } from './compact-public-cache';
import { sitemapWindow } from './catalogue-window';
import type { MetadataRoute } from "next";
import { SITE_URL } from "@/lib/seo";
import { collectSitemapRows } from "@/lib/seo/sitemap";
import { isPublicSafeGame } from "@/lib/utils/publicSafety";
import { buildStudioDirectory } from './studio-directory';
import { canonicalStudioSlug, listedStudioSlug } from '@/lib/utils/studio-display.mjs';
import { GAME_DETAIL_SLUG_REDIRECTS } from '@/lib/utils/game-slug-redirects.mjs';

import { getServerSupabase } from "@/lib/supabase/server";
import { getPublicSupabase } from "@/lib/supabase/public";
import { coalesceCatalogueRead } from "@/lib/db/cached-catalogue";
import { evidenceRevision } from './evidence-revision';
import { finishAfterResponse, readCurrentOrSaved, readSavedOnly, requireSavedSnapshot, sharePending } from './saved-snapshot';
import { isCompleteSitemapSnapshot } from "@/lib/seo/sitemap-snapshot.mjs";

const readPublishedSnapshot = coalesceCatalogueRead(async () => {
  const { data, error } = await getServerSupabase().rpc('read_certified_sitemap')
    .abortSignal(AbortSignal.timeout(2_000));
  if (error) throw error;
  if (!isCompleteSitemapSnapshot(data)) throw new Error('Fresh visibility-certified sitemap unavailable');
  return (data as { paths: string[] }).paths;
});

const sitemapFields = 'id,slug,title,is_adult,developer,rawg_id,igdb_id,steam_app_id,cover_image,score,tags,genres,explore_primary_safe';
type SitemapRow = Pick<GameRow, 'id' | 'slug' | 'title' | 'is_adult' | 'developer' | 'rawg_id' | 'igdb_id' |
  'steam_app_id' | 'cover_image' | 'score' | 'tags' | 'genres'> & { explore_primary_safe: boolean | null };
const summary = catalogueProjection(sitemapFields);
const full = catalogueProjection(sitemapFields + ',description');
const SITEMAP_REVALIDATE_SECONDS = 21600;

export async function loadCommunitySitemap() {
  const supabase = getPublicSupabase();
  const deadline = AbortSignal.timeout(10_000);
  const [lists, profiles] = await Promise.all([
    collectSitemapRows(async (after, size) => {
      let query = supabase.from('lists').select('id, slug')
        .eq('is_public', true).order('id', { ascending: true }).limit(size);
      if (after) query = query.gt('id', after);
      const { data, error } = await query.abortSignal(deadline);
      if (error) throw error;
      return data ?? [];
    }),
    collectSitemapRows(async (after, size) => {
      let query = supabase.from('profiles').select('id, username')
        .order('id', { ascending: true }).limit(size);
      if (after) query = query.gt('id', after);
      const { data, error } = await query.abortSignal(deadline);
      if (error) throw error;
      return data ?? [];
    }),
  ]);
  const listPages: MetadataRoute.Sitemap = lists.filter(list => /^[a-zA-Z0-9_-]{1,150}$/.test(list.slug) && !retiredCollection(list.slug)).map(list => ({
    url: `${SITE_URL}/lists/${list.slug}`, changeFrequency: 'weekly', priority: 0.7,
  }));
  const profilePages: MetadataRoute.Sitemap = profiles.filter(profile => /^[a-zA-Z0-9_-]{1,50}$/.test(profile.username))
    .map(profile => ({ url: `${SITE_URL}/profile/${encodeURIComponent(profile.username)}`, changeFrequency: 'weekly', priority: 0.4 }));
  return { listPages, profilePages };
}

// Keep repeated origin, route, frequency and studio priority out of the
// persistent value. Expand only when serializing the current response.
type CatalogueLinks = { games: [slug: string, priority: number][]; studios: string[] };

// Share a complete catalogue across edge locations. A new UTC window must
// fetch fresh rows instead of letting a stale value populate another CDN window.
const readSitemapWindow = (windowId: number) => {
  // Published games and studio links change together. Reuse the admission
  // tag so an insertion need not wait for the next six-hour catalogue scan.
  return compactPublicCache((async (): Promise<CatalogueLinks> => {
    requireSavedSnapshot();
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    if (!url || !key) throw new Error('Sitemap database configuration is missing');

    const supabase = getPublicSupabase();

    // Community URLs must reflect privacy changes immediately in their own no-store feed.
    const compact = await collectSitemapRows(async (after, size) => {
      let query = supabase.from('games')
        .select(summary.select)
        .order('id', { ascending: true }).limit(size);
      if (after) query = query.gt('id', after);
      const { data, error } = await query.abortSignal(AbortSignal.timeout(10000));
      if (error) throw error;
      return summary.decode<SitemapRow>(data);
    }, 1000);

    // The database checks descriptions on every relevant write. Only an
    // explicit safe classification lets us omit that text. Fetch all fields
    // together for exceptions so metadata cannot cross between snapshots.
    const games = await completeDiscoverySources(compact, AbortSignal.timeout(10000), async (ids, signal) => {
      const { data, error } = await supabase.from('games')
        .select(full.select)
        .in('id', ids).order('id').limit(ids.length).abortSignal(signal);
      if (error) throw error;
      return full.decode<SitemapRow & Pick<GameRow, 'description'>>(data);
    });

    const publicGames = games.filter(game =>
      /^[a-z0-9-]{1,100}$/i.test(game.slug) && game.title && isPublicSafeGame(game)
      && !Object.hasOwn(GAME_DETAIL_SLUG_REDIRECTS, game.slug)
      && !withdrawnCatalogueFallback("/game/" + game.slug)
    );
    return {
      games: publicGames.map(game => [game.slug, game.score >= 80 ? 0.9 : game.score >= 50 ? 0.8 : 0.7]),
      studios: buildStudioDirectory(publicGames).map(({ slug }) => slug)
        .filter(slug => !withdrawnCatalogueFallback('/developers/' + slug)),
    };
  }).bind(null), ["sitemap-catalogue-v14", evidenceRevision, withdrawalRevision, String(windowId)], {
    revalidate: SITEMAP_REVALIDATE_SECONDS, tags: ['public-explore'],
  })();
};

// A crawler must not wait for the first scan of a window. Give the scan eight
// seconds, then serve the previous complete window while it finishes.
const shareSitemap = sharePending<CatalogueLinks>();
function getCachedDynamicSitemapPages() {
  const windowId = sitemapWindow(Date.now());
  return readCurrentOrSaved(shareSitemap(String(windowId), () => readSitemapWindow(windowId)),
    () => readSavedOnly(() => readSitemapWindow(windowId - 1)), finishAfterResponse, 8000);
}

export async function loadSitemap(): Promise<MetadataRoute.Sitemap> {
  // Static pages
  const staticPages: MetadataRoute.Sitemap = [
    { url: `${SITE_URL}`, changeFrequency: "daily", priority: 1.0 },
    ...(process.env.NEXT_PUBLIC_VERDICT_CHARTS === '1' ? [{ url: SITE_URL + '/developers', changeFrequency: 'daily' as const, priority: 0.7 }] : []),
    { url: `${SITE_URL}/explore`, changeFrequency: "daily", priority: 0.9 },
    ...['all-time','all-time&sort=rating','recent'].map(query => ({
      url: SITE_URL+'/explore?type='+query, changeFrequency: 'daily' as const, priority: 0.7,
    })),
    { url: `${SITE_URL}/search`, changeFrequency: "daily", priority: 0.8 },
    ...['trending', 'top-rated', 'newest', 'upcoming', 'recently-added'].map(sort => ({
      url: `${SITE_URL}/search?sort=${sort}`, changeFrequency: 'daily' as const, priority: 0.7,
    })),
    { url: `${SITE_URL}/calendar?view=events`, changeFrequency:"daily", priority:0.7 },
    { url: `${SITE_URL}/calendar`, changeFrequency: "daily", priority: 0.8 },
    { url: `${SITE_URL}/lists`, changeFrequency: "weekly", priority: 0.7 },
    { url: `${SITE_URL}/reviews`, changeFrequency: "weekly", priority: 0.7 },
    { url: `${SITE_URL}/news`, changeFrequency: "daily", priority: 0.7 },
    { url: `${SITE_URL}/search?tab=deals`, changeFrequency: "daily", priority: 0.8 },
    { url: `${SITE_URL}/search?tab=free`, changeFrequency: "daily", priority: 0.8 },
    { url: `${SITE_URL}/compare`, changeFrequency: "weekly", priority: 0.6 },
    { url: `${SITE_URL}/about`, lastModified: "2026-11-25", changeFrequency: "monthly", priority: 0.4 },
    { url: `${SITE_URL}/privacy`, changeFrequency: "yearly", priority: 0.2 },
    { url: `${SITE_URL}/terms`, changeFrequency: "yearly", priority: 0.2 },
  ];

  if (process.env.SITEMAP_SNAPSHOT_ENABLED === 'true') {
    const paths = await readPublishedSnapshot();
    const catalogue = new Set<string>();
    for (const path of paths) {
      if (withdrawnCatalogueFallback(path)) continue;
      if (path.startsWith('/game/')) catalogue.add(path);
      if (!path.startsWith('/developers/')) continue;
      const slug = path.slice('/developers/'.length);
      if (!listedStudioSlug(slug)) continue;
      const canonical = '/developers/' + canonicalStudioSlug(slug);
      if (path === canonical || !withdrawnCatalogueFallback(canonical)) catalogue.add(canonical);
    }
    return [...staticPages, ...Array.from(catalogue, path => ({ url: SITE_URL + path }))];
  }

  // Dynamic game pages
  // Never return a partial catalog when a batch fails.
  const { games, studios } = await getCachedDynamicSitemapPages();
  const canonicalStudios = new Set(studios.map(canonicalStudioSlug));
  return [
    ...staticPages,
    ...games.map(([slug, priority]) => ({
      url: SITE_URL + '/game/' + slug, changeFrequency: 'weekly' as const, priority,
    })),
    ...[...canonicalStudios].filter(slug => !withdrawnCatalogueFallback('/developers/' + slug)).map(slug => ({
      url: SITE_URL + '/developers/' + slug, changeFrequency: 'weekly' as const, priority: 0.6,
    })),
  ];
}
