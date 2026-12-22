import { DISCOVERY_CURSOR, discoveryScopeError, hasDiscoveryScope, type SearchGamesState } from "@/lib/search";
import type { Game, PaginatedResponse } from "@/lib/types";
import type { GameRow } from "@/lib/supabase/types";
import { timingSafeEqual } from 'node:crypto';
import { verifiedVercelHome } from './homepage-isr';
import { createVerdictRankingClient, createHybridCatalogueClient, createHybridCompareClient, createHybridPlayerClient, createHybridPublicationClient } from "./hybrid-catalogue-client";
import { steamReviewSummaryForApp } from '@/lib/external/steam-review-summary.mjs';
import { isLegacySharedSteamListing } from '@/lib/utils/steam-identity.mjs';
import { isSteamPortraitArtwork, needsProviderPortrait } from '@/lib/utils/artwork-policy.mjs';
import { hasConflictingIgdbIdentity } from '@/lib/utils/reviewed-game-metadata.mjs';

const initialSorts = new Set(['relevance', 'recently-added']);
const rollingSorts = new Set(['newest', 'top-rated']);
type PublishedIgdb = { id: number; rating: number; observedAt: number };
type PublishedSteamCover = { id: number; value: string; observedAt: number };
export type PublishedBrowseIdentity = Pick<Game, 'id' | 'slug'> & {
  publishedIgdb?: PublishedIgdb;
  publishedCover?: PublishedSteamCover;
};
type RatingSource = Pick<GameRow, 'igdb_id' | 'igdb_rating' | 'critic_score' | 'score_source' | 'rawg_metacritic' | 'last_enriched_at'> &
  Partial<Pick<GameRow, 'steam_app_id' | 'rawg_id'>>;
type MetadataSource = Pick<GameRow, 'rawg_id' | 'header_image' | 'description' | 'igdb_summary' | 'wikipedia_excerpt' | 'screenshots'> &
  Partial<Pick<GameRow, 'steam_app_id' | 'last_enriched_at' | 'cover_image' | 'is_featured_manual'>>;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const slug = /^[a-z0-9-]{1,100}$/i;
const canonicalSlug = /^[a-z0-9-]{1,100}$/;

export type PublicationProjection = { candidate: string; active: string; successor: string; certificate: string;
  pair?: { slugs: [string, string]; ids: [string, string] } };
export function readPublicationProjection(headers: Headers): PublicationProjection | null {
  const requested = headers.get('x-verdict-publication-projection');
  if (!requested) return null;
  const proof = process.env.VERDICT_EDGE_PUBLICATION_PROOF ?? '';
  const authorization = headers.get('authorization') ?? '';
  const [candidate, active, successor, certificate, ...pair] = requested.split('.');
  const digest = /^[a-f0-9]{64}$/;
  const [first, firstId, second, secondId] = pair;
  if (headers.has('origin') || (pair.length !== 0 && (pair.length !== 4 || !(first < second) ||
        !canonicalSlug.test(first) || !canonicalSlug.test(second) || !uuid.test(firstId) || !uuid.test(secondId) || firstId === secondId)) ||
      ![candidate, active, successor, certificate, proof].every(value => digest.test(value ?? '')) ||
      ![active, successor].includes(certificate) || !/^Bearer [a-f0-9]{64}$/.test(authorization) ||
      !timingSafeEqual(Buffer.from(authorization), Buffer.from('Bearer ' + proof))) {
    throw new Error('Invalid publication projection request');
  }
  return { candidate, active, successor, certificate,
    ...(pair.length ? { pair: { slugs: [first, second], ids: [firstId, secondId] } } : {}) };
}

function readPublishedIgdb(value: unknown) {
  if (typeof value !== 'object' || !value) return null;
  const { id, rating, observedAt } = value as Record<string, unknown>;
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1 ||
      typeof rating !== 'number' || !Number.isInteger(rating) || rating < 1 || rating > 100 ||
      typeof observedAt !== 'number' || !Number.isSafeInteger(observedAt) || observedAt <= 0 || observedAt > Date.now()) return null;
  return { id, rating, observedAt };
}

