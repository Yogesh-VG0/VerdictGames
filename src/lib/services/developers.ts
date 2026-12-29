import { withdrawnCatalogueFallback } from '@/lib/catalogue-withdrawal-fallback';
import { studioAverage } from '@/lib/utils/display-score';
import { canonicalStudioSlug, studioDisplayName } from '@/lib/utils/studio-display.mjs';
import { cache } from 'react';
import { compactPublicCache } from './compact-public-cache';
import type { DeveloperHub } from '@/lib/api';
import { getPublicSupabase } from '@/lib/supabase/public';
import { getServerSupabase } from '@/lib/supabase/server';
import { mapGameRow } from '@/lib/db/mappers';
import type { GameRow } from '@/lib/supabase/types';
import { collectSitemapRows } from '@/lib/seo/sitemap';
import { slugify } from '@/lib/utils/slugify';
import { isPublicSafeGame } from '@/lib/utils/publicSafety';
import { coalesceCatalogueRead } from '@/lib/db/cached-catalogue';
import { createRelatedReadCoalescer } from './related-read';
import { evidenceRevision } from './evidence-revision';
import { developerDirectoryKey, developerDirectoryMaxAge, isDeveloperDirectory } from './developer-directory-snapshot.mjs';
import { aWayOutDeveloper, developerHubCredits, reviewedGameMetadata, reviewedHubMemberships, valheimDeveloper } from '@/lib/utils/reviewed-game-metadata.mjs';

export const DEVELOPER_PAGE_REVALIDATE_SECONDS = 86400;
const DEVELOPER_API_REVALIDATE_SECONDS = 3600;

// Description is read for public-content filtering and never serialized.
const developerCardColumns = 'id,slug,title,description,developer,steam_app_id,rawg_id,igdb_id,cover_image,platforms,genres,tags,release_date,release_status,is_provisional,score,verdict_label,verdict_score,confidence,review_count,critic_score,igdb_rating,rawg_metacritic,steam_total_count,user_score,score_source';

const PUBLIC_DATABASE_READ_TIMEOUT_MS = 10_000;

const loadDeveloperDirectorySnapshot = compactPublicCache(coalesceCatalogueRead(async () => {
  const { data, error } = await getServerSupabase().from('gx_cache').select('payload')
    .eq('feed_key', developerDirectoryKey).abortSignal(AbortSignal.timeout(1500)).maybeSingle();
  const payload = data?.payload;
  if (error || !isDeveloperDirectory(payload, slugify)) throw new Error('Developer directory snapshot unavailable');
  return payload as { generatedAt: number; groups: Record<string, string[]> };
}), ['developer-alias-snapshot-v1'], { revalidate: 300 });

// A cold directory reads every studio name. Resolve one plain ASCII slug
// directly so its page does not wait for that. Filter by the exact slug, and
// let the directory keep authority over accents, aliases and unknown names.
export async function findStudioNames(slug: string, read: (pattern: string) => Promise<string[]>) {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) return undefined;
  const names = [...new Set(await read('%' + slug.replaceAll('-', '%') + '%'))].filter(name => slugify(name) === slug).sort();
  return names.length ? names : undefined;
}
const readStudioNames = (pattern: string) => Promise.resolve(getPublicSupabase().from('games').select('d:developer')
  .ilike('developer', pattern).limit(400).abortSignal(AbortSignal.timeout(2500)).then(({ data, error }) => {
    if (error) throw error;
    return (data ?? []).flatMap(row => row.d ? [row.d] : []);
  }));

