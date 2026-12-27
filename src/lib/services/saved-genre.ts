import { REVIEWED_CARD_COLUMNS_WITH_DESC } from '../db/columns';
import { mapGameRowAt } from '../db/mappers';
import { getPublicSupabase } from '../supabase/public';
import type { GameRow } from '../supabase/types';
import { EXPLORE_GENRES, EXPLORE_MAX_PAGE, EXPLORE_PLATFORMS } from '../utils/explore-filters';
import { isPublicSafeGame } from '../utils/publicSafety';
import { hasUnavailableStatus } from '../utils/release-status';
import { SEARCH_GENRE_OPTIONS } from '../utils/search-genres.mjs';
import { savedBrowseIndex } from './public-discovery';

// Browse has its own order and cursor size. Use only the verified identity
// list and its postings, then apply Explore pagination and exact platform.
export async function savedGenrePage(genre: string, platform: string, page: number, size: number) {
  if (process.env.VERDICT_SUPABASE_DISCOVERY !== '1' || !Object.values(EXPLORE_GENRES).includes(genre) ||
      (platform && !EXPLORE_PLATFORMS.has(platform)) || !Number.isInteger(page) || page < 1 ||
      page > EXPLORE_MAX_PAGE || (size !== 20 && size !== 40)) return null;

  const index = await savedBrowseIndex();
  const platforms = platform === 'Xbox Series X|S' ? [platform, 'Xbox Series S/X'] : [platform];
  const aliases = platforms.map(value => value.toLowerCase());
  const key = genre.toLowerCase();
  const allowTag = SEARCH_GENRE_OPTIONS.some(value => value === genre);
  const start = (page - 1) * size;
  const selected: { id: string; slug: string }[] = [];
  let total = 0;
  for (const offset of index.browse) {
    const row = index.rows[offset];
    const posts: (string | number)[][] = row.postings;
    if (!posts.some(([kind,value]) => kind === 'genre' && value === key)) continue;
    if (platform && !posts.some(([kind,value]) => kind === 'platform' && aliases.includes(String(value)))) continue;
    if (total >= start && selected.length < size) selected.push({ id: row.id, slug: row.slug });
    total++;
  }
  if (!selected.length || new Set(selected.map(row => row.id)).size !== selected.length) return null;

  // One RLS-protected read, no second ranking. Never return a partial or
  // changed page, or cache this alternate order as successful ranked data.
  const { data, error } = await getPublicSupabase().from('games')
    .select(REVIEWED_CARD_COLUMNS_WITH_DESC + ',is_adult,explore_primary_safe')
    .in('id', selected.map(row => row.id)).limit(size).abortSignal(AbortSignal.timeout(1500));
  if (error || !data || data.length !== selected.length) return null;
  const rows = new Map((data as unknown as (GameRow & { explore_primary_safe: boolean | null })[]).map(row => [row.id, row]));
  const items = [];
  const now = Date.now();
  for (const identity of selected) {
    const row = rows.get(identity.id);
    if (!row || row.slug !== identity.slug || row.explore_primary_safe !== true ||
        !isPublicSafeGame(row) || hasUnavailableStatus(row) ||
        (!row.genres?.includes(genre) && !(allowTag && row.tags?.includes(genre))) ||
        (platform && !platforms.some(name => row.platforms?.includes(name)))) return null;
    items.push(mapGameRowAt(row, now));
  }
  return { items, total, pageSize: size, hasMore: start + size < total };
}
