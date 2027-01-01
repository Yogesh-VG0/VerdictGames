import { withdrawnCatalogueFallback } from '@/lib/catalogue-withdrawal-fallback';
import { unstable_cache } from 'next/cache';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getPublicSupabase } from '@/lib/supabase/public';
import type { Database, GameRow, ListRow } from '@/lib/supabase/types';
import type { GameListSummary } from '@/lib/types';
import { collectionDescription, collectionPosition, editorialListTitle, isAnnualEditorialList, passesCuratedListSelection, retiredCollection } from '@/lib/utils/curatedLists';
import { ANNUAL_LIST_TARGET } from '@/lib/utils/editorial-eligibility.mjs';
import { readAnnualListEvidence } from '@/lib/services/annual-list-evidence';
import { dedupePublicCanonicalRows } from '@/lib/utils/publicCanonical';
import { isPublicSafeGame } from '@/lib/utils/publicSafety';
import { coalesceCatalogueRead } from '@/lib/db/cached-catalogue';
import { hasUsableCardImage } from '@/lib/utils/mediaReadiness';
import { cardPortraits } from '@/lib/utils/artwork';
import { GAME_CARD_COLUMNS_WITH_DESC } from '@/lib/db/columns';

export const LIST_PAGE_SIZE = 24;
export interface ListSummaries { items: GameListSummary[]; hasNext: boolean; page: number }
export const CURATED_GAME_COLUMNS = GAME_CARD_COLUMNS_WITH_DESC + ',hltb_main,rawg_id,igdb_id,franchise';

// Lead with real posters. Wide screenshots need padding to fit the frame.
function previewRows(rows: GameRow[]) {
  const portrait = (row: GameRow) => Boolean(cardPortraits(row.cover_image).image);
  const usable = rows.filter(row => row.cover_image);
  return [...usable.filter(portrait), ...usable.filter(row => !portrait(row))];
}

export interface ManagedOverview {
  generation: string;
  fingerprint: string;
  expires: number;
  result: ListSummaries;
}

interface Preparation {
  generation: string;
  snapshot?: ManagedOverview;
  capture?: (fingerprint: string) => void;
}

