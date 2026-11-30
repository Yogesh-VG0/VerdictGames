# Database table and column reference

[Technical reference](../../DOCUMENTATION.md) · [Database behavior and migration sequence](database-behavior.md)

This app schema was extracted after a clean loopback PostgreSQL 18 replay of all 55 committed migrations with minimal stand-ins for Supabase-managed Auth and Storage. It represents a36149bc. The replay records schema and constraints. Hosted installation, access and flags require separate evidence.

## Table index

- [catalogue_source.checkpoint](#catalogue_sourcecheckpoint)
- [catalogue_source.outbox](#catalogue_sourceoutbox)
- [catalogue_source.sitemap_members](#catalogue_sourcesitemap_members)
- [public.admin_audit_log](#publicadmin_audit_log)
- [public.api_provider_budgets](#publicapi_provider_budgets)
- [public.api_provider_usage](#publicapi_provider_usage)
- [public.api_rate_limits](#publicapi_rate_limits)
- [public.editorial_reviews](#publiceditorial_reviews)
- [public.explore_input_state](#publicexplore_input_state)
- [public.explore_inputs](#publicexplore_inputs)
- [public.follows](#publicfollows)
- [public.game_sources](#publicgame_sources)
- [public.games](#publicgames)
- [public.gx_cache](#publicgx_cache)
- [public.gx_calendar_month_snapshots](#publicgx_calendar_month_snapshots)
- [public.ingest_runs](#publicingest_runs)
- [public.list_items](#publiclist_items)
- [public.lists](#publiclists)
- [public.maintenance_item_due_state](#publicmaintenance_item_due_state)
- [public.mobile_store_listings](#publicmobile_store_listings)
- [public.player_snapshots](#publicplayer_snapshots)
- [public.profiles](#publicprofiles)
- [public.review_comments](#publicreview_comments)
- [public.review_votes](#publicreview_votes)
- [public.reviews](#publicreviews)
- [public.scheduler_runs](#publicscheduler_runs)
- [public.steam_review_refresh_state](#publicsteam_review_refresh_state)
- [public.steam_reviews](#publicsteam_reviews)
- [public.user_games](#publicuser_games)

## catalogue_source.checkpoint

Source authority and revision watermark. Publication readers bind their evidence to this authority.

RLS is disabled in the migration replay. See the [policy matrix](database-behavior.md#row-level-policies).

| Column | PostgreSQL type | Nullability | Default or generated expression |
| --- | --- | --- | --- |
| `singleton` | `boolean` | Required | — |
| `revision` | `bigint` | Required | `0` |
| `sitemap_revision` | `bigint` | Required | `0` |
| `withdrawal_revision` | `bigint` | Required | `0` |

### checkpoint constraints

- `checkpoint_check` `CHECK (revision >= sitemap_revision AND sitemap_revision >= withdrawal_revision AND withdrawal_revision >= 0)`
- `checkpoint_pkey` `PRIMARY KEY (singleton)`
- `checkpoint_revision_not_null` `NOT NULL revision`
- `checkpoint_singleton_check` `CHECK (singleton)`
- `checkpoint_singleton_not_null` `NOT NULL singleton`
- `checkpoint_sitemap_revision_not_null` `NOT NULL sitemap_revision`
- `checkpoint_withdrawal_revision_not_null` `NOT NULL withdrawal_revision`

### checkpoint indexes

- `CREATE UNIQUE INDEX checkpoint_pkey ON catalogue_source.checkpoint USING btree (singleton)`

## catalogue_source.outbox

Key-only catalogue change evidence ordered by source revision.

RLS is disabled in the migration replay. See the [policy matrix](database-behavior.md#row-level-policies).

| Column | PostgreSQL type | Nullability | Default or generated expression |
| --- | --- | --- | --- |
| `revision` | `bigint` | Required | — |
| `dataset` | `text` | Required | — |
| `entity_id` | `uuid` | Required | — |
| `previous_entity_id` | `uuid` | Nullable | — |
| `previous_slug` | `text` | Nullable | — |
| `canonical_slug` | `text` | Nullable | — |
| `operation` | `text` | Required | — |
| `sitemap_changed` | `boolean` | Required | — |
| `requires_withdrawal_check` | `boolean` | Required | — |

### outbox constraints

- `outbox_dataset_not_null` `NOT NULL dataset`
- `outbox_entity_id_not_null` `NOT NULL entity_id`
- `outbox_operation_check` `CHECK (operation = ANY (ARRAY['INSERT'::text, 'UPDATE'::text, 'DELETE'::text]))`
- `outbox_operation_not_null` `NOT NULL operation`
- `outbox_pkey` `PRIMARY KEY (revision)`
- `outbox_requires_withdrawal_check_not_null` `NOT NULL requires_withdrawal_check`
- `outbox_revision_not_null` `NOT NULL revision`
- `outbox_sitemap_changed_not_null` `NOT NULL sitemap_changed`

### outbox indexes

- `CREATE INDEX catalogue_sitemap_changes ON catalogue_source.outbox USING btree (revision) WHERE sitemap_changed`
- `CREATE UNIQUE INDEX outbox_pkey ON catalogue_source.outbox USING btree (revision)`

## catalogue_source.sitemap_members

Canonical path membership and update evidence for the staged durable sitemap.

RLS is disabled in the migration replay. See the [policy matrix](database-behavior.md#row-level-policies).

| Column | PostgreSQL type | Nullability | Default or generated expression |
| --- | --- | --- | --- |
| `dataset` | `text` | Required | — |
| `entity_id` | `uuid` | Required | — |
| `paths` | `text[]` | Required | — |

### sitemap_members constraints

- `sitemap_members_dataset_check` `CHECK (dataset = ANY (ARRAY['games'::text, 'lists'::text, 'profiles'::text]))`
- `sitemap_members_dataset_not_null` `NOT NULL dataset`
- `sitemap_members_entity_id_not_null` `NOT NULL entity_id`
- `sitemap_members_paths_check` `CHECK (cardinality(paths) >= 1 AND cardinality(paths) <= 2)`
- `sitemap_members_paths_not_null` `NOT NULL paths`
- `sitemap_members_pkey` `PRIMARY KEY (dataset, entity_id)`

### sitemap_members indexes

- `CREATE UNIQUE INDEX sitemap_members_pkey ON catalogue_source.sitemap_members USING btree (dataset, entity_id)`

## public.admin_audit_log

Administrative game and content activity receipts.

RLS is enabled in the migration replay. See the [policy matrix](database-behavior.md#row-level-policies).

| Column | PostgreSQL type | Nullability | Default or generated expression |
| --- | --- | --- | --- |
| `id` | `uuid` | Required | `gen_random_uuid()` |
| `entity_type` | `text` | Required | — |
| `entity_id` | `text` | Required | — |
| `action` | `text` | Required | — |
| `field_changes` | `jsonb` | Nullable | `'{}'::jsonb` |
| `edited_by` | `text` | Nullable | — |
| `edited_at` | `timestamp with time zone` | Nullable | `now()` |
| `reason` | `text` | Nullable | — |

### admin_audit_log constraints

- `admin_audit_log_action_not_null` `NOT NULL action`
- `admin_audit_log_entity_id_not_null` `NOT NULL entity_id`
- `admin_audit_log_entity_type_not_null` `NOT NULL entity_type`
- `admin_audit_log_id_not_null` `NOT NULL id`
- `admin_audit_log_pkey` `PRIMARY KEY (id)`

### admin_audit_log indexes

- `CREATE UNIQUE INDEX admin_audit_log_pkey ON public.admin_audit_log USING btree (id)`
- `CREATE INDEX idx_audit_log_edited_at ON public.admin_audit_log USING btree (edited_at DESC)`
- `CREATE INDEX idx_audit_log_entity ON public.admin_audit_log USING btree (entity_type, entity_id)`

## public.api_provider_budgets

Per-provider window limits and reserved usage for bounded provider requests.

RLS is enabled in the migration replay. See the [policy matrix](database-behavior.md#row-level-policies).

| Column | PostgreSQL type | Nullability | Default or generated expression |
| --- | --- | --- | --- |
| `id` | `uuid` | Required | `gen_random_uuid()` |
| `provider` | `text` | Required | — |
| `daily_limit` | `integer` | Nullable | — |
| `hourly_limit` | `integer` | Nullable | — |
| `monthly_limit` | `integer` | Nullable | — |
| `cost_per_request` | `numeric(10,6)` | Nullable | — |
| `is_enabled` | `boolean` | Nullable | `true` |
| `notes` | `text` | Nullable | — |
| `updated_at` | `timestamp with time zone` | Nullable | `now()` |

### api_provider_budgets constraints

- `api_provider_budgets_id_not_null` `NOT NULL id`
- `api_provider_budgets_pkey` `PRIMARY KEY (id)`
- `api_provider_budgets_provider_key` `UNIQUE (provider)`
- `api_provider_budgets_provider_not_null` `NOT NULL provider`

### api_provider_budgets indexes

- `CREATE UNIQUE INDEX api_provider_budgets_pkey ON public.api_provider_budgets USING btree (id)`
- `CREATE UNIQUE INDEX api_provider_budgets_provider_key ON public.api_provider_budgets USING btree (provider)`

## public.api_provider_usage

Provider outcomes aggregated by window, operation and status.

RLS is enabled in the migration replay. See the [policy matrix](database-behavior.md#row-level-policies).

| Column | PostgreSQL type | Nullability | Default or generated expression |
| --- | --- | --- | --- |
| `id` | `uuid` | Required | `gen_random_uuid()` |
| `provider` | `text` | Required | — |
| `endpoint` | `text` | Required | — |
| `request_count` | `integer` | Nullable | `1` |
| `success_count` | `integer` | Nullable | `0` |
| `error_count` | `integer` | Nullable | `0` |
| `total_latency_ms` | `integer` | Nullable | `0` |
| `hour_bucket` | `timestamp with time zone` | Required | — |
| `created_at` | `timestamp with time zone` | Nullable | `now()` |

### api_provider_usage constraints

- `api_provider_usage_endpoint_not_null` `NOT NULL endpoint`
- `api_provider_usage_hour_bucket_not_null` `NOT NULL hour_bucket`
- `api_provider_usage_id_not_null` `NOT NULL id`
- `api_provider_usage_pkey` `PRIMARY KEY (id)`
- `api_provider_usage_provider_not_null` `NOT NULL provider`

### api_provider_usage indexes

- `CREATE UNIQUE INDEX api_provider_usage_pkey ON public.api_provider_usage USING btree (id)`
- `CREATE UNIQUE INDEX idx_api_provider_usage_bucket ON public.api_provider_usage USING btree (provider, endpoint, hour_bucket)`
- `CREATE INDEX idx_api_provider_usage_provider ON public.api_provider_usage USING btree (provider, hour_bucket DESC)`
- `CREATE INDEX idx_api_provider_usage_recent ON public.api_provider_usage USING btree (hour_bucket DESC)`

## public.api_rate_limits

Durable mutation admission counters with expiration.

RLS is enabled in the migration replay. See the [policy matrix](database-behavior.md#row-level-policies).

| Column | PostgreSQL type | Nullability | Default or generated expression |
| --- | --- | --- | --- |
| `bucket` | `text` | Required | — |
| `count` | `integer` | Required | — |
| `reset_at` | `timestamp with time zone` | Required | — |

### api_rate_limits constraints

- `api_rate_limits_bucket_check` `CHECK (length(bucket) <= 100)`
- `api_rate_limits_bucket_not_null` `NOT NULL bucket`
- `api_rate_limits_count_not_null` `NOT NULL count`
- `api_rate_limits_pkey` `PRIMARY KEY (bucket)`
- `api_rate_limits_reset_at_not_null` `NOT NULL reset_at`

### api_rate_limits indexes

- `CREATE INDEX api_rate_limits_expiry ON public.api_rate_limits USING btree (reset_at)`
- `CREATE UNIQUE INDEX api_rate_limits_pkey ON public.api_rate_limits USING btree (bucket)`

## public.editorial_reviews

Editorial content, publication/feature status and game/author relationships.

RLS is enabled in the migration replay. See the [policy matrix](database-behavior.md#row-level-policies).

| Column | PostgreSQL type | Nullability | Default or generated expression |
| --- | --- | --- | --- |
| `id` | `uuid` | Required | `gen_random_uuid()` |
| `game_id` | `uuid` | Required | — |
| `author_id` | `uuid` | Required | — |
| `title` | `text` | Nullable | — |
| `content` | `text` | Required | — |
| `score` | `integer` | Nullable | — |
| `verdict_label` | `text` | Nullable | — |
| `pros` | `text[]` | Nullable | `'{}'::text[]` |
| `cons` | `text[]` | Nullable | `'{}'::text[]` |
| `playtime_hours` | `numeric(6,1)` | Nullable | — |
| `platform_played` | `text` | Nullable | — |
| `version_reviewed` | `text` | Nullable | — |
| `is_published` | `boolean` | Nullable | `false` |
| `is_featured` | `boolean` | Nullable | `false` |
| `created_at` | `timestamp with time zone` | Nullable | `now()` |
| `updated_at` | `timestamp with time zone` | Nullable | `now()` |
| `published_at` | `timestamp with time zone` | Nullable | — |

### editorial_reviews constraints

- `editorial_reviews_author_id_fkey` `FOREIGN KEY (author_id) REFERENCES profiles(id) ON DELETE CASCADE`
- `editorial_reviews_author_id_not_null` `NOT NULL author_id`
- `editorial_reviews_content_not_null` `NOT NULL content`
- `editorial_reviews_game_id_author_id_key` `UNIQUE (game_id, author_id)`
- `editorial_reviews_game_id_fkey` `FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE`
- `editorial_reviews_game_id_not_null` `NOT NULL game_id`
- `editorial_reviews_id_not_null` `NOT NULL id`
- `editorial_reviews_pkey` `PRIMARY KEY (id)`
- `editorial_reviews_score_check` `CHECK (score >= 0 AND score <= 100)`

### editorial_reviews indexes

- `CREATE UNIQUE INDEX editorial_reviews_game_id_author_id_key ON public.editorial_reviews USING btree (game_id, author_id)`
- `CREATE UNIQUE INDEX editorial_reviews_pkey ON public.editorial_reviews USING btree (id)`
- `CREATE INDEX idx_editorial_reviews_author_id ON public.editorial_reviews USING btree (author_id)`
- `CREATE INDEX idx_editorial_reviews_featured ON public.editorial_reviews USING btree (is_featured, published_at DESC)`
- `CREATE INDEX idx_editorial_reviews_game_id ON public.editorial_reviews USING btree (game_id)`
- `CREATE INDEX idx_editorial_reviews_published ON public.editorial_reviews USING btree (is_published, published_at DESC)`

## public.explore_input_state

Singleton readiness switch for the narrow Explore projection.

RLS is enabled in the migration replay. See the [policy matrix](database-behavior.md#row-level-policies).

| Column | PostgreSQL type | Nullability | Default or generated expression |
| --- | --- | --- | --- |
| `singleton` | `boolean` | Required | `true` |
| `ready` | `boolean` | Required | `false` |

### explore_input_state constraints

- `explore_input_state_pkey` `PRIMARY KEY (singleton)`
- `explore_input_state_ready_not_null` `NOT NULL ready`
- `explore_input_state_singleton_check` `CHECK (singleton)`
- `explore_input_state_singleton_not_null` `NOT NULL singleton`

### explore_input_state indexes

- `CREATE UNIQUE INDEX explore_input_state_pkey ON public.explore_input_state USING btree (singleton)`

## public.explore_inputs

Compact mirror of rank and canonicalization columns with derived eligibility.

RLS is enabled in the migration replay. See the [policy matrix](database-behavior.md#row-level-policies).

| Column | PostgreSQL type | Nullability | Default or generated expression |
| --- | --- | --- | --- |
| `id` | `uuid` | Required | — |
| `slug` | `text` | Nullable | — |
| `title` | `text` | Nullable | — |
| `release_date` | `date` | Nullable | — |
| `steam_app_id` | `integer` | Nullable | — |
| `review_count` | `integer` | Nullable | — |
| `platforms` | `text[]` | Nullable | — |
| `genres` | `text[]` | Nullable | — |
| `tags` | `text[]` | Nullable | — |
| `created_at` | `timestamp with time zone` | Nullable | — |
| `current_players` | `integer` | Nullable | — |
| `verdict_score` | `real` | Nullable | — |
| `score` | `integer` | Nullable | — |
| `confidence` | `real` | Nullable | — |
| `release_status` | `text` | Nullable | — |
| `explore_title_key` | `text` | Nullable | — |
| `explore_year_suffix` | `boolean` | Nullable | — |
| `explore_franchise_key` | `text` | Nullable | — |
| `explore_developer_key` | `text` | Nullable | — |
| `explore_publisher_key` | `text` | Nullable | — |
| `explore_primary_safe` | `boolean` | Nullable | — |
| `explore_early_access` | `boolean` | Nullable | — |

### explore_inputs constraints

- `explore_inputs_game_fk` `FOREIGN KEY (id) REFERENCES games(id) ON UPDATE CASCADE ON DELETE CASCADE`
- `explore_inputs_id_not_null` `NOT NULL id`
- `explore_inputs_pkey` `PRIMARY KEY (id)`

### explore_inputs indexes

- `CREATE UNIQUE INDEX explore_inputs_pkey ON public.explore_inputs USING btree (id)`

## public.follows

Directed profile follow edges with owner checks and uniqueness.

RLS is enabled in the migration replay. See the [policy matrix](database-behavior.md#row-level-policies).

| Column | PostgreSQL type | Nullability | Default or generated expression |
| --- | --- | --- | --- |
| `id` | `uuid` | Required | `gen_random_uuid()` |
| `follower_id` | `uuid` | Required | — |
| `following_id` | `uuid` | Required | — |
| `created_at` | `timestamp with time zone` | Required | `now()` |

### follows constraints

- `follows_created_at_not_null` `NOT NULL created_at`
- `follows_follower_id_fkey` `FOREIGN KEY (follower_id) REFERENCES profiles(id) ON DELETE CASCADE`
- `follows_follower_id_not_null` `NOT NULL follower_id`
- `follows_following_id_fkey` `FOREIGN KEY (following_id) REFERENCES profiles(id) ON DELETE CASCADE`
- `follows_following_id_not_null` `NOT NULL following_id`
- `follows_id_not_null` `NOT NULL id`
- `follows_pkey` `PRIMARY KEY (id)`
- `no_self_follow` `CHECK (follower_id <> following_id)`

### follows indexes

- `CREATE UNIQUE INDEX follows_pkey ON public.follows USING btree (id)`
- `CREATE INDEX idx_follows_follower ON public.follows USING btree (follower_id)`
- `CREATE INDEX idx_follows_following ON public.follows USING btree (following_id)`
- `CREATE UNIQUE INDEX idx_follows_unique ON public.follows USING btree (follower_id, following_id)`

## public.game_sources

Provider namespace and source ID crosswalk to the canonical game UUID.

RLS is enabled in the migration replay. See the [policy matrix](database-behavior.md#row-level-policies).

| Column | PostgreSQL type | Nullability | Default or generated expression |
| --- | --- | --- | --- |
| `id` | `uuid` | Required | `gen_random_uuid()` |
| `game_id` | `uuid` | Required | — |
| `source_name` | `text` | Required | — |
| `source_game_id` | `text` | Required | — |
| `source_url` | `text` | Nullable | — |
| `last_synced_at` | `timestamp with time zone` | Required | `now()` |
| `raw_data` | `jsonb` | Nullable | — |
| `created_at` | `timestamp with time zone` | Required | `now()` |

### game_sources constraints

- `game_sources_created_at_not_null` `NOT NULL created_at`
- `game_sources_game_id_fkey` `FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE`
- `game_sources_game_id_not_null` `NOT NULL game_id`
- `game_sources_id_not_null` `NOT NULL id`
- `game_sources_last_synced_at_not_null` `NOT NULL last_synced_at`
- `game_sources_pkey` `PRIMARY KEY (id)`
- `game_sources_source_game_id_not_null` `NOT NULL source_game_id`
- `game_sources_source_name_not_null` `NOT NULL source_name`

### game_sources indexes

- `CREATE UNIQUE INDEX game_sources_pkey ON public.game_sources USING btree (id)`
- `CREATE INDEX idx_game_sources_game_id ON public.game_sources USING btree (game_id)`
- `CREATE UNIQUE INDEX idx_game_sources_unique ON public.game_sources USING btree (source_name, source_game_id)`

## public.games

Canonical catalogue identity, release metadata, evidence, scores, artwork, store facts and current player signals.

RLS is enabled in the migration replay. See the [policy matrix](database-behavior.md#row-level-policies).

| Column | PostgreSQL type | Nullability | Default or generated expression |
| --- | --- | --- | --- |
| `id` | `uuid` | Required | `gen_random_uuid()` |
| `slug` | `text` | Required | — |
| `title` | `text` | Required | — |
| `subtitle` | `text` | Nullable | — |
| `cover_image` | `text` | Required | `''::text` |
| `header_image` | `text` | Required | `''::text` |
| `screenshots` | `text[]` | Required | `'{}'::text[]` |
| `platforms` | `text[]` | Required | `'{}'::text[]` |
| `genres` | `text[]` | Required | `'{}'::text[]` |
| `tags` | `text[]` | Required | `'{}'::text[]` |
| `developer` | `text` | Required | `''::text` |
| `publisher` | `text` | Required | `''::text` |
| `release_date` | `date` | Nullable | — |
| `description` | `text` | Required | `''::text` |
| `score` | `integer` | Required | `0` |
| `verdict_label` | `text` | Required | `'MIXED'::text` |
| `verdict_summary` | `text` | Required | `''::text` |
| `pros` | `text[]` | Required | `'{}'::text[]` |
| `cons` | `text[]` | Required | `'{}'::text[]` |
| `monetization` | `text` | Required | `'Free'::text` |
| `performance_notes` | `text` | Required | `''::text` |
| `monetization_notes` | `text` | Required | `''::text` |
| `steam_url` | `text` | Nullable | — |
| `play_store_url` | `text` | Nullable | — |
| `review_count` | `integer` | Required | `0` |
| `user_score` | `integer` | Nullable | — |
| `featured` | `boolean` | Required | `false` |
| `trending` | `boolean` | Required | `false` |
| `rawg_id` | `integer` | Nullable | — |
| `steam_app_id` | `integer` | Nullable | — |
| `created_at` | `timestamp with time zone` | Required | `now()` |
| `updated_at` | `timestamp with time zone` | Required | `now()` |
| `price_current` | `integer` | Nullable | — |
| `price_currency` | `text` | Nullable | `'USD'::text` |
| `price_lowest` | `integer` | Nullable | — |
| `price_deal_url` | `text` | Nullable | — |
| `is_free` | `boolean` | Nullable | `false` |
| `current_players` | `integer` | Nullable | — |
| `peak_players_24h` | `integer` | Nullable | — |
| `trailer_url` | `text` | Nullable | — |
| `trailer_thumbnail` | `text` | Nullable | — |
| `igdb_id` | `integer` | Nullable | — |
| `igdb_url` | `text` | Nullable | — |
| `igdb_rating` | `real` | Nullable | — |
| `igdb_summary` | `text` | Nullable | — |
| `wikipedia_url` | `text` | Nullable | — |
| `wikipedia_excerpt` | `text` | Nullable | — |
| `metacritic_url` | `text` | Nullable | — |
| `website_url` | `text` | Nullable | — |
| `reddit_url` | `text` | Nullable | — |
| `cheapshark_id` | `text` | Nullable | — |
| `last_enriched_at` | `timestamp with time zone` | Nullable | — |
| `enrichment_sources` | `text[]` | Nullable | `'{}'::text[]` |
| `momentum` | `real` | Required | `0` |
| `hltb_main` | `numeric(6,1)` | Nullable | — |
| `hltb_extras` | `numeric(6,1)` | Nullable | — |
| `hltb_completionist` | `numeric(6,1)` | Nullable | — |
| `hltb_last_fetched` | `timestamp with time zone` | Nullable | — |
| `franchise` | `text` | Nullable | — |
| `is_featured_manual` | `boolean` | Required | `false` |
| `is_trending_manual` | `boolean` | Required | `false` |
| `manual_score` | `integer` | Nullable | — |
| `is_refreshing` | `boolean` | Nullable | `false` |
| `refresh_started_at` | `timestamp with time zone` | Nullable | — |
| `is_provisional` | `boolean` | Nullable | `false` |
| `release_status` | `text` | Nullable | — |
| `steam_positive_count` | `integer` | Nullable | — |
| `steam_total_count` | `integer` | Nullable | — |
| `community_score` | `real` | Nullable | — |
| `critic_score` | `real` | Nullable | — |
| `critic_source_count` | `integer` | Nullable | `0` |
| `confidence` | `real` | Nullable | `0` |
| `verdict_score` | `real` | Nullable | — |
| `media_source` | `text` | Nullable | — |
| `completeness_score` | `integer` | Nullable | `0` |
| `is_adult` | `boolean` | Nullable | `false` |
| `steam_rating_label` | `text` | Nullable | — |
| `rawg_metacritic` | `integer` | Nullable | — |
| `rawg_rating` | `real` | Nullable | — |
| `score_source` | `text` | Required | `'blended'::text` |
| `players_updated_at` | `timestamp with time zone` | Nullable | — |
| `explore_title_key` | `text` | Nullable | — |
| `explore_year_suffix` | `boolean` | Nullable | — |
| `explore_franchise_key` | `text` | Nullable | — |
| `explore_developer_key` | `text` | Nullable | — |
| `explore_publisher_key` | `text` | Nullable | — |
| `explore_primary_safe` | `boolean` | Nullable | — |
| `explore_early_access` | `boolean` | Nullable | — |

### games constraints

- `games_cons_not_null` `NOT NULL cons`
- `games_cover_image_not_null` `NOT NULL cover_image`
- `games_created_at_not_null` `NOT NULL created_at`
- `games_description_not_null` `NOT NULL description`
- `games_developer_not_null` `NOT NULL developer`
- `games_featured_not_null` `NOT NULL featured`
- `games_genres_not_null` `NOT NULL genres`
- `games_header_image_not_null` `NOT NULL header_image`
- `games_id_not_null` `NOT NULL id`
- `games_is_featured_manual_not_null` `NOT NULL is_featured_manual`
- `games_is_trending_manual_not_null` `NOT NULL is_trending_manual`
- `games_momentum_not_null` `NOT NULL momentum`
- `games_monetization_not_null` `NOT NULL monetization`
- `games_monetization_notes_not_null` `NOT NULL monetization_notes`
- `games_performance_notes_not_null` `NOT NULL performance_notes`
- `games_pkey` `PRIMARY KEY (id)`
- `games_platforms_not_null` `NOT NULL platforms`
- `games_pros_not_null` `NOT NULL pros`
- `games_publisher_not_null` `NOT NULL publisher`
- `games_review_count_not_null` `NOT NULL review_count`
- `games_score_check` `CHECK (score >= 0 AND score <= 100)`
- `games_score_not_null` `NOT NULL score`
- `games_score_source_not_null` `NOT NULL score_source`
- `games_screenshots_not_null` `NOT NULL screenshots`
- `games_slug_key` `UNIQUE (slug)`
- `games_slug_not_null` `NOT NULL slug`
- `games_tags_not_null` `NOT NULL tags`
- `games_title_not_null` `NOT NULL title`
- `games_trending_not_null` `NOT NULL trending`
- `games_updated_at_not_null` `NOT NULL updated_at`
- `games_verdict_label_not_null` `NOT NULL verdict_label`
- `games_verdict_summary_not_null` `NOT NULL verdict_summary`

### games indexes

- `CREATE INDEX games_explore_unclassified_idx ON public.games USING btree (id) WHERE ((explore_title_key IS NULL) OR (explore_year_suffix IS NULL) OR (explore_franchise_key IS NULL) OR (explore_developer_key IS NULL) OR (explore_publisher_key IS NULL) OR (explore_primary_safe IS NULL) OR (explore_early_access IS NULL))`
- `CREATE UNIQUE INDEX games_pkey ON public.games USING btree (id)`
- `CREATE UNIQUE INDEX games_slug_key ON public.games USING btree (slug)`
- `CREATE INDEX idx_games_browse_trending_cover ON public.games USING btree (is_trending_manual DESC NULLS LAST, trending DESC NULLS LAST, current_players DESC NULLS LAST, momentum DESC NULLS LAST, verdict_score DESC NULLS LAST, review_count DESC NULLS LAST, id) INCLUDE (cover_image) WHERE (cover_image IS NOT NULL)`
- `CREATE INDEX idx_games_browse_trending_pool ON public.games USING btree (is_trending_manual DESC NULLS LAST, trending DESC NULLS LAST, current_players DESC NULLS LAST, momentum DESC NULLS LAST, verdict_score DESC NULLS LAST, review_count DESC NULLS LAST, id) WHERE (cover_image IS NOT NULL)`
- `CREATE INDEX idx_games_cheapshark_id ON public.games USING btree (cheapshark_id) WHERE (cheapshark_id IS NOT NULL)`
- `CREATE INDEX idx_games_community_score ON public.games USING btree (community_score DESC NULLS LAST)`
- `CREATE INDEX idx_games_completeness_score ON public.games USING btree (completeness_score)`
- `CREATE INDEX idx_games_confidence ON public.games USING btree (confidence DESC NULLS LAST)`
- `CREATE INDEX idx_games_current_players ON public.games USING btree (current_players DESC NULLS LAST)`
- `CREATE INDEX idx_games_default_browse_pool ON public.games USING btree (trending DESC NULLS LAST, verdict_score DESC NULLS LAST, release_date DESC, id) WHERE (cover_image IS NOT NULL)`
- `CREATE INDEX idx_games_developer ON public.games USING btree (developer) WHERE (developer <> ''::text)`
- `CREATE INDEX idx_games_developer_trgm ON public.games USING gin (developer extensions.gin_trgm_ops)`
- `CREATE INDEX idx_games_featured ON public.games USING btree (featured) WHERE (featured = true)`
- `CREATE INDEX idx_games_franchise ON public.games USING btree (franchise) WHERE ((franchise IS NOT NULL) AND (franchise <> ''::text))`
- `CREATE INDEX idx_games_genres_gin ON public.games USING gin (genres)`
- `CREATE INDEX idx_games_homepage_recommendation_pool ON public.games USING btree (verdict_score DESC NULLS LAST, score DESC, release_date DESC) WHERE ((release_date IS NOT NULL) AND (cover_image IS NOT NULL) AND (cover_image <> ''::text) AND (score >= 75) AND (review_count >= 75) AND (confidence >= (0.4)::double precision))`
- `CREATE INDEX idx_games_homepage_top_rated_pool ON public.games USING btree (verdict_score DESC NULLS LAST, confidence DESC NULLS LAST, score DESC, release_date DESC) WHERE ((release_date IS NOT NULL) AND (cover_image IS NOT NULL) AND (cover_image <> ''::text) AND (score >= 70) AND (review_count >= 75) AND (confidence >= (0.3)::double precision))`
- `CREATE INDEX idx_games_homepage_trending_pool ON public.games USING btree (is_trending_manual DESC NULLS LAST, trending DESC NULLS LAST, current_players DESC NULLS LAST, momentum DESC NULLS LAST, verdict_score DESC NULLS LAST, review_count DESC NULLS LAST, score DESC) WHERE ((release_date IS NOT NULL) AND (cover_image IS NOT NULL) AND (cover_image <> ''::text) AND (score > 0))`
- `CREATE INDEX idx_games_igdb_id ON public.games USING btree (igdb_id) WHERE (igdb_id IS NOT NULL)`
- `CREATE INDEX idx_games_is_adult ON public.games USING btree (is_adult) WHERE (is_adult = true)`
- `CREATE INDEX idx_games_is_free ON public.games USING btree (is_free) WHERE (is_free = true)`
- `CREATE INDEX idx_games_is_provisional ON public.games USING btree (is_provisional) WHERE (is_provisional = true)`
- `CREATE INDEX idx_games_last_enriched ON public.games USING btree (last_enriched_at NULLS FIRST)`
- `CREATE INDEX idx_games_manual_featured ON public.games USING btree (is_featured_manual) WHERE (is_featured_manual = true)`
- `CREATE INDEX idx_games_manual_trending ON public.games USING btree (is_trending_manual) WHERE (is_trending_manual = true)`
- `CREATE INDEX idx_games_momentum ON public.games USING btree (momentum DESC)`
- `CREATE INDEX idx_games_publisher_trgm ON public.games USING gin (publisher extensions.gin_trgm_ops)`
- `CREATE INDEX idx_games_rawg_id ON public.games USING btree (rawg_id) WHERE (rawg_id IS NOT NULL)`
- `CREATE INDEX idx_games_release_date ON public.games USING btree (release_date DESC)`
- `CREATE INDEX idx_games_score ON public.games USING btree (score DESC)`
- `CREATE INDEX idx_games_slug ON public.games USING btree (slug)`
- `CREATE INDEX idx_games_steam_app_id ON public.games USING btree (steam_app_id) WHERE (steam_app_id IS NOT NULL)`
- `CREATE INDEX idx_games_tags_gin ON public.games USING gin (tags)`
- `CREATE INDEX idx_games_title_trgm ON public.games USING gin (title extensions.gin_trgm_ops)`
- `CREATE INDEX idx_games_trending ON public.games USING btree (trending) WHERE (trending = true)`
- `CREATE INDEX idx_games_verdict_confidence ON public.games USING btree (verdict_score DESC NULLS LAST, confidence DESC NULLS LAST) WHERE (verdict_score IS NOT NULL)`
- `CREATE INDEX idx_games_verdict_score ON public.games USING btree (verdict_score DESC NULLS LAST)`

## public.gx_cache

Server-side durable provider fallback with fetch and expiry times.

RLS is enabled in the migration replay. See the [policy matrix](database-behavior.md#row-level-policies).

| Column | PostgreSQL type | Nullability | Default or generated expression |
| --- | --- | --- | --- |
| `feed_key` | `text` | Required | — |
| `payload` | `jsonb` | Required | — |
| `fetched_at` | `timestamp with time zone` | Required | `now()` |
| `updated_at` | `timestamp with time zone` | Required | `now()` |

### gx_cache constraints

- `gx_cache_feed_key_not_null` `NOT NULL feed_key`
- `gx_cache_fetched_at_not_null` `NOT NULL fetched_at`
- `gx_cache_payload_not_null` `NOT NULL payload`
- `gx_cache_pkey` `PRIMARY KEY (feed_key)`
- `gx_cache_updated_at_not_null` `NOT NULL updated_at`

### gx_cache indexes

- `CREATE UNIQUE INDEX gx_cache_pkey ON public.gx_cache USING btree (feed_key)`
- `CREATE INDEX idx_gx_cache_fetched_at ON public.gx_cache USING btree (fetched_at)`

## public.gx_calendar_month_snapshots

Month-scoped calendar provider payload and publication freshness.

RLS is enabled in the migration replay. See the [policy matrix](database-behavior.md#row-level-policies).

| Column | PostgreSQL type | Nullability | Default or generated expression |
| --- | --- | --- | --- |
| `month_key` | `text` | Required | — |
| `payload` | `jsonb` | Required | — |
| `game_count` | `integer` | Required | `0` |
| `source` | `text` | Required | `'gx'::text` |
| `snapshot_version` | `integer` | Required | `1` |
| `fetched_at` | `timestamp with time zone` | Required | `now()` |
| `updated_at` | `timestamp with time zone` | Required | `now()` |

### gx_calendar_month_snapshots constraints

- `gx_calendar_month_snapshots_fetched_at_not_null` `NOT NULL fetched_at`
- `gx_calendar_month_snapshots_game_count_not_null` `NOT NULL game_count`
- `gx_calendar_month_snapshots_month_key_not_null` `NOT NULL month_key`
- `gx_calendar_month_snapshots_payload_not_null` `NOT NULL payload`
- `gx_calendar_month_snapshots_pkey` `PRIMARY KEY (month_key)`
- `gx_calendar_month_snapshots_snapshot_version_not_null` `NOT NULL snapshot_version`
- `gx_calendar_month_snapshots_source_not_null` `NOT NULL source`
- `gx_calendar_month_snapshots_updated_at_not_null` `NOT NULL updated_at`

### gx_calendar_month_snapshots indexes

- `CREATE UNIQUE INDEX gx_calendar_month_snapshots_pkey ON public.gx_calendar_month_snapshots USING btree (month_key)`
- `CREATE INDEX idx_gx_calendar_month_snapshots_fetched_at ON public.gx_calendar_month_snapshots USING btree (fetched_at DESC)`

## public.ingest_runs

Bounded batch ingestion job receipts and counters.

RLS is enabled in the migration replay. See the [policy matrix](database-behavior.md#row-level-policies).

| Column | PostgreSQL type | Nullability | Default or generated expression |
| --- | --- | --- | --- |
| `id` | `uuid` | Required | `gen_random_uuid()` |
| `run_type` | `text` | Required | — |
| `status` | `text` | Required | `'running'::text` |
| `started_at` | `timestamp with time zone` | Required | `now()` |
| `finished_at` | `timestamp with time zone` | Nullable | — |
| `games_processed` | `integer` | Nullable | `0` |
| `games_created` | `integer` | Nullable | `0` |
| `games_updated` | `integer` | Nullable | `0` |
| `errors` | `integer` | Nullable | `0` |
| `error_details` | `jsonb` | Nullable | `'[]'::jsonb` |
| `metadata` | `jsonb` | Nullable | `'{}'::jsonb` |

### ingest_runs constraints

- `ingest_runs_id_not_null` `NOT NULL id`
- `ingest_runs_pkey` `PRIMARY KEY (id)`
- `ingest_runs_run_type_not_null` `NOT NULL run_type`
- `ingest_runs_started_at_not_null` `NOT NULL started_at`
- `ingest_runs_status_not_null` `NOT NULL status`

### ingest_runs indexes

- `CREATE INDEX idx_ingest_runs_type ON public.ingest_runs USING btree (run_type, started_at DESC)`
- `CREATE UNIQUE INDEX ingest_runs_pkey ON public.ingest_runs USING btree (id)`

## public.list_items

Ordered placements from a list to canonical game UUIDs.

RLS is enabled in the migration replay. See the [policy matrix](database-behavior.md#row-level-policies).

| Column | PostgreSQL type | Nullability | Default or generated expression |
| --- | --- | --- | --- |
| `id` | `uuid` | Required | `gen_random_uuid()` |
| `list_id` | `uuid` | Required | — |
| `game_id` | `uuid` | Required | — |
| `position` | `integer` | Required | `0` |
| `added_at` | `timestamp with time zone` | Required | `now()` |

### list_items constraints

- `list_items_added_at_not_null` `NOT NULL added_at`
- `list_items_game_id_fkey` `FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE`
- `list_items_game_id_not_null` `NOT NULL game_id`
- `list_items_id_not_null` `NOT NULL id`
- `list_items_list_id_fkey` `FOREIGN KEY (list_id) REFERENCES lists(id) ON DELETE CASCADE`
- `list_items_list_id_not_null` `NOT NULL list_id`
- `list_items_pkey` `PRIMARY KEY (id)`
- `list_items_position_not_null` `NOT NULL "position"`

### list_items indexes

- `CREATE INDEX idx_list_items_game_id ON public.list_items USING btree (game_id)`
- `CREATE INDEX idx_list_items_list_id ON public.list_items USING btree (list_id)`
- `CREATE UNIQUE INDEX idx_list_items_unique ON public.list_items USING btree (list_id, game_id)`
- `CREATE UNIQUE INDEX list_items_pkey ON public.list_items USING btree (id)`

## public.lists

Owner or system list metadata, visibility, order and management identity.

RLS is enabled in the migration replay. See the [policy matrix](database-behavior.md#row-level-policies).

| Column | PostgreSQL type | Nullability | Default or generated expression |
| --- | --- | --- | --- |
| `id` | `uuid` | Required | `gen_random_uuid()` |
| `slug` | `text` | Required | — |
| `title` | `text` | Required | — |
| `description` | `text` | Required | `''::text` |
| `cover_image` | `text` | Required | `''::text` |
| `curated_by` | `text` | Required | `''::text` |
| `tags` | `text[]` | Required | `'{}'::text[]` |
| `created_at` | `timestamp with time zone` | Required | `now()` |
| `updated_at` | `timestamp with time zone` | Required | `now()` |
| `owner_id` | `uuid` | Nullable | — |
| `is_public` | `boolean` | Required | `true` |
| `preview_text` | `text` | Required | `''::text` |
| `body_text` | `text` | Required | `''::text` |
| `is_system_managed` | `boolean` | Required | `false` |
| `system_key` | `text` | Nullable | — |
| `managed_by` | `text` | Nullable | — |
| `seed_version` | `integer` | Nullable | — |
| `seed_hash` | `text` | Nullable | — |
| `last_seeded_at` | `timestamp with time zone` | Nullable | — |

### lists constraints

- `lists_body_text_not_null` `NOT NULL body_text`
- `lists_cover_image_not_null` `NOT NULL cover_image`
- `lists_created_at_not_null` `NOT NULL created_at`
- `lists_curated_by_not_null` `NOT NULL curated_by`
- `lists_description_not_null` `NOT NULL description`
- `lists_id_not_null` `NOT NULL id`
- `lists_is_public_not_null` `NOT NULL is_public`
- `lists_is_system_managed_not_null` `NOT NULL is_system_managed`
- `lists_owner_id_fkey` `FOREIGN KEY (owner_id) REFERENCES profiles(id) ON DELETE SET NULL`
- `lists_pkey` `PRIMARY KEY (id)`
- `lists_preview_text_not_null` `NOT NULL preview_text`
- `lists_slug_key` `UNIQUE (slug)`
- `lists_slug_not_null` `NOT NULL slug`
- `lists_tags_not_null` `NOT NULL tags`
- `lists_title_not_null` `NOT NULL title`
- `lists_updated_at_not_null` `NOT NULL updated_at`

### lists indexes

- `CREATE INDEX idx_lists_is_system_managed ON public.lists USING btree (is_system_managed) WHERE (is_system_managed = true)`
- `CREATE INDEX idx_lists_managed_by ON public.lists USING btree (managed_by) WHERE (managed_by IS NOT NULL)`
- `CREATE INDEX idx_lists_owner_id ON public.lists USING btree (owner_id)`
- `CREATE INDEX idx_lists_slug ON public.lists USING btree (slug)`
- `CREATE UNIQUE INDEX idx_lists_system_key_unique ON public.lists USING btree (system_key) WHERE (system_key IS NOT NULL)`
- `CREATE UNIQUE INDEX lists_pkey ON public.lists USING btree (id)`
- `CREATE UNIQUE INDEX lists_slug_key ON public.lists USING btree (slug)`

## public.maintenance_item_due_state

Per-job/per-game due state for bounded follow-up maintenance.

RLS is enabled in the migration replay. See the [policy matrix](database-behavior.md#row-level-policies).

| Column | PostgreSQL type | Nullability | Default or generated expression |
| --- | --- | --- | --- |
| `job` | `text` | Required | — |
| `game_id` | `uuid` | Required | — |
| `next_attempt_at` | `timestamp with time zone` | Required | — |
| `failures` | `integer` | Required | `0` |

### maintenance_item_due_state constraints

- `maintenance_item_due_state_failures_check` `CHECK (failures >= 0 AND failures <= 10)`
- `maintenance_item_due_state_failures_not_null` `NOT NULL failures`
- `maintenance_item_due_state_game_id_fkey` `FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE`
- `maintenance_item_due_state_game_id_not_null` `NOT NULL game_id`
- `maintenance_item_due_state_job_check` `CHECK (job = ANY (ARRAY['re-enrich'::text, 'google_play'::text, 'app_store'::text]))`
- `maintenance_item_due_state_job_not_null` `NOT NULL job`
- `maintenance_item_due_state_next_attempt_at_not_null` `NOT NULL next_attempt_at`
- `maintenance_item_due_state_pkey` `PRIMARY KEY (job, game_id)`

### maintenance_item_due_state indexes

- `CREATE INDEX maintenance_item_due_game_idx ON public.maintenance_item_due_state USING btree (game_id)`
- `CREATE UNIQUE INDEX maintenance_item_due_state_pkey ON public.maintenance_item_due_state USING btree (job, game_id)`

## public.mobile_store_listings

Verified mobile app-store candidates, ownership, match evidence and app metadata.

RLS is enabled in the migration replay. See the [policy matrix](database-behavior.md#row-level-policies).

| Column | PostgreSQL type | Nullability | Default or generated expression |
| --- | --- | --- | --- |
| `id` | `uuid` | Required | `gen_random_uuid()` |
| `game_id` | `uuid` | Required | — |
| `store` | `text` | Required | — |
| `external_id` | `text` | Required | — |
| `store_url` | `text` | Nullable | — |
| `title` | `text` | Required | `''::text` |
| `developer` | `text` | Nullable | — |
| `icon_url` | `text` | Nullable | — |
| `header_image_url` | `text` | Nullable | — |
| `screenshots` | `text[]` | Required | `'{}'::text[]` |
| `rating_average` | `real` | Nullable | — |
| `rating_count` | `integer` | Required | `0` |
| `review_count` | `integer` | Required | `0` |
| `installs` | `text` | Nullable | — |
| `real_installs` | `integer` | Nullable | — |
| `price` | `numeric` | Required | `0` |
| `currency` | `text` | Required | `'USD'::text` |
| `is_free` | `boolean` | Required | `true` |
| `offers_iap` | `boolean` | Required | `false` |
| `iap_range` | `text` | Nullable | — |
| `genre` | `text` | Nullable | — |
| `genre_id` | `text` | Nullable | — |
| `content_rating` | `text` | Nullable | — |
| `version` | `text` | Nullable | — |
| `released_at` | `text` | Nullable | — |
| `last_updated_at` | `text` | Nullable | — |
| `is_verified` | `boolean` | Required | `false` |
| `last_verified_at` | `timestamp with time zone` | Required | `now()` |
| `raw_data` | `jsonb` | Nullable | — |
| `created_at` | `timestamp with time zone` | Required | `now()` |
| `updated_at` | `timestamp with time zone` | Required | `now()` |

### mobile_store_listings constraints

- `mobile_store_listings_created_at_not_null` `NOT NULL created_at`
- `mobile_store_listings_currency_not_null` `NOT NULL currency`
- `mobile_store_listings_external_id_not_null` `NOT NULL external_id`
- `mobile_store_listings_game_id_fkey` `FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE`
- `mobile_store_listings_game_id_not_null` `NOT NULL game_id`
- `mobile_store_listings_id_not_null` `NOT NULL id`
- `mobile_store_listings_is_free_not_null` `NOT NULL is_free`
- `mobile_store_listings_is_verified_not_null` `NOT NULL is_verified`
- `mobile_store_listings_last_verified_at_not_null` `NOT NULL last_verified_at`
- `mobile_store_listings_offers_iap_not_null` `NOT NULL offers_iap`
- `mobile_store_listings_pkey` `PRIMARY KEY (id)`
- `mobile_store_listings_price_not_null` `NOT NULL price`
- `mobile_store_listings_rating_count_not_null` `NOT NULL rating_count`
- `mobile_store_listings_review_count_not_null` `NOT NULL review_count`
- `mobile_store_listings_screenshots_not_null` `NOT NULL screenshots`
- `mobile_store_listings_store_check` `CHECK (store = ANY (ARRAY['google_play'::text, 'app_store'::text]))`
- `mobile_store_listings_store_external_id_key` `UNIQUE (store, external_id)`
- `mobile_store_listings_store_not_null` `NOT NULL store`
- `mobile_store_listings_title_not_null` `NOT NULL title`
- `mobile_store_listings_updated_at_not_null` `NOT NULL updated_at`

### mobile_store_listings indexes

- `CREATE INDEX idx_mobile_store_listings_game_id ON public.mobile_store_listings USING btree (game_id)`
- `CREATE INDEX idx_mobile_store_listings_verified_store ON public.mobile_store_listings USING btree (store, is_verified) WHERE (is_verified = true)`
- `CREATE UNIQUE INDEX mobile_store_listings_pkey ON public.mobile_store_listings USING btree (id)`
- `CREATE UNIQUE INDEX mobile_store_listings_store_external_id_key ON public.mobile_store_listings USING btree (store, external_id)`

## public.player_snapshots

Steam activity history keyed to game and observation time.

RLS is enabled in the migration replay. See the [policy matrix](database-behavior.md#row-level-policies).

| Column | PostgreSQL type | Nullability | Default or generated expression |
| --- | --- | --- | --- |
| `id` | `uuid` | Required | `gen_random_uuid()` |
| `game_id` | `uuid` | Required | — |
| `player_count` | `integer` | Required | `0` |
| `recorded_at` | `timestamp with time zone` | Required | `now()` |

### player_snapshots constraints

- `player_snapshots_game_id_fkey` `FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE`
- `player_snapshots_game_id_not_null` `NOT NULL game_id`
- `player_snapshots_id_not_null` `NOT NULL id`
- `player_snapshots_pkey` `PRIMARY KEY (id)`
- `player_snapshots_player_count_not_null` `NOT NULL player_count`
- `player_snapshots_recorded_at_not_null` `NOT NULL recorded_at`

### player_snapshots indexes

- `CREATE INDEX idx_player_snapshots_game_time ON public.player_snapshots USING btree (game_id, recorded_at DESC)`
- `CREATE INDEX idx_player_snapshots_recorded_at ON public.player_snapshots USING btree (recorded_at DESC)`
- `CREATE UNIQUE INDEX player_snapshots_pkey ON public.player_snapshots USING btree (id)`

## public.profiles

App profile with Auth UUID binding, restricted role and preference fields.

RLS is enabled in the migration replay. See the [policy matrix](database-behavior.md#row-level-policies).

| Column | PostgreSQL type | Nullability | Default or generated expression |
| --- | --- | --- | --- |
| `id` | `uuid` | Required | `gen_random_uuid()` |
| `username` | `text` | Required | — |
| `display_name` | `text` | Required | `''::text` |
| `avatar_url` | `text` | Required | `''::text` |
| `bio` | `text` | Required | `''::text` |
| `favorite_genres` | `text[]` | Required | `'{}'::text[]` |
| `joined_at` | `timestamp with time zone` | Required | `now()` |
| `updated_at` | `timestamp with time zone` | Required | `now()` |
| `auth_id` | `uuid` | Nullable | — |
| `role` | `text` | Required | `'user'::text` |

### profiles constraints

- `profiles_auth_id_fkey` `FOREIGN KEY (auth_id) REFERENCES auth.users(id) ON DELETE CASCADE`
- `profiles_auth_id_key` `UNIQUE (auth_id)`
- `profiles_avatar_url_not_null` `NOT NULL avatar_url`
- `profiles_bio_not_null` `NOT NULL bio`
- `profiles_display_name_not_null` `NOT NULL display_name`
- `profiles_favorite_genres_not_null` `NOT NULL favorite_genres`
- `profiles_id_not_null` `NOT NULL id`
- `profiles_joined_at_not_null` `NOT NULL joined_at`
- `profiles_pkey` `PRIMARY KEY (id)`
- `profiles_role_check` `CHECK (role = ANY (ARRAY['user'::text, 'admin'::text]))`
- `profiles_role_not_null` `NOT NULL role`
- `profiles_updated_at_not_null` `NOT NULL updated_at`
- `profiles_username_key` `UNIQUE (username)`
- `profiles_username_not_null` `NOT NULL username`

### profiles indexes

- `CREATE INDEX idx_profiles_auth_id ON public.profiles USING btree (auth_id) WHERE (auth_id IS NOT NULL)`
- `CREATE INDEX idx_profiles_role ON public.profiles USING btree (role) WHERE (role = 'admin'::text)`
- `CREATE INDEX idx_profiles_username ON public.profiles USING btree (username)`
- `CREATE UNIQUE INDEX profiles_auth_id_key ON public.profiles USING btree (auth_id)`
- `CREATE UNIQUE INDEX profiles_pkey ON public.profiles USING btree (id)`
- `CREATE UNIQUE INDEX profiles_username_key ON public.profiles USING btree (username)`
- `CREATE UNIQUE INDEX profiles_username_normalized_key ON public.profiles USING btree (lower(username))`

## public.review_comments

Threaded community review comments and author relationships.

RLS is enabled in the migration replay. See the [policy matrix](database-behavior.md#row-level-policies).

| Column | PostgreSQL type | Nullability | Default or generated expression |
| --- | --- | --- | --- |
| `id` | `uuid` | Required | `gen_random_uuid()` |
| `review_id` | `uuid` | Required | — |
| `profile_id` | `uuid` | Required | — |
| `body` | `text` | Required | — |
| `parent_id` | `uuid` | Nullable | — |
| `created_at` | `timestamp with time zone` | Required | `now()` |
| `updated_at` | `timestamp with time zone` | Required | `now()` |

### review_comments constraints

- `review_comments_body_check` `CHECK (length(body) > 0 AND length(body) <= 2000)`
- `review_comments_body_not_null` `NOT NULL body`
- `review_comments_created_at_not_null` `NOT NULL created_at`
- `review_comments_id_not_null` `NOT NULL id`
- `review_comments_parent_id_fkey` `FOREIGN KEY (parent_id) REFERENCES review_comments(id) ON DELETE CASCADE`
- `review_comments_pkey` `PRIMARY KEY (id)`
- `review_comments_profile_id_fkey` `FOREIGN KEY (profile_id) REFERENCES profiles(id) ON DELETE CASCADE`
- `review_comments_profile_id_not_null` `NOT NULL profile_id`
- `review_comments_review_id_fkey` `FOREIGN KEY (review_id) REFERENCES reviews(id) ON DELETE CASCADE`
- `review_comments_review_id_not_null` `NOT NULL review_id`
- `review_comments_updated_at_not_null` `NOT NULL updated_at`

### review_comments indexes

- `CREATE INDEX idx_review_comments_parent ON public.review_comments USING btree (parent_id) WHERE (parent_id IS NOT NULL)`
- `CREATE INDEX idx_review_comments_profile_id ON public.review_comments USING btree (profile_id)`
- `CREATE INDEX idx_review_comments_review ON public.review_comments USING btree (review_id)`
- `CREATE UNIQUE INDEX review_comments_pkey ON public.review_comments USING btree (id)`

## public.review_votes

Per-profile positive or negative review vote.

RLS is enabled in the migration replay. See the [policy matrix](database-behavior.md#row-level-policies).

| Column | PostgreSQL type | Nullability | Default or generated expression |
| --- | --- | --- | --- |
| `id` | `uuid` | Required | `gen_random_uuid()` |
| `review_id` | `uuid` | Required | — |
| `profile_id` | `uuid` | Required | — |
| `value` | `smallint` | Required | — |
| `created_at` | `timestamp with time zone` | Required | `now()` |

### review_votes constraints

- `review_votes_created_at_not_null` `NOT NULL created_at`
- `review_votes_id_not_null` `NOT NULL id`
- `review_votes_pkey` `PRIMARY KEY (id)`
- `review_votes_profile_id_fkey` `FOREIGN KEY (profile_id) REFERENCES profiles(id) ON DELETE CASCADE`
- `review_votes_profile_id_not_null` `NOT NULL profile_id`
- `review_votes_review_id_fkey` `FOREIGN KEY (review_id) REFERENCES reviews(id) ON DELETE CASCADE`
- `review_votes_review_id_not_null` `NOT NULL review_id`
- `review_votes_value_check` `CHECK (value = ANY (ARRAY['-1'::integer, 1]))`
- `review_votes_value_not_null` `NOT NULL value`

### review_votes indexes

- `CREATE INDEX idx_review_votes_profile_id ON public.review_votes USING btree (profile_id)`
- `CREATE INDEX idx_review_votes_review ON public.review_votes USING btree (review_id)`
- `CREATE UNIQUE INDEX idx_review_votes_unique ON public.review_votes USING btree (review_id, profile_id)`
- `CREATE UNIQUE INDEX review_votes_pkey ON public.review_votes USING btree (id)`

## public.reviews

Community review rating, text, platform, author and public vote counts.

RLS is enabled in the migration replay. See the [policy matrix](database-behavior.md#row-level-policies).

| Column | PostgreSQL type | Nullability | Default or generated expression |
| --- | --- | --- | --- |
| `id` | `uuid` | Required | `gen_random_uuid()` |
| `game_id` | `uuid` | Required | — |
| `profile_id` | `uuid` | Required | — |
| `rating` | `integer` | Required | — |
| `title` | `text` | Required | `''::text` |
| `body` | `text` | Required | `''::text` |
| `pros` | `text[]` | Required | `'{}'::text[]` |
| `cons` | `text[]` | Required | `'{}'::text[]` |
| `platform` | `text` | Required | `'PC'::text` |
| `helpful` | `integer` | Required | `0` |
| `created_at` | `timestamp with time zone` | Required | `now()` |
| `updated_at` | `timestamp with time zone` | Required | `now()` |

### reviews constraints

- `reviews_body_not_null` `NOT NULL body`
- `reviews_cons_not_null` `NOT NULL cons`
- `reviews_created_at_not_null` `NOT NULL created_at`
- `reviews_game_id_fkey` `FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE`
- `reviews_game_id_not_null` `NOT NULL game_id`
- `reviews_helpful_not_null` `NOT NULL helpful`
- `reviews_id_not_null` `NOT NULL id`
- `reviews_pkey` `PRIMARY KEY (id)`
- `reviews_platform_not_null` `NOT NULL platform`
- `reviews_profile_id_fkey` `FOREIGN KEY (profile_id) REFERENCES profiles(id) ON DELETE CASCADE`
- `reviews_profile_id_not_null` `NOT NULL profile_id`
- `reviews_pros_not_null` `NOT NULL pros`
- `reviews_rating_check` `CHECK (rating >= 0 AND rating <= 100)`
- `reviews_rating_not_null` `NOT NULL rating`
- `reviews_title_not_null` `NOT NULL title`
- `reviews_updated_at_not_null` `NOT NULL updated_at`

### reviews indexes

- `CREATE INDEX idx_reviews_created_at ON public.reviews USING btree (created_at DESC)`
- `CREATE INDEX idx_reviews_game_id ON public.reviews USING btree (game_id)`
- `CREATE INDEX idx_reviews_helpful ON public.reviews USING btree (helpful DESC)`
- `CREATE INDEX idx_reviews_profile_id ON public.reviews USING btree (profile_id)`
- `CREATE UNIQUE INDEX reviews_pkey ON public.reviews USING btree (id)`

## public.scheduler_runs

Maintenance execution, counters, logs and job freshness.

RLS is enabled in the migration replay. See the [policy matrix](database-behavior.md#row-level-policies).

| Column | PostgreSQL type | Nullability | Default or generated expression |
| --- | --- | --- | --- |
| `id` | `uuid` | Required | `gen_random_uuid()` |
| `job_name` | `text` | Required | — |
| `started_at` | `timestamp with time zone` | Required | `now()` |
| `finished_at` | `timestamp with time zone` | Nullable | — |
| `status` | `text` | Required | `'running'::text` |
| `duration_ms` | `integer` | Nullable | — |
| `rows_scanned` | `integer` | Nullable | `0` |
| `rows_created` | `integer` | Nullable | `0` |
| `rows_updated` | `integer` | Nullable | `0` |
| `rows_skipped` | `integer` | Nullable | `0` |
| `error_message` | `text` | Nullable | — |
| `metadata` | `jsonb` | Nullable | `'{}'::jsonb` |
| `created_at` | `timestamp with time zone` | Required | `now()` |

### scheduler_runs constraints

- `scheduler_runs_created_at_not_null` `NOT NULL created_at`
- `scheduler_runs_id_not_null` `NOT NULL id`
- `scheduler_runs_job_name_not_null` `NOT NULL job_name`
- `scheduler_runs_pkey` `PRIMARY KEY (id)`
- `scheduler_runs_started_at_not_null` `NOT NULL started_at`
- `scheduler_runs_status_not_null` `NOT NULL status`

### scheduler_runs indexes

- `CREATE INDEX idx_scheduler_runs_job_name ON public.scheduler_runs USING btree (job_name, started_at DESC)`
- `CREATE INDEX idx_scheduler_runs_started_at ON public.scheduler_runs USING btree (started_at DESC)`
- `CREATE INDEX idx_scheduler_runs_status_started_at ON public.scheduler_runs USING btree (status, started_at DESC)`
- `CREATE UNIQUE INDEX scheduler_runs_pkey ON public.scheduler_runs USING btree (id)`

## public.steam_review_refresh_state

Steam excerpt refresh due state per game.

RLS is enabled in the migration replay. See the [policy matrix](database-behavior.md#row-level-policies).

| Column | PostgreSQL type | Nullability | Default or generated expression |
| --- | --- | --- | --- |
| `game_id` | `uuid` | Required | — |
| `attempted_at` | `timestamp with time zone` | Required | `now()` |
| `next_attempt_at` | `timestamp with time zone` | Required | `now()` |
| `last_success_at` | `timestamp with time zone` | Nullable | — |
| `failures` | `integer` | Required | `0` |

### steam_review_refresh_state constraints

- `steam_review_refresh_state_attempted_at_not_null` `NOT NULL attempted_at`
- `steam_review_refresh_state_failures_check` `CHECK (failures >= 0)`
- `steam_review_refresh_state_failures_not_null` `NOT NULL failures`
- `steam_review_refresh_state_game_id_fkey` `FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE`
- `steam_review_refresh_state_game_id_not_null` `NOT NULL game_id`
- `steam_review_refresh_state_next_attempt_at_not_null` `NOT NULL next_attempt_at`
- `steam_review_refresh_state_pkey` `PRIMARY KEY (game_id)`

### steam_review_refresh_state indexes

- `CREATE INDEX steam_review_refresh_due_idx ON public.steam_review_refresh_state USING btree (next_attempt_at)`
- `CREATE UNIQUE INDEX steam_review_refresh_state_pkey ON public.steam_review_refresh_state USING btree (game_id)`

## public.steam_reviews

Cached Steam review excerpts and storefront/app/review IDs.

RLS is enabled in the migration replay. See the [policy matrix](database-behavior.md#row-level-policies).

| Column | PostgreSQL type | Nullability | Default or generated expression |
| --- | --- | --- | --- |
| `id` | `uuid` | Required | `gen_random_uuid()` |
| `game_id` | `uuid` | Required | — |
| `steam_app_id` | `integer` | Required | — |
| `recommendation_id` | `text` | Required | — |
| `language` | `text` | Required | `'english'::text` |
| `voted_up` | `boolean` | Required | — |
| `review_text` | `text` | Required | — |
| `playtime_at_review` | `integer` | Nullable | `0` |
| `playtime_forever` | `integer` | Nullable | `0` |
| `author_steam_id` | `text` | Nullable | — |
| `author_playtime_forever` | `integer` | Nullable | `0` |
| `authored_at` | `timestamp with time zone` | Nullable | — |
| `updated_at` | `timestamp with time zone` | Nullable | — |
| `votes_up` | `integer` | Nullable | `0` |
| `votes_funny` | `integer` | Nullable | `0` |
| `weighted_vote_score` | `real` | Nullable | `0` |
| `steam_purchase` | `boolean` | Nullable | `true` |
| `received_for_free` | `boolean` | Nullable | `false` |
| `fetched_at` | `timestamp with time zone` | Required | `now()` |
| `created_at` | `timestamp with time zone` | Required | `now()` |

### steam_reviews constraints

- `steam_reviews_created_at_not_null` `NOT NULL created_at`
- `steam_reviews_fetched_at_not_null` `NOT NULL fetched_at`
- `steam_reviews_game_id_fkey` `FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE`
- `steam_reviews_game_id_not_null` `NOT NULL game_id`
- `steam_reviews_game_id_recommendation_id_key` `UNIQUE (game_id, recommendation_id)`
- `steam_reviews_id_not_null` `NOT NULL id`
- `steam_reviews_language_not_null` `NOT NULL language`
- `steam_reviews_pkey` `PRIMARY KEY (id)`
- `steam_reviews_recommendation_id_not_null` `NOT NULL recommendation_id`
- `steam_reviews_review_text_not_null` `NOT NULL review_text`
- `steam_reviews_steam_app_id_not_null` `NOT NULL steam_app_id`
- `steam_reviews_voted_up_not_null` `NOT NULL voted_up`

### steam_reviews indexes

- `CREATE INDEX idx_steam_reviews_game_id ON public.steam_reviews USING btree (game_id)`
- `CREATE INDEX idx_steam_reviews_steam_app_id ON public.steam_reviews USING btree (steam_app_id)`
- `CREATE INDEX idx_steam_reviews_weighted ON public.steam_reviews USING btree (game_id, weighted_vote_score DESC)`
- `CREATE UNIQUE INDEX steam_reviews_game_id_recommendation_id_key ON public.steam_reviews USING btree (game_id, recommendation_id)`
- `CREATE UNIQUE INDEX steam_reviews_pkey ON public.steam_reviews USING btree (id)`

## public.user_games

Private library status, time, rating, notes and timeline.

RLS is enabled in the migration replay. See the [policy matrix](database-behavior.md#row-level-policies).

| Column | PostgreSQL type | Nullability | Default or generated expression |
| --- | --- | --- | --- |
| `id` | `uuid` | Required | `gen_random_uuid()` |
| `user_id` | `uuid` | Required | — |
| `game_id` | `uuid` | Required | — |
| `status` | `text` | Required | `'wishlist'::text` |
| `personal_rating` | `integer` | Nullable | — |
| `hours_played` | `numeric(8,1)` | Nullable | `0` |
| `notes` | `text` | Required | `''::text` |
| `started_at` | `date` | Nullable | — |
| `completed_at` | `date` | Nullable | — |
| `created_at` | `timestamp with time zone` | Required | `now()` |
| `updated_at` | `timestamp with time zone` | Required | `now()` |

### user_games constraints

- `user_games_created_at_not_null` `NOT NULL created_at`
- `user_games_game_id_fkey` `FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE`
- `user_games_game_id_not_null` `NOT NULL game_id`
- `user_games_id_not_null` `NOT NULL id`
- `user_games_notes_not_null` `NOT NULL notes`
- `user_games_personal_rating_check` `CHECK (personal_rating IS NULL OR personal_rating >= 0 AND personal_rating <= 100)`
- `user_games_pkey` `PRIMARY KEY (id)`
- `user_games_status_check` `CHECK (status = ANY (ARRAY['wishlist'::text, 'playing'::text, 'completed'::text, 'dropped'::text, 'paused'::text]))`
- `user_games_status_not_null` `NOT NULL status`
- `user_games_updated_at_not_null` `NOT NULL updated_at`
- `user_games_user_id_fkey` `FOREIGN KEY (user_id) REFERENCES profiles(id) ON DELETE CASCADE`
- `user_games_user_id_not_null` `NOT NULL user_id`

### user_games indexes

- `CREATE INDEX idx_user_games_game_id ON public.user_games USING btree (game_id)`
- `CREATE INDEX idx_user_games_status ON public.user_games USING btree (user_id, status)`
- `CREATE UNIQUE INDEX idx_user_games_unique ON public.user_games USING btree (user_id, game_id)`
- `CREATE INDEX idx_user_games_user_id ON public.user_games USING btree (user_id)`
- `CREATE UNIQUE INDEX user_games_pkey ON public.user_games USING btree (id)`
