-- Run read-only. Replace $1 with the exclusive UUID checkpoint.
-- Start with 00000000-0000-0000-0000-000000000000.
-- Checkpoint the final UUID only after recording every result for the batch.
WITH batch AS MATERIALIZED (
  SELECT id, slug, title, developer, steam_app_id, release_date, release_status,
    COALESCE(is_adult, false) AS is_adult, is_provisional, manual_score::double precision,
    steam_positive_count, steam_total_count, review_count, igdb_rating::double precision, rawg_metacritic::double precision,
    score, verdict_score, user_score, community_score, critic_score, confidence::double precision, score_source,
    updated_at::text AS source_revision
  FROM public.games
  WHERE id > $1::uuid AND is_adult IS NOT TRUE
    AND steam_total_count > 0 AND review_count > 0
    AND steam_positive_count BETWEEN 0 AND LEAST(review_count, steam_total_count)
    AND review_count <> steam_total_count
  ORDER BY id
  LIMIT 12
)
SELECT batch.*, (SELECT count(*)::int FROM public.games AS g WHERE g.steam_app_id = batch.steam_app_id) AS app_owner_count
FROM batch
ORDER BY id;