const loadDeveloperDirectory = compactPublicCache(coalesceCatalogueRead(async () => {
  const db = getPublicSupabase();
  const names = new Set<string>();
  let after: string | undefined;
  for (;;) {
    let query = db.from('games').select('d:developer').not('developer', 'is', null)
      .neq('developer', '').order('developer', { ascending: true }).limit(1000);
    if (after) query = query.gt('developer', after);
    const { data, error } = await query.abortSignal(AbortSignal.timeout(PUBLIC_DATABASE_READ_TIMEOUT_MS));
    if (error) throw error;
    for (const row of data ?? []) if (row.d) names.add(row.d);
    if (!data?.length || data.length < 1000) break;
    const last = data[data.length - 1].d;
    if (!last || last === after) throw new Error('Developer directory cursor did not advance');
    after = last;
  }

  const namesBySlug = Object.create(null) as Record<string, string[]>;
  for (const name of names) {
    const slug = slugify(name);
    if (!(slug in namesBySlug)) namesBySlug[slug] = [];
    namesBySlug[slug].push(name);
  }
  return namesBySlug;
}).bind(null), ['developer-directory-v3'], { revalidate: DEVELOPER_PAGE_REVALIDATE_SECONDS, tags: ['public-explore'] });

// A newly published developer can be linked between alias scans.
// Share a bounded miss lookup across all slugs. Only the ordinary public
// directory uses it. A protected snapshot remains authoritative when enabled.
const recentDevelopers = compactPublicCache(coalesceCatalogueRead(async () => {
  const now = Date.now();
  const day = (offset: number) => new Date(now + offset * 86400000).toISOString().slice(0, 10);
  const { data, error } = await getPublicSupabase().from('games').select('d:developer')
    .gte('release_date', day(-45)).lte('release_date', day(30))
    .order('release_date', { ascending: false }).order('id').limit(250)
    .abortSignal(AbortSignal.timeout(2500));
  if (error) throw error;
  return [...new Set((data ?? []).flatMap(row => row.d?.trim() ? [row.d] : []))];
}).bind(null), ['developer-recent-v2'], { revalidate: 300, tags: ['public-explore'] });

const fetchDeveloperHub = async (slug: string, names: string[]): Promise<DeveloperHub | null> => {
  const rows = await collectSitemapRows(async (after, size) => {
    let query = getPublicSupabase().from('games').select(developerCardColumns)
      .in('developer', names).order('id', { ascending: true }).limit(size);
    if (after) query = query.gt('id', after);
    const { data, error } = await query.abortSignal(AbortSignal.timeout(PUBLIC_DATABASE_READ_TIMEOUT_MS));
    if (error) throw error;
    return (data ?? []) as unknown as GameRow[];
  });
  // A corrected studio may not exist in the raw directory yet. Look up
  // only the reviewed IDs, never all games published by the previous name.
  const ids = reviewedHubMemberships.filter(entry => slugify(entry[4]) === slug).map(entry => entry[0]);
  if (slug === aWayOutDeveloper.slug && !rows.some(row => row.id === aWayOutDeveloper.id)) {
    ids.push(aWayOutDeveloper.id);
  }
  if (ids.length) {
    const { data, error } = await getPublicSupabase().from('games').select(developerCardColumns)
      .in('id', ids).abortSignal(AbortSignal.timeout(PUBLIC_DATABASE_READ_TIMEOUT_MS));
    if (error) throw error;
    for (const row of (data ?? []) as unknown as GameRow[]) {
      if (ids.includes(row.id) && !rows.some(existing => existing.id === row.id) &&
          developerHubCredits(row).some(name => canonicalStudioSlug(slugify(name)) === slug)) rows.push(row);
    }
  }
  const games = rows.filter(row => {
    if (!row.cover_image || !isPublicSafeGame(row) || withdrawnCatalogueFallback('/game/' + row.slug)) return false;
    if (slug === valheimDeveloper.legacySlug) {
      if (row.developer === valheimDeveloper.oldName && row.id !== valheimDeveloper.id) return false;
      if (row.id === valheimDeveloper.id && (row.slug !== 'valheim' || row.steam_app_id !== 892970)) return false;
    }
    const credit = reviewedGameMetadata(row).developer;
    if (credit) return canonicalStudioSlug(slugify(credit)) === slug;
    return true;
  }).map(row => {
    const game = mapGameRow(row);
    const { id, slug, title, coverImage, platforms, genres, releaseDate, releaseDateTba,
      score, verdictLabel, verdictSummary, confidence, scoreSource, isProvisional, releaseStatus } = game;
    return { id, slug, title, coverImage, platforms, genres, releaseDate, releaseDateTba,
      score, verdictLabel, verdictSummary, confidence, scoreSource, isProvisional, releaseStatus };
  }).sort((a, b) => b.releaseDate.localeCompare(a.releaseDate));
  if (!games.length) return null;
  const name = studioDisplayName(names[0]);
  return { name, slug, gameCount: games.length,
    averageScore: studioAverage(games), games };
};
const hubReader = (revalidate: number) => compactPublicCache(fetchDeveloperHub.bind(null),
  ['developer-hub-v12', evidenceRevision], { revalidate, tags: ['public-explore'] });