function acceptsPublishedIgdb(row: RatingSource) {
  return !hasConflictingIgdbIdentity(row.steam_app_id, row.igdb_id, row.rawg_id) &&
    Number.isSafeInteger(row.igdb_id) && typeof row.igdb_rating === 'number' &&
    row.rawg_metacritic === null && row.score_source === 'steam' && row.igdb_rating === row.critic_score;
}

export function applyPublishedIgdb<T extends RatingSource>(row: T, evidence?: PublishedIgdb | null): T {
  return evidence && acceptsPublishedIgdb(row) && row.igdb_id === evidence.id &&
    Date.parse(row.last_enriched_at ?? '') < evidence.observedAt
    ? { ...row, igdb_rating: evidence.rating, critic_score: evidence.rating } : row;
}

function readPublishedSteamCover(evidence: unknown, now = Date.now()): PublishedSteamCover | null {
  if (!evidence || typeof evidence !== 'object') return null;
  const { id, value, observedAt } = evidence as Record<string, unknown>;
  return typeof id === 'number' && Number.isSafeInteger(id) && id > 0 &&
    typeof value === 'string' && value.length <= 512 && isSteamPortraitArtwork(value, id) &&
    typeof observedAt === 'number' && Number.isSafeInteger(observedAt) && observedAt > 0 && observedAt <= now
    ? { id, value, observedAt } : null;
}

export function applyPublishedSteamCover<T extends Pick<MetadataSource, 'steam_app_id' | 'last_enriched_at' | 'cover_image' | 'is_featured_manual'>>(
  row: T, cover?: PublishedSteamCover | null,
): T {
  return cover && cover.id === row.steam_app_id && !(Date.parse(row.last_enriched_at ?? '') >= cover.observedAt) &&
    !row.is_featured_manual && needsProviderPortrait(row.cover_image, row.steam_app_id)
    ? { ...row, cover_image: cover.value } : row;
}

export function canRefreshPublishedMetadata(row: MetadataSource) {
  return usesIndexedCatalogue() && (
    Number.isSafeInteger(row.rawg_id) && Boolean(row.rawg_id) && (!row.header_image || !hasOverview(row) || !row.screenshots?.length) ||
    Boolean(row.steam_app_id) && needsProviderPortrait(row.cover_image, row.steam_app_id)
  );
}

export function canRefreshPublishedGameFields(row: RatingSource & MetadataSource & Pick<GameRow, 'slug'>) {
  return canRefreshPublishedMetadata(row) || canRefreshPublishedIgdb(row) ||
    usesIndexedCatalogue() && Boolean(row.steam_app_id) && !isLegacySharedSteamListing(row.slug, row.steam_app_id);
}

function hasOverview(row: MetadataSource) {
  return [row.description, row.igdb_summary, row.wikipedia_excerpt].some(text => text?.trim());
}

function isPublishedProviderImage(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 512 &&
    /^https:\/\/(?:media\.rawg\.io|images\.igdb\.com)\/[a-zA-Z0-9_./%+-]+\.(?:jpg|jpeg|png|webp)$/i.test(value);
}

export function applyPublishedMetadata<T extends MetadataSource>(row: T, evidence: unknown, now = Date.now()): T {
  if (!evidence || typeof evidence !== 'object') return row;
  const fields = evidence as Record<string, { id: unknown; observedAt: unknown; value: unknown }>;
  const value = (key: string) => {
    const item = fields[key];
    return item?.id === row.rawg_id && typeof item.id === 'number' && item.id > 0 &&
      typeof item.observedAt === 'number' && Number.isSafeInteger(item.observedAt) && item.observedAt > 0 &&
      item.observedAt <= now ? item.value : null;
  };
  const header = value('header_image');
  const description = value('description');
  const screenshots = value('screenshots');
  const steam = fields.steam_review_summary;
  const cover = readPublishedSteamCover(fields.cover_image, now);
  const summary = steam?.id === row.steam_app_id
    ? steamReviewSummaryForApp(steam?.value, row.steam_app_id, now) : null;
  const patch = {
    ...(!row.header_image && isPublishedProviderImage(header) && { header_image: header }),
    ...(!hasOverview(row) && typeof description === 'string' && description.length >= 40 &&
      description.length <= 8000 && !/[<>]/.test(description) && { description }),
    ...(!row.screenshots?.length && Array.isArray(screenshots) && screenshots.length > 0 &&
      screenshots.length <= 8 && screenshots.every(isPublishedProviderImage) && { screenshots }),
    ...(summary && steam.observedAt === summary.observedAt &&
      !(Date.parse(row.last_enriched_at ?? '') >= summary.observedAt) && { steam_review_summary: summary }),
  };
  return applyPublishedSteamCover(Object.keys(patch).length ? { ...row, ...patch } : row, cover);
}

