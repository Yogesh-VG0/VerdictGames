import { withdrawnCatalogueFallback } from '@/lib/catalogue-withdrawal-fallback';
import { studioAverage } from '@/lib/utils/display-score';
import { studioDisplayName } from '@/lib/utils/studio-display.mjs';
import { studioBuildIndex } from './studio-build-index';
import { parseStudios, developerCardColumns } from './studio-contract.mjs';
import { readFile } from 'node:fs/promises';
import { PHASE_PRODUCTION_BUILD } from 'next/constants';
import { visibilityExclusions } from '../catalogue-admission';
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
import { developerHubCredits, reviewedGameMetadata, reviewedHubMemberships, valheimDeveloper } from '@/lib/utils/reviewed-game-metadata.mjs';

export const DEVELOPER_PAGE_REVALIDATE_SECONDS = 21600;
const DEVELOPER_API_REVALIDATE_SECONDS = 3600;

// Description is read for public-content filtering and never serialized.


const PUBLIC_DATABASE_READ_TIMEOUT_MS = 10_000;

// Keep API stale-while-revalidate behavior. Both callers share the same
// persisted key, and only the document must wait for a refresh it starts.
function directoryReader<T>(
  read: () => Promise<T>, keys: string[], options: { revalidate: number; tags?: string[] },
) {
  const api = compactPublicCache(read, keys, options);
  const document = compactPublicCache(read, keys, { ...options, awaitSourceRefresh: true });
  return (documentRead: boolean) => documentRead ? document() : api();
}

const loadDeveloperDirectorySnapshot = directoryReader(coalesceCatalogueRead(async () => {
  const { data, error } = await getServerSupabase().from('gx_cache').select('payload')
    .eq('feed_key', developerDirectoryKey).abortSignal(AbortSignal.timeout(1500)).maybeSingle();
  const payload = data?.payload;
  if (error || !isDeveloperDirectory(payload, slugify)) throw new Error('Developer directory snapshot unavailable');
  return payload as { generatedAt: number; groups: Record<string, string[]> };
}), ['developer-alias-snapshot-v1'], { revalidate: 300 });

// The slugger can drop punctuation within a word, expand & to a whole
// 'and' token and lowercase non-ASCII letters to i or k. Only use required
// ASCII characters as a coarse filter. Exact slug equality remains mandatory.
export async function findStudioNames(slug: string, read: (pattern: string) => Promise<string[]>) {
  if (slug.length > 150 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) return undefined;
  const letters = slug.split('-').filter(word => word !== 'and').join('').replace(/[ik]/g, '');
  // Short subsequences overmatch hundreds of names. For at most eight
  // characters use a bounded, generated PostgreSQL expression. Slug input
  // cannot supply regex syntax. Exact matches may contain ignored punctuation.
  let pattern = '%' + [...letters.slice(0, 12)].join('%') + '%';
  if (letters.length <= 6 && slug.length <= 8 && !slug.split('-').includes('and')) {
    const sequence = [...slug.replaceAll('-', '')].map(c =>
      c === 'i' ? '[iIİ]' : c === 'k' ? '[kKK]' : '[' + c + c.toUpperCase() + ']');
    pattern = '^[^a-zA-Z0-9_]*' + sequence.join('[^a-zA-Z0-9_]*') + '[^a-zA-Z0-9_]*$';
  } else if (!letters) return undefined;
  const candidates = await read(pattern);
  if (candidates.length > 400) return undefined;
  const names = [...new Set(candidates)].filter(name => slugify(name) === slug)
    .sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  return names.length ? names : undefined;
}
const readStudioNames = (pattern: string, signal: AbortSignal) => Promise.resolve(getPublicSupabase().from('games').select('d:developer')
  .filter('developer', pattern.startsWith('^') ? 'match' : 'ilike', pattern).limit(401).abortSignal(AbortSignal.any([signal, AbortSignal.timeout(2500)])).then(({ data, error }) => {
    if (error) throw error;
    // A truncated result could silently cache an incomplete studio for hours.
    if (data && data.length > 400) return [];
    return (data ?? []).flatMap(row => row.d ? [row.d] : []);
  }));

