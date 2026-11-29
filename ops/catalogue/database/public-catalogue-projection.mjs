import { isPublicContentAllowed } from "../../../src/lib/utils/public-safety.mjs";

// The recovery archive uses a pinned column inventory and digest.
export const publicGameColumns = "id slug title subtitle cover_image header_image screenshots platforms genres tags developer publisher release_date description score verdict_label verdict_summary pros cons monetization performance_notes monetization_notes steam_url play_store_url review_count user_score featured trending rawg_id steam_app_id igdb_id igdb_url igdb_rating rawg_metacritic rawg_rating score_source is_free price_current price_currency price_lowest price_deal_url current_players peak_players_24h players_updated_at momentum critic_score community_score critic_source_count confidence verdict_score is_provisional release_status franchise steam_total_count media_source created_at updated_at explore_primary_safe is_adult".split(" ");

// These fields already dirty the current game checkpoint and affect the
// public release status, curated badge ordering or score presentation.
export const currentPublicGameColumns = [...publicGameColumns,
  "explore_early_access", "is_featured_manual", "is_trending_manual", "steam_rating_label",
  "trailer_url", "trailer_thumbnail", "wikipedia_url", "wikipedia_excerpt", "website_url",
  "metacritic_url", "reddit_url", "enrichment_sources", "hltb_main", "hltb_extras", "hltb_completionist"];

function projectAllowedGame(row, columns) {
  if (row.is_adult === true || !row.title || !/^[a-z0-9-]{1,100}$/i.test(row.slug) ||
    !isPublicContentAllowed(row)) return null;
  return Object.fromEntries(columns.filter(column => column !== "is_adult").map(column => [column, row[column]]));
}

export const projectPublicGame = row => projectAllowedGame(row, publicGameColumns);
export const projectCurrentPublicGame = row => projectAllowedGame(row, currentPublicGameColumns);