export async function readPublishedGameFields<T extends RatingSource & MetadataSource & Pick<GameRow, 'id' | 'slug'>>(
  row: T, publication?: PublicationProjection | null,
): Promise<T> {
  if (!publication && !canRefreshPublishedGameFields(row)) return row;
  const proof = await readPreparedComparison(row.slug, row.slug, publication);
  if (publication && (!proof || proof.ids[0] !== row.id || Date.now() >= proof.expiresAt)) {
    throw new Error('Reserved publication detail projection is unavailable');
  }
  if (!proof || proof.ids[0] !== row.id || Date.now() >= proof.expiresAt) return row;
  const rated = applyPublishedIgdb(row, proof.ratings[0]);
  return applyPublishedMetadata(rated, proof.metadata[0]);
}

export async function readPublishedGameIgdb<T extends RatingSource & Pick<GameRow, 'id' | 'slug'>>(row: T): Promise<T> {
  if (!canRefreshPublishedIgdb(row)) return row;
  const proof = await readPreparedComparison(row.slug, row.slug);
  return proof && proof.ids[0] === row.id && Date.now() < proof.expiresAt ? applyPublishedIgdb(row, proof.ratings[0]) : row;
}

export function usesIndexedCatalogue() {
  return !verifiedVercelHome() && process.env.VERDICT_EDGE_INDEXED_LOOKUPS_ENABLED === 'true';
}

export function canRefreshPublishedIgdb(row: RatingSource) {
  return usesIndexedCatalogue() && acceptsPublishedIgdb(row);
}

function configuration() {
  if (verifiedVercelHome()) return null;
  const origin = process.env.VERDICT_EDGE_BROWSE_ORIGIN ?? '';
  const key = process.env.VERDICT_EDGE_BROWSE_KEY ?? '';
  return /^https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev$/.test(origin) ? { origin, key } : null;
}

export async function readLatestPlayerActivity(game: Pick<Game, 'id' | 'slug' | 'steamAppId' | 'playersUpdatedAt'>) {
  if (isLegacySharedSteamListing(game.slug, game.steamAppId)) return null;
  if (process.env.VERDICT_EDGE_PLAYER_ACTIVITY_ENABLED !== 'true' || !game.steamAppId || !uuid.test(game.id) || !slug.test(game.slug)) return null;
  try {
    const configured = configuration();
    if (!configured) return null;
    const result = await createHybridPlayerClient(configured.origin, configured.key)(game.slug);
    const now = Date.now();
    if (result.status !== 200 || !result.browseLease || now >= result.browseLease.expiresAt) return null;
    const body = JSON.parse(new TextDecoder().decode(result.body));
    const data = body?.data;
    if (body?.success !== true || data?.id !== game.id || data.slug !== game.slug || data.steamAppId !== game.steamAppId ||
        !Number.isSafeInteger(data.count) || data.count < 0 || typeof data.observedAt !== 'string') return null;
    const observed = Date.parse(data.observedAt);
    const incumbent = Date.parse(game.playersUpdatedAt ?? '');
    if (!(observed <= now && observed > now - 8 * 3_600_000) || observed <= incumbent) return null;
    return { currentPlayers: data.count as number, playersUpdatedAt: data.observedAt as string };
  } catch {
    return null;
  }
}

