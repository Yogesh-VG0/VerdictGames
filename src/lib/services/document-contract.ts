import type { GameRow } from '../supabase/types';

// Shared by the public document loader and offline build qualification.
export const GAME_DETAIL_COLUMNS = [
  'id',
  'rawg_id',
  'igdb_id',
  'slug',
  'title',
  'subtitle',
  'cover_image',
  'header_image',
  'screenshots',
  'platforms',
  'genres',
  'tags',
  'developer',
  'publisher',
  'release_date',
  'release_status',
  'is_provisional',
  'is_adult',
  'description',
  'igdb_summary',
  'wikipedia_excerpt',
  'score',
  'verdict_label',
  'verdict_score',
  'confidence',
  'community_score',
  'critic_score',
  'rawg_metacritic',
  'rawg_rating',
  'steam_total_count',
  'review_count',
  'user_score',
  'pros',
  'cons',
  'monetization',
  'monetization_notes',
  'performance_notes',
  'steam_url',
  'play_store_url',
  'steam_app_id',
  'featured',
  'trending',
  'price_current',
  'price_currency',
  'price_lowest',
  'price_deal_url',
  'is_free',
  'current_players',
  'peak_players_24h',
  'players_updated_at',
  'momentum',
  'trailer_url',
  'trailer_thumbnail',
  'igdb_rating',
  'igdb_url',
  'wikipedia_url',
  'metacritic_url',
  'website_url',
  'reddit_url',
  'steam_rating_label',
  'score_source',
  'last_enriched_at',
  'enrichment_sources',
  'hltb_main',
  'hltb_extras',
  'hltb_completionist',
  'franchise',
  'is_featured_manual',
  'is_trending_manual',
] as const satisfies readonly (keyof GameRow)[];

// The public reviews request carries current Steam observations. Static
// documents only need to know whether to reserve space for a reading.
// Keep raw API records and their separate freshness policy unchanged.
export const GAME_BUILD_COLUMNS = [
  ...GAME_DETAIL_COLUMNS.filter(
    (column) =>
      !['current_players', 'players_updated_at', 'peak_players_24h', 'momentum'].includes(column),
  ),
  'has_player_sample',
] as const;

// Only reviewed single-owner identities may trigger a provider read. Neither
// request arguments nor catalogue-wide listings can expand this cache.
const reviewed = new Map<number, [string, string]>([
  [933110, ['7ccd3c11-2d98-482d-a313-09827119f2fc', 'age-of-empires-iii-definitive-edition']],
  [413410, ['0170998d-c00e-46a5-92f3-351462704b4b', 'danganronpa-trigger-happy-havoc']],
  [593280, ['022627ee-3c77-4978-8860-cfc5774495b4', 'cat-quest']],
  [1809540, ['00c6664f-1ae1-4261-809c-6f775a10bd93', 'nine-sols']],
  [6020, ['0464b8b4-304b-4534-80e2-b2c40d535d54', 'star-wars-jedi-knight-jedi-academy']],
  [6510, ['00f3ba70-4ae5-4794-9c4b-b19ac9efe08f', 'lost-planet-extreme-condition']],
  [241930, ['01fef245-3fbc-4c32-a9e7-dbeaf7feb6f4', 'middle-earth-shadow-of-mordor']],
  [355050, ['0219a164-63eb-4192-b733-577840df3f35', 'sky-force-anniversary']],
  [582160, ['00d22195-eb2e-4449-b3ab-9d5a5f15304b', 'assassins-creed-origins']],
  [600090, ['0072d618-6610-491f-9a75-85ee9ee6c174', 'the-coma-recut']],
  [1097150, ['01eec4e0-f16c-4e0c-bc84-0d98702d1a0a', 'fall-guys-ultimate-knockout']],
  [1384160, ['00275937-b1da-4905-8c03-7546b289f68e', 'guilty-gear-strive']],
  [1716740, ['003aef55-31d9-4e54-a661-b765ca9b31dc', 'starfield']],
  [3354750, ['01d9f3ae-1628-4a88-9b63-5f9d0d9586bc', 'skate']],
]);

export function reviewedPurchaserApp(appId: number) {
  return reviewed.has(appId);
}

export function matchesPurchaserOwner(appId: number, id: string, slug: string) {
  const owner = reviewed.get(appId);
  return owner !== undefined && owner[0] === id && owner[1] === slug;
}

// Conservatively keep all three components of each binding on the live path,
// even if a later source generation disagrees about one component.
const ownerIds = new Set([...reviewed.values()].map(([id]) => id));
const ownerSlugs = new Set([...reviewed.values()].map(([, slug]) => slug));
export function needsLivePurchaserPath(row: { id: string; slug: string; steam_app_id: number | null }) {
  return (
    ownerIds.has(row.id) ||
    ownerSlugs.has(row.slug) ||
    (row.steam_app_id != null && reviewed.has(row.steam_app_id))
  );
}