export async function readListSummaries(client: Pick<SupabaseClient<Database>, 'from'>, page: number, ownerId?: string, privateScope = false, kind = 'all',
  visibleGame?: (game: GameRow) => boolean, preparation?: Preparation): Promise<ListSummaries> {
  let query = client.from('lists').select('id,slug,title,description,preview_text,cover_image,curated_by,created_at,tags,owner_id,is_public,is_system_managed,last_seeded_at');
  if (!privateScope) query = query.eq('is_public', true);
  if (ownerId) query = query.eq('owner_id', ownerId);
  if (kind !== 'all') query = query.eq('is_system_managed', kind === 'editorial');
  const { data, error } = await query.order('is_system_managed', { ascending: false }).order('created_at', { ascending: false }).order('id')
    .range((page - 1) * LIST_PAGE_SIZE, page * LIST_PAGE_SIZE).abortSignal(AbortSignal.timeout(5000));
  if (error) throw error;
  const lists = (data || []).slice(0, LIST_PAGE_SIZE)
    .filter(list => privateScope || !list.is_system_managed || list.owner_id || !retiredCollection(list.slug))
    .sort((a, b) => collectionPosition(a) - collectionPosition(b));
  if (!lists.length) return { items: [], hasNext: false, page };
  const items: { list_id: string; game_id: string; position: number }[] = [];
  for (let offset = 0; ; offset += 1000) {
    const result = await client.from('list_items').select('list_id,game_id,position')
      .in('list_id', lists.map(list => list.id)).order('position').order('id')
      .range(offset, offset + 999).abortSignal(AbortSignal.timeout(5000));
    if (result.error) throw result.error;
    items.push(...(result.data || []));
    if (!result.data || result.data.length < 1000) break;
    if (offset >= 9000) throw new Error('List membership exceeds supported read budget');
  }
  // Only unowned editorial collections can reuse a projection. Re-read
  // membership and visibility under RLS even when a snapshot is available.
  if (preparation && visibleGame && !privateScope && !ownerId && page === 1 &&
      (kind === 'editorial' || kind === 'all') &&
      lists.every(row => row.is_public && row.is_system_managed && row.owner_id == null)) {
    const input = JSON.stringify([lists, items, (data?.length || 0) > LIST_PAGE_SIZE]);
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
    const fingerprint = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2,'0')).join('');
    preparation.capture?.(fingerprint);
    const cached = preparation.snapshot;
    if (cached && cached.generation === preparation.generation && cached.expires > Date.now() &&
        cached.fingerprint === fingerprint) return cached.result;
  }
  const gameIds = [...new Set((items || []).map(item => item.game_id))];
  const games = new Map<string, GameRow>();
  for (let index = 0; index < gameIds.length; index += 200) {
    const results=await Promise.all([index,index+100].filter(start=>start<gameIds.length).map(start=>
      client.from('games').select(CURATED_GAME_COLUMNS).in('id',gameIds.slice(start,start+100)).abortSignal(AbortSignal.timeout(5000))));
    for(const result of results) {
      if (result.error) throw result.error;
      for (const row of (result.data ?? []) as unknown as GameRow[]) {
        if ((!visibleGame || visibleGame(row)) && isPublicSafeGame(row) && !withdrawnCatalogueFallback('/game/' + row.slug) && hasUsableCardImage(row)) games.set(row.id, row);
      }
    }
  }
  const annualListIds = new Set(lists.filter(isAnnualEditorialList).map(list => list.id));
  const annualRows = items.filter(item => annualListIds.has(item.list_id)).flatMap(item => games.get(item.game_id) ?? []);
  const annualEvidence = await readAnnualListEvidence(annualRows).catch(() => new Map());
  return { page, hasNext: (data?.length || 0) > LIST_PAGE_SIZE, items: lists.flatMap(list => {
    const rows = (items || []).filter(item => item.list_id === list.id).map(item => games.get(item.game_id))
      .filter((row): row is GameRow => Boolean(row && passesCuratedListSelection(list as ListRow, row, annualListIds.has(list.id) ? annualEvidence.get(row.id) : undefined)));
    const visible = dedupePublicCanonicalRows(rows);
    if (!privateScope && list.is_system_managed && !list.owner_id && visible.length === 0) return [];
    if (!privateScope && annualListIds.has(list.id) && visible.length < ANNUAL_LIST_TARGET) return [];
    return [{
      id: list.id, slug: list.slug, title: editorialListTitle(list, visible.length), description: collectionDescription(list) ?? (list.preview_text || list.description),
      coverImage: list.is_system_managed ? visible[0]?.cover_image || '' : list.cover_image || '', gameCount: visible.length,
      games: previewRows(visible).slice(0, 6).map(row => ({ id: row.id, slug: row.slug, title: row.title, coverImage: row.cover_image })),
      curatedBy: list.curated_by, createdAt: list.created_at, tags: list.tags || [], ownerId: list.owner_id || undefined,
      isPublic: list.is_public, isSystemManaged: list.is_system_managed,
    }];
  }) };
}

// Share pending work only for the fixed, anonymous overview. Personalized reads
// use readListSummaries directly and never enter either shared cache.
const readPublicOverview = coalesceCatalogueRead(() => readListSummaries(getPublicSupabase(), 1));
const readCachedPublicListSummaries = unstable_cache((page: number, ownerId: string | null, kind: string) =>
  page === 1 && !ownerId && kind === 'all'
    ? readPublicOverview()
    : readListSummaries(getPublicSupabase(), page, ownerId ?? undefined, false, kind),
['public-list-summaries-v10'], { revalidate: 300, tags: ['public-lists'] });

// Normalize defaults before building the key: SSR(1) and API(1,undefined,'all')
// must not create independent entries and duplicate catalogue refreshes.
export function loadPublicListSummaries(page = 1, ownerId?: string, kind = 'all'): Promise<ListSummaries> {
  return readCachedPublicListSummaries(page, ownerId ?? null, kind);
}


// Build at publication time with the same reviewed game identities used by
// the signed panels. Never include a community or account-owned list.
export async function prepareManagedOverview(client: SupabaseClient<Database>, generation: string,
  inventory: ReadonlyMap<string,string>, expiresAt: number): Promise<ManagedOverview | undefined> {
  const now = Date.now();
  if (!/^[a-f0-9]{64}$/.test(generation) || !inventory.size || !Number.isSafeInteger(expiresAt) || expiresAt <= now)
    throw new Error('Invalid managed list generation');
  let fingerprint = '';
  const result = await readListSummaries(client, 1, undefined, false, 'editorial',
    row => inventory.has(row.id) && inventory.get(row.id) === row.slug,
    { generation, capture: value => { fingerprint = value; } });
  if (!fingerprint) return;
  // Date-based eligibility changes at UTC midnight even without a source edit.
  const expires = Math.min(expiresAt, now + 86400000 - now % 86400000);
  if (expires <= Date.now()) throw new Error('Expired editorial projection');
  return { generation, fingerprint, expires, result };
}