export async function readPreparedComparison(g1: string, g2: string, publication?: PublicationProjection | null) {
  if (!usesIndexedCatalogue()) return null;
  try {
    const configured = configuration();
    if (!configured) return null;
    const pair = publication?.pair;
    const [first, second] = pair?.slugs ?? [g1, g2];
    if (publication && (pair ? (g1 === g2 ? !pair.slugs.includes(g1) : first !== g1 || second !== g2) : g1 !== g2)) return null;
    const result = publication
      ? await createHybridPublicationClient(configured.origin, process.env.VERDICT_EDGE_PUBLICATION_PROOF ?? '')(first, {
        candidate: publication.candidate, active: publication.active, successor: publication.successor, certificate: publication.certificate,
        ...(pair && { peer: second, ids: pair.ids.join(',') }),
      })
      : await createHybridCompareClient(configured.origin, configured.key)(g1, g2);
    if (result.status !== 200 || !result.browseLease ||
        (publication && result.browseLease.certificate !== publication.certificate)) return null;
    const json = JSON.parse(new TextDecoder().decode(result.body));
    const { game1: left, game2: right } = json?.data ?? {};
    if (json?.success !== true || left?.slug !== first || right?.slug !== second || !uuid.test(left.id ?? '') ||
        !uuid.test(right.id ?? '') || (pair && (left.id !== pair.ids[0] || right.id !== pair.ids[1]))) return null;
    const [game1, game2] = g1 === g2 ? (g1 === first ? [left, left] : [right, right]) : [left, right];
    return { ids: [game1.id, game2.id] as [string, string], certificate: result.browseLease.certificate,
      expiresAt: result.browseLease.expiresAt,
      ratings: [readPublishedIgdb(game1.publishedIgdb), readPublishedIgdb(game2.publishedIgdb)],
      metadata: [game1.publishedMetadata as unknown, game2.publishedMetadata as unknown] };
  } catch {
    return null;
  }
}

export function usesEdgePreparedBrowse(state: SearchGamesState) {
  if (verifiedVercelHome()) return false;
  if (hasDiscoveryScope(state)) return !state.discoveryError && !discoveryScopeError(state) && usesIndexedCatalogue();
  // Price labels and eligibility must come from the same authoritative read.
  // Legacy contentless FTS postings may retain a superseded price token.
  if (state.monetization !== 'All') return false;
  if (hasLookupFilters(state)) return usesIndexedCatalogue() && state.sort === 'relevance' &&
    (!state.query || Array.from(state.query.trim()).length >= 3) && state.query.length <= 100 &&
    state.platform !== 'Android' && state.platform !== 'iOS';
  return process.env.VERDICT_EDGE_BROWSE_ENABLED === "true" &&
    !state.query && !state.genre && !state.year &&
    state.platform === "All" && state.monetization === "All" &&
    (initialSorts.has(state.sort) || rollingSorts.has(state.sort) ||
      state.sort === 'upcoming' && process.env.VERDICT_EDGE_UPCOMING_FALLBACK_ENABLED === 'true');
}

function hasLookupFilters(state: SearchGamesState) {
  return hasDiscoveryScope(state) || Boolean(state.query || state.genre || state.year || state.platform !== 'All' || state.monetization !== 'All');
}

export async function readVerdictRanks(platform: string, page: number, size: number) {
  const config = configuration();
  if (!usesIndexedCatalogue() || !config || !Number.isInteger(size) || size < 1 || size > 40 || !Number.isSafeInteger(page) || page < 1)
    throw new Error('Ranking unavailable');
  const read = createVerdictRankingClient(config.origin, config.key);
  const items: (PublishedBrowseIdentity & { rank: number })[] = [];
  let total = -1, expiresAt = Infinity, generation = '', certificate = '';
  const offset = (page - 1) * size;
  const first = Math.min(13, 1 + Math.floor(offset / 20));
  for (let n = first; n <= 13 && n <= Math.ceil((offset + size) / 20); n++) {
    const reply = await read(platform, n);
    if (reply.status !== 200 || !reply.browseLease || (generation &&
        (generation !== reply.generation || certificate !== reply.browseLease.certificate)))
      throw new Error('Ranking lease unavailable');
    generation = reply.generation;
    certificate = reply.browseLease.certificate;
    expiresAt = Math.min(expiresAt, reply.browseLease.expiresAt);
    const decoded = JSON.parse(new TextDecoder().decode(reply.body));
    const data = decoded?.data;
    if (decoded?.success !== true || data?.page !== n || data.pageSize !== 20 || data.totalIsExact !== true ||
        !Number.isSafeInteger(data.total) || data.total < 0 || data.total > 250 || (total !== -1 && total !== data.total) ||
        !Array.isArray(data.items) || data.items.length !== Math.max(0, Math.min(20, data.total - (n - 1) * 20)))
      throw new Error('Invalid ranking page');
    total = data.total;
    if ((page - 1) * size >= total) break;
    for (const item of data.items) {
      if (!uuid.test(item.id) || !slug.test(item.slug) || !Number.isSafeInteger(item.rank) ||
          item.rank <= (items.at(-1)?.rank ?? (n - 1) * 20) || item.rank > 250 ||
          items.some(row => row.id === item.id || row.slug === item.slug)) throw new Error('Invalid ranking identity');
      const publishedIgdb = readPublishedIgdb(item.publishedIgdb);
      const publishedCover = readPublishedSteamCover(item.publishedCover);
      items.push({ id: item.id, slug: item.slug, rank: item.rank,
        ...(publishedIgdb && { publishedIgdb }), ...(publishedCover && { publishedCover }) });
    }
    if (n * 20 >= total) break;
  }
  return { total, expiresAt, items: items.slice(offset % 20, offset % 20 + size) };
}

