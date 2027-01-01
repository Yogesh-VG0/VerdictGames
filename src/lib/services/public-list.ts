import { withdrawnCatalogueFallback } from '@/lib/catalogue-withdrawal-fallback';
import { cache } from 'react';
import { unstable_cache } from 'next/cache';
import { getPublicSupabase } from '@/lib/supabase/public';
import { mapGameRow, mapListRow } from '@/lib/db/mappers';
import { CURATED_GAME_COLUMNS } from '@/lib/services/lists';
import { collectionDescription, editorialListTitle, isAnnualEditorialList, passesCuratedListSelection } from '@/lib/utils/curatedLists';
import { readAnnualListEvidence } from '@/lib/services/annual-list-evidence';
import { dedupePublicCanonicalRows } from '@/lib/utils/publicCanonical';
import { isPublicSafeGame } from '@/lib/utils/publicSafety';
import { hasUsableCardImage } from '@/lib/utils/mediaReadiness';
import { collectSitemapRows } from '@/lib/seo/sitemap';
import type { GameRow, ListRow } from '@/lib/supabase/types';
import type { Database } from '@/lib/supabase/types';
import type { SupabaseClient } from '@supabase/supabase-js';

const PUBLIC_DATABASE_READ_TIMEOUT_MS = 10_000;

async function readListDetail(db: Pick<SupabaseClient<Database>, 'from'>, slug: string, ownerId?: string) {
  if (!/^[a-z0-9_-]{1,150}$/i.test(slug)) return null;
  // RLS applies at each relationship. A count alongside the bounded embed
  // distinguishes a genuinely short collection from a truncated response.
  const embed = Boolean(ownerId) && process.env.VERDICT_PRIVATE_LIST_EMBED === "1";
  const columns = embed
    ? `*,membership:list_items(count),entries:list_items(id,position,game_id,game:games(${CURATED_GAME_COLUMNS}))`
    : '*';
  let query = db.from('lists').select(columns).eq('slug', slug);
  if (embed) query = query.limit(40, { referencedTable: 'entries' });
  query = ownerId ? query.eq('owner_id', ownerId) : query.eq('is_public', true);
  const { data, error } = await query
    .abortSignal(AbortSignal.timeout(PUBLIC_DATABASE_READ_TIMEOUT_MS)).maybeSingle();
  if (error) throw error;
  if (!data) return null;
  type Entry = { id: string; game_id: string; position: number; game: GameRow | null };
  const list = data as unknown as ListRow & { membership?: {count: number}[]; entries?: Entry[] };
  if (ownerId && (list.owner_id !== ownerId || list.slug !== slug)) return null;
  const { entries, membership } = list;
  const compare = (a: Pick<Entry, 'id'|'position'>, b: Pick<Entry, 'id'|'position'>) =>
    a.position - b.position || a.id.localeCompare(b.id);
  let ordered: GameRow[];
  if (embed && Array.isArray(entries) && entries.length <= 40 &&
      membership?.length === 1 && membership[0].count === entries.length &&
      entries.every(item => item.game === null || item.game?.id === item.game_id)) {
    ordered = entries.sort(compare).flatMap(({ game }) =>
      game && isPublicSafeGame(game) && hasUsableCardImage(game) ? [game] : []);
  } else {
    const items = await collectSitemapRows(async (after, size) => {
      let query = db.from('list_items').select('id,game_id,position').eq('list_id', list.id).order('id').limit(size);
      if (after) query = query.gt('id', after);
      const { data, error } = await query.abortSignal(AbortSignal.timeout(PUBLIC_DATABASE_READ_TIMEOUT_MS));
      if (error) throw error;
      return data ?? [];
    });
    items.sort(compare);
    const rows: GameRow[] = [];
    for (let offset = 0; offset < items.length; offset += 250) {
      const { data, error } = await db.from('games').select(CURATED_GAME_COLUMNS).in('id', items.slice(offset, offset + 250).map(item => item.game_id))
        .abortSignal(AbortSignal.timeout(PUBLIC_DATABASE_READ_TIMEOUT_MS));
      if (error) throw error;
      rows.push(...(data ?? []) as unknown as GameRow[]);
    }
    const byId = new Map(rows.filter(row => isPublicSafeGame(row) && hasUsableCardImage(row)).map(row => [row.id, row]));
    ordered = items.map(item => byId.get(item.game_id)).filter((row): row is GameRow => !!row);
  }
  const annualEvidence = await readAnnualListEvidence(isAnnualEditorialList(list) ? ordered : []).catch(() => new Map());
  const games = dedupePublicCanonicalRows(ordered.filter(row => !withdrawnCatalogueFallback('/game/' + row.slug) && passesCuratedListSelection(list as ListRow, row, annualEvidence.get(row.id))))
    .map(row => {
      const game = mapGameRow(row);
      const timing = annualEvidence.get(row.id);
      return timing ? { ...game, releaseTiming: timing } : game;
    });
  return mapListRow(list.is_system_managed
    ? { ...list, title: editorialListTitle(list, games.length), description: collectionDescription(list) ?? list.description, cover_image: games[0]?.coverImage || '' } as ListRow
    : list as ListRow, games);
}

// Only public, anonymously readable content may enter this shared cache.
export const loadPublicList = cache(unstable_cache((slug: string) => readListDetail(getPublicSupabase(),slug), ['public-list-v9'], { revalidate: 300, tags:['public-lists'] }));

// Caller-authenticated/RLS reads stay outside all shared caches. The explicit
// owner predicate also prevents a caller from reading another user's list.
export async function ownsList(db: SupabaseClient<Database>, slug: string, ownerId: string) {
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(ownerId) ||
      !/^[a-z0-9_-]{1,150}$/i.test(slug)) return false;
  const {data,error}=await db.from('lists').select('id').eq('slug',slug).eq('owner_id',ownerId)
    .abortSignal(AbortSignal.timeout(PUBLIC_DATABASE_READ_TIMEOUT_MS)).maybeSingle();
  if (error) throw error;
  return Boolean(data?.id);
}

export async function readOwnedList(db: SupabaseClient<Database>, slug: string, ownerId: string) {
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(ownerId)) return null;
  return readListDetail(db,slug,ownerId);
}