const cachedDeveloperHub = hubReader(DEVELOPER_PAGE_REVALIDATE_SECONDS);
const apiDeveloperHub = hubReader(DEVELOPER_API_REVALIDATE_SECONDS);

const coalesceDeveloperHub = createRelatedReadCoalescer<DeveloperHub | null>();

export const loadDeveloperHub = cache(async (slug: string, documentRead = false): Promise<DeveloperHub | null> => {
  if (!/^[a-z0-9_-]{1,150}$/.test(slug) || withdrawnCatalogueFallback('/developers/' + slug)) return null;
  const canonical = canonicalStudioSlug(slug);
  if (canonical !== slug && withdrawnCatalogueFallback('/developers/' + canonical)) return null;
  slug = canonical;
  let names: string[] | undefined;
  if (process.env.DEVELOPER_DIRECTORY_SNAPSHOT_ENABLED === 'true') {
    const directory = await loadDeveloperDirectorySnapshot();
    if (Date.now() - directory.generatedAt >= developerDirectoryMaxAge) {
      throw new Error('Developer directory snapshot expired');
    }
    names = Object.hasOwn(directory.groups, slug) ? directory.groups[slug] : undefined;
  } else {
    // Index every spelling once per shared directory refresh, retaining their
    // original order for the canonical name and membership query.
    const pending = loadDeveloperDirectory();
    pending.catch(() => undefined);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const quick = await Promise.race([pending, new Promise<undefined>(resolve => { timer = setTimeout(resolve, 600, undefined); })])
      .catch(() => undefined).finally(() => clearTimeout(timer));
    if (quick) names = Object.hasOwn(quick, slug) ? quick[slug] : undefined;
    else {
      names = await findStudioNames(slug, readStudioNames).catch(() => undefined);
      if (!names) {
        const directory = await pending;
        names = Object.hasOwn(directory, slug) ? directory[slug] : undefined;
      }
    }
  }
  // Keep game links stable across both sides of a reviewed credit update.
  // Query only these exact studio names, never all games by a former publisher.
  if (slug === valheimDeveloper.legacySlug) names = [valheimDeveloper.name, valheimDeveloper.oldName];
  if (slug === aWayOutDeveloper.slug) names = [aWayOutDeveloper.name, aWayOutDeveloper.catalogueName];
  const reviewed = reviewedHubMemberships.find(entry => slugify(entry[4]) === slug);
  if (reviewed) names = [...new Set([reviewed[4], ...names ?? []])];
  if (!names && process.env.DEVELOPER_DIRECTORY_SNAPSHOT_ENABLED !== 'true') {
    const recent = await recentDevelopers();
    names = recent.filter(name => slugify(name) === slug);
  }
  if (!names?.length) return null;
  const aliases = names;
  const read = documentRead ? cachedDeveloperHub : apiDeveloperHub;
  return coalesceDeveloperHub(JSON.stringify([slug, aliases, documentRead]), () => read(slug, aliases));
});