// A slow optional lookup must never hold up a completed directory. Only
// cancel the private fallback, since other requests can share the directory.
export async function resolveStudioNames(
  slug: string, directory: Promise<Record<string, string[]>>,
  read: (pattern: string, signal: AbortSignal) => Promise<string[]>,
) {
  const primary = directory.then(groups => Object.hasOwn(groups, slug) ? groups[slug] : undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const fallback = new AbortController();
  try {
    const delay = new Promise<void>(resolve => { timer = setTimeout(resolve, 600); });
    const start = primary.then(() => false, () => true);
    if (!await Promise.race([start, delay.then(() => true)])) return await primary;
    const alternate = findStudioNames(slug, pattern => read(pattern, fallback.signal))
      .catch(() => undefined).then(names => names ?? primary);
    return await Promise.race([primary.catch(() => alternate), alternate]);
  } finally {
    clearTimeout(timer);
    fallback.abort();
  }
}

function groupDeveloperNames(names: Iterable<string>) {
  const namesBySlug = Object.create(null) as Record<string, string[]>;
  for (const name of names) {
    const slug = slugify(name);
    if (!(slug in namesBySlug)) namesBySlug[slug] = [];
    namesBySlug[slug].push(name);
  }
  return namesBySlug;
}

// Opt in only after the invoker function has been independently qualified.
// The array is one scalar result, not a PostgREST row page. Never sort again
// in JS: the database collation determines the preferred spelling.
const loadDistinctDirectory = directoryReader(async () => {
  const { data, error } = await getPublicSupabase().rpc('studio_directory_names_v1')
    .abortSignal(AbortSignal.timeout(PUBLIC_DATABASE_READ_TIMEOUT_MS));
  if (error) throw error;
  if (!Array.isArray(data) || data.length > 20_000 ||
      !data.every(name => typeof name === 'string' && name.length > 0 && name.length <= 1_000) ||
      new Set(data).size !== data.length) {
    throw new Error('Invalid or incomplete studio directory');
  }
  return groupDeveloperNames(data);
}, ['developer-distinct-v1'], { revalidate: DEVELOPER_PAGE_REVALIDATE_SECONDS, tags: ['public-explore'] });

const loadDeveloperDirectory = directoryReader(coalesceCatalogueRead(async () => {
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

  return groupDeveloperNames(names);
}).bind(null), ['developer-directory-v3'], { revalidate: DEVELOPER_PAGE_REVALIDATE_SECONDS, tags: ['public-explore'] });

// A newly published developer can be linked between alias scans.
// Share a bounded miss lookup across all slugs. Only the ordinary public
// directory uses it. A protected snapshot remains authoritative when enabled.
const recentDevelopers = directoryReader(coalesceCatalogueRead(async () => {
  const now = Date.now();
  const day = (offset: number) => new Date(now + offset * 86400000).toISOString().slice(0, 10);
  const { data, error } = await getPublicSupabase().from('games').select('d:developer')
    .gte('release_date', day(-45)).lte('release_date', day(30))
    .order('release_date', { ascending: false }).order('id').limit(250)
    .abortSignal(AbortSignal.timeout(2500));
  if (error) throw error;
  return [...new Set((data ?? []).flatMap(row => row.d?.trim() ? [row.d] : []))];
}).bind(null), ['developer-recent-v2'], { revalidate: 300, tags: ['public-explore'] });

async function openStudios(fingerprint: string) {
  if (!/^[a-f0-9]{64}$/.test(fingerprint)) throw Error('Invalid studio fingerprint');
  const bytes = await readFile('.verdict-build/studios.json');
  const { studios, rows } = parseStudios(bytes, fingerprint, visibilityExclusions) as {
    studios: string[], rows: GameRow[]
  };
  if (studios.some(slug => withdrawnCatalogueFallback('/developers/' + slug)) ||
      rows.some(row => withdrawnCatalogueFallback('/game/' + row.slug) || !isPublicSafeGame(row))) {
    throw Error('Excluded studio input');
  }
  const index = studioBuildIndex(rows);
  const groups = groupDeveloperNames(index.names.sort((a,b) => Buffer.compare(Buffer.from(a),Buffer.from(b))));
  return { groups, index, studios: new Set(studios) };
}

let opening: ReturnType<typeof openStudios> | undefined;
function studioInput() {
  const fp = process.env.VERDICT_BUILD_STUDIO_FINGERPRINT;
  if (process.env.NEXT_PHASE !== PHASE_PRODUCTION_BUILD || fp === undefined) return undefined;
  return opening ??= openStudios(fp);
}

export async function studioBuildParams() {
  const source = await studioInput();
  return source ? [...source.studios].map(slug => ({ slug })) : [];
}

const fetchDeveloperHub = async (slug: string, names: string[]): Promise<DeveloperHub | null> => {
  const source = await studioInput();
  const rows = source ? source.index.members(names) : await collectSitemapRows(async (after, size) => {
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
  if (ids.length) {
    const { data, error } = source ? { data: source.index.credits(ids), error: null } : await getPublicSupabase().from('games').select(developerCardColumns)
      .in('id', ids).abortSignal(AbortSignal.timeout(PUBLIC_DATABASE_READ_TIMEOUT_MS));
    if (error) throw error;
    for (const row of (data ?? []) as unknown as GameRow[]) {
      if (ids.includes(row.id) && !rows.some(existing => existing.id === row.id) &&
          developerHubCredits(row).some(name => slugify(name) === slug)) rows.push(row);
    }
  }
  const games = rows.filter(row => {
    if (!row.cover_image || !isPublicSafeGame(row)) return false;
    const credit = reviewedGameMetadata(row).developer;
    if (credit) return slugify(credit) === slug || (row.id === valheimDeveloper.id && slug === valheimDeveloper.legacySlug);
    return slug !== valheimDeveloper.slug || row.developer !== valheimDeveloper.oldName;
  }).map(row => {
    const game = mapGameRow(row);
    const { id, slug, title, coverImage, platforms, genres, releaseDate, releaseDateTba,
      score, verdictLabel, verdictSummary, confidence, scoreSource, isProvisional, releaseStatus } = game;
    return { id, slug, title, coverImage, platforms, genres, releaseDate, releaseDateTba,
      score, verdictLabel, verdictSummary, confidence, scoreSource, isProvisional, releaseStatus };
  }).sort((a, b) => b.releaseDate.localeCompare(a.releaseDate));
  if (!games.length) return null;
  const name = slug === valheimDeveloper.legacySlug && games.length === 1 && games[0].id === valheimDeveloper.id
    ? valheimDeveloper.name : studioDisplayName(names[0]);
  return { name, slug, gameCount: games.length,
    averageScore: studioAverage(games), games };
};
const hubReader = (revalidate: number, awaitSourceRefresh = false) => compactPublicCache(fetchDeveloperHub.bind(null),
  ['developer-hub-v11', evidenceRevision], { revalidate, awaitSourceRefresh, tags: ['public-explore'] });
const cachedDeveloperHub = hubReader(DEVELOPER_PAGE_REVALIDATE_SECONDS, true);
const apiDeveloperHub = hubReader(DEVELOPER_API_REVALIDATE_SECONDS);

const coalesceStudioNames = createRelatedReadCoalescer<string[] | undefined>();
const coalesceDeveloperHub = createRelatedReadCoalescer<DeveloperHub | null>();

export const loadDeveloperHub = cache(async (slug: string, documentRead = false): Promise<DeveloperHub | null> => {
  if (!/^[a-z0-9_-]{1,150}$/.test(slug) || withdrawnCatalogueFallback('/developers/' + slug)) return null;
  let names: string[] | undefined;
  const source = await studioInput();
  if (source) {
    if (!source.studios.has(slug)) throw Error('Unknown studio build path');
    names = source.groups[slug];
  } else if (process.env.DEVELOPER_DIRECTORY_SNAPSHOT_ENABLED === 'true') {
    const directory = await loadDeveloperDirectorySnapshot(documentRead);
    if (Date.now() - directory.generatedAt >= developerDirectoryMaxAge) {
      throw new Error('Developer directory snapshot expired');
    }
    names = Object.hasOwn(directory.groups, slug) ? directory.groups[slug] : undefined;
  } else if (process.env.DEVELOPER_DISTINCT_RPC_ENABLED === 'true') {
    // Avoid starting a second scan or returning a partial spelling match
    // while a single authoritative read is pending.
    const directory = await loadDistinctDirectory(documentRead);
    names = Object.hasOwn(directory, slug) ? directory[slug] : undefined;
  } else {
    // Index every spelling once per shared directory refresh, retaining their
    // original order for the canonical name and membership query.
    // Share the race, including its cancellation controller. Keep document
    // reads separate so they cannot inherit a stale API response.
    names = await coalesceStudioNames(JSON.stringify([slug, documentRead]), () =>
      resolveStudioNames(slug, loadDeveloperDirectory(documentRead), readStudioNames));
  }
  if (slug === valheimDeveloper.slug) names = [...new Set([valheimDeveloper.name, ...names ?? [], valheimDeveloper.oldName])];
  const reviewed = reviewedHubMemberships.find(entry => slugify(entry[4]) === slug);
  if (reviewed) names = [...new Set([reviewed[4], ...names ?? []])];
  if (!source && !names && process.env.DEVELOPER_DIRECTORY_SNAPSHOT_ENABLED !== 'true') {
    const recent = await recentDevelopers(documentRead);
    names = recent.filter(name => slugify(name) === slug);
  }
  if (source && !names?.length) throw Error('Missing studio build membership');
  if (!names?.length) return null;
  const aliases = names;
  const read = source ? fetchDeveloperHub : documentRead ? cachedDeveloperHub : apiDeveloperHub;
  const hub = await coalesceDeveloperHub(JSON.stringify([slug, aliases, documentRead]), () => read(slug, aliases));
  if (source && !hub) throw Error('Empty studio build membership');
  if (!hub) return null;
  // A public cache entry can survive a change to the settled withdrawal set.
  const games = hub.games.filter(card => !withdrawnCatalogueFallback('/game/' + card.slug));
  if (!games.length) return null;
  return games.length === hub.games.length ? hub :
    { ...hub, games, gameCount: games.length, averageScore: studioAverage(games) };
});