export async function readEdgePreparedBrowse(state: SearchGamesState): Promise<(PaginatedResponse<PublishedBrowseIdentity> & { expiresAt: number }) | null> {
  if (!usesEdgePreparedBrowse(state)) return null;
  try {
    const configured = configuration();
    if (!configured) return null;
    const read = createHybridCatalogueClient(configured.origin, configured.key, null);
    const response = await read(state);
    if (response.status !== 200 || ((hasLookupFilters(state) || rollingSorts.has(state.sort) || state.sort === 'upcoming') && !response.browseLease)) return null;
    // The earlier deployment can continue through its original deadline during
    // the transition. A rolling generation supplies a validated server lease.
    const expiresAt = response.browseLease?.expiresAt ?? Date.parse(process.env.VERDICT_EDGE_BROWSE_EXPIRES_AT ?? '');
    if (!(expiresAt > Date.now())) return null;
    const decoded = JSON.parse(new TextDecoder().decode(response.body));
    const data = decoded?.data;
    const discovery = hasDiscoveryScope(state);
    if (decoded?.success !== true || data?.page !== state.page || data?.pageSize !== 25 ||
      !Number.isSafeInteger(data.total) || data.total < 0 || !Array.isArray(data.items) ||
      typeof data.totalIsExact !== "boolean" || typeof data.hasMore !== "boolean") return null;
    const offset = (state.page - 1) * data.pageSize;
    const next = data.nextCursor;
    const validPagination = discovery ? data.totalIsExact === false && data.total === data.items.length &&
      data.items.length <= data.pageSize && (data.hasMore
        ? typeof next === 'string' && DISCOVERY_CURSOR.test(next) && next.startsWith(response.generation + '.') &&
          Number.isSafeInteger(Number(next.split('.')[1])) &&
          Number(next.split('.')[1]) > Number(state.after?.split('.')[1] ?? 0)
        : next === undefined)
      : next === undefined && data.items.length === Math.max(0, Math.min(data.pageSize, data.total - offset)) &&
        data.hasMore === (offset + data.items.length < data.total);
    if (!validPagination ||
      !data.items.every((item: PublishedBrowseIdentity) => item && typeof item.id === 'string' && uuid.test(item.id) &&
        typeof item.slug === 'string' && slug.test(item.slug))) return null;
    const items: PublishedBrowseIdentity[] = data.items.map(({ id, slug, publishedIgdb, publishedCover }: PublishedBrowseIdentity) => {
      const evidence = readPublishedIgdb(publishedIgdb);
      const cover = response.browseLease && readPublishedSteamCover(publishedCover);
      return { id, slug, ...(evidence && { publishedIgdb: evidence }), ...(cover && { publishedCover: cover }) };
    });
    if (new Set(items.map(({ id }) => id)).size !== items.length) return null;
    return { items, expiresAt, page: data.page, pageSize: data.pageSize, total: data.total,
      hasMore: data.hasMore, totalIsExact: data.totalIsExact, ...(next && { nextCursor: next }),
      ...(typeof data.notice === "string" && { notice: data.notice }) };
  } catch {
    return null;
  }
}
