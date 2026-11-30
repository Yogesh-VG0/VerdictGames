# Database behavior and migration history

[Technical reference](../../DOCUMENTATION.md) · [Table and column dictionary](database-tables.md) · [Backend setup](../../BACKEND_SETUP.md) · [Staged edge storage](edge-storage.md)

## Security model

RLS filters rows after object and column privileges. Anonymous profiles expose a narrow column set. Caller-scoped private routes verify Auth, resolve a profile and apply owner checks. Internal scheduler, rate-limit, ingest and metrics records are service-managed. Staged publication uses separate restricted grants. The policies below describe the migration replay, with Supabase Auth and Storage behavior supplied by the managed platform in real environments.

## Database functions

Execute roles include grants inherited from PUBLIC in the replay. A dash means none of the listed application roles can directly execute the function. Function execution and table access remain separate checks.

| Signature | Returns | Mode | Replay execute roles | Responsibility |
| --- | --- | --- | --- | --- |
| `catalogue_source.capture_change()` | `trigger` | Volatile, definer | — | Record staged mutation evidence in the source transaction. |
| `catalogue_source.read_changes(p_after bigint, p_through bigint, p_limit integer)` | `SETOF catalogue_source.outbox` | Stable, definer | `catalogue_projection_reader` | Read a bounded ordered outbox range. |
| `catalogue_source.read_publication_head()` | `bigint` | Stable, definer | `catalogue_projection_reader` | Read staged source authority and revision head. |
| `public.auth_profile_id()` | `uuid` | Stable, invoker | `anon`, `authenticated`, `service_role` | Resolve the app profile UUID from the authenticated identity. |
| `public.consume_api_rate_limit(p_bucket text, p_limit integer, p_window integer)` | `TABLE(allowed boolean, remaining integer, reset_at timestamp with time zone)` | Volatile, invoker | `service_role` | Atomically consume a shared mutation permit. |
| `public.explore_catalogue_page(p_type text, p_year integer, p_genre text, p_platform text, p_sort text, p_page integer, p_page_size integer, p_day date)` | `jsonb` | Stable, invoker | `anon`, `authenticated`, `service_role` | Rank, filter and page eligible public catalogue rows. |
| `public.explore_early_access(input_status text, input_tags text[], input_genres text[])` | `boolean` | Immutable, invoker | `authenticated`, `service_role` | Classify Early Access from source tags/lifecycle. |
| `public.explore_primary_safe(input_tags text[], input_genres text[], input_description text, input_title text)` | `boolean` | Immutable, invoker | `authenticated`, `service_role` | Calculate primary-catalogue safety eligibility. |
| `public.explore_public_content_allowed(input_tags text[], input_genres text[], input_description text, input_title text)` | `boolean` | Immutable, invoker | `anon`, `authenticated`, `service_role` | Evaluate lower-level public content rules. |
| `public.explore_source_unrestricted()` | `boolean` | Stable, invoker | `anon`, `authenticated`, `service_role` | Identify when ranking can use the compact projection. |
| `public.handle_new_user()` | `trigger` | Volatile, definer | — | Construct initial profiles for new Auth identities. |
| `public.is_admin_user()` | `boolean` | Stable, invoker | `authenticated`, `service_role` | Check verified profile role for policy/admin use. |
| `public.newest_browse_ids(p_day date, p_reviewed_slugs text[])` | `TABLE(id uuid, release_date date)` | Stable, invoker | `anon`, `authenticated` | Get bounded indexed Newest candidate UUIDs. |
| `public.read_certified_sitemap()` | `jsonb` | Stable, definer | `service_role` | Read a visibility-certified, unexpired sitemap snapshot. |
| `public.refresh_explore_classification()` | `trigger` | Volatile, invoker | `authenticated`, `service_role` | Maintain derived title and release eligibility fields. |
| `public.refresh_explore_inputs()` | `trigger` | Volatile, definer | — | Synchronize compact Explore inputs after writes. |
| `public.refresh_recent_game_momentum()` | `integer` | Volatile, invoker | `service_role` | Refresh recent aggregate player momentum. |
| `public.sync_review_helpful_count()` | `trigger` | Volatile, invoker | `anon`, `authenticated`, `service_role` | Synchronize the positive helpful count after vote changes. |
| `public.update_editorial_review_timestamp()` | `trigger` | Volatile, invoker | `anon`, `authenticated`, `service_role` | Maintain editorial modification time. |
| `public.update_msl_updated_at()` | `trigger` | Volatile, invoker | `anon`, `authenticated`, `service_role` | Maintain mobile listing modification time. |
| `public.update_updated_at_column()` | `trigger` | Volatile, invoker | `anon`, `authenticated`, `service_role` | Maintain modification time on app rows. |
| `public.validate_profile_username()` | `trigger` | Volatile, invoker | — | Enforce username integrity. |

## Application triggers

The Auth trigger attaches to the managed users table. Separately gated [catalogue operation bundles](../../ops/catalogue/README.md) can apply newer guard and capture definitions after approval.

| Relation | Trigger | Firing mode | Definition |
| --- | --- | --- | --- |
| `auth.users` | `on_auth_user_created` | Origin | `AFTER INSERT ON auth.users FOR EACH ROW EXECUTE FUNCTION handle_new_user()` |
| `public.editorial_reviews` | `catalogue_capture_change` | Origin | `AFTER INSERT OR DELETE OR UPDATE ON editorial_reviews FOR EACH ROW EXECUTE FUNCTION catalogue_source.capture_change('game_id')` |
| `public.editorial_reviews` | `editorial_reviews_updated_at` | Origin | `BEFORE UPDATE ON editorial_reviews FOR EACH ROW EXECUTE FUNCTION update_editorial_review_timestamp()` |
| `public.explore_inputs` | `catalogue_capture_change` | Origin | `AFTER INSERT OR DELETE OR UPDATE ON explore_inputs FOR EACH ROW EXECUTE FUNCTION catalogue_source.capture_change('id')` |
| `public.game_sources` | `catalogue_capture_change` | Origin | `AFTER INSERT OR DELETE OR UPDATE ON game_sources FOR EACH ROW EXECUTE FUNCTION catalogue_source.capture_change('game_id')` |
| `public.games` | `catalogue_capture_change` | Origin | `AFTER INSERT OR DELETE OR UPDATE ON games FOR EACH ROW EXECUTE FUNCTION catalogue_source.capture_change('id')` |
| `public.games` | `refresh_explore_inputs` | Origin | `AFTER INSERT OR UPDATE ON games FOR EACH ROW EXECUTE FUNCTION refresh_explore_inputs()` |
| `public.games` | `set_games_updated_at` | Origin | `BEFORE UPDATE ON games FOR EACH ROW EXECUTE FUNCTION update_updated_at_column()` |
| `public.games` | `zzz_refresh_explore_classification` | Origin | `BEFORE INSERT OR UPDATE OF title, franchise, developer, publisher, tags, genres, description, release_status, explore_title_key, explore_year_suffix, explore_franchise_key, explore_developer_key, explore_publisher_key, explore_primary_safe, explore_early_access ON games FOR EACH ROW EXECUTE FUNCTION refresh_explore_classification()` |
| `public.list_items` | `catalogue_capture_change` | Origin | `AFTER INSERT OR DELETE OR UPDATE ON list_items FOR EACH ROW EXECUTE FUNCTION catalogue_source.capture_change('game_id')` |
| `public.lists` | `catalogue_capture_change` | Origin | `AFTER INSERT OR DELETE OR UPDATE ON lists FOR EACH ROW EXECUTE FUNCTION catalogue_source.capture_change('id')` |
| `public.lists` | `set_lists_updated_at` | Origin | `BEFORE UPDATE ON lists FOR EACH ROW EXECUTE FUNCTION update_updated_at_column()` |
| `public.maintenance_item_due_state` | `catalogue_capture_change` | Origin | `AFTER INSERT OR DELETE OR UPDATE ON maintenance_item_due_state FOR EACH ROW EXECUTE FUNCTION catalogue_source.capture_change('game_id')` |
| `public.mobile_store_listings` | `catalogue_capture_change` | Origin | `AFTER INSERT OR DELETE OR UPDATE ON mobile_store_listings FOR EACH ROW EXECUTE FUNCTION catalogue_source.capture_change('game_id')` |
| `public.mobile_store_listings` | `set_mobile_store_listings_updated_at` | Origin | `BEFORE UPDATE ON mobile_store_listings FOR EACH ROW EXECUTE FUNCTION update_updated_at_column()` |
| `public.player_snapshots` | `catalogue_capture_change` | Origin | `AFTER INSERT OR DELETE OR UPDATE ON player_snapshots FOR EACH ROW EXECUTE FUNCTION catalogue_source.capture_change('game_id')` |
| `public.profiles` | `catalogue_capture_change` | Origin | `AFTER INSERT OR DELETE OR UPDATE ON profiles FOR EACH ROW EXECUTE FUNCTION catalogue_source.capture_change('id')` |
| `public.profiles` | `set_profiles_updated_at` | Origin | `BEFORE UPDATE ON profiles FOR EACH ROW EXECUTE FUNCTION update_updated_at_column()` |
| `public.profiles` | `validate_profile_username` | Origin | `BEFORE INSERT OR UPDATE OF username ON profiles FOR EACH ROW EXECUTE FUNCTION validate_profile_username()` |
| `public.review_comments` | `set_review_comments_updated_at` | Origin | `BEFORE UPDATE ON review_comments FOR EACH ROW EXECUTE FUNCTION update_updated_at_column()` |
| `public.review_votes` | `sync_votes_to_helpful` | Origin | `AFTER INSERT OR DELETE OR UPDATE ON review_votes FOR EACH ROW EXECUTE FUNCTION sync_review_helpful_count()` |
| `public.reviews` | `catalogue_capture_change` | Origin | `AFTER INSERT OR DELETE OR UPDATE ON reviews FOR EACH ROW EXECUTE FUNCTION catalogue_source.capture_change('game_id')` |
| `public.reviews` | `set_reviews_updated_at` | Origin | `BEFORE UPDATE ON reviews FOR EACH ROW EXECUTE FUNCTION update_updated_at_column()` |
| `public.steam_review_refresh_state` | `catalogue_capture_change` | Origin | `AFTER INSERT OR DELETE OR UPDATE ON steam_review_refresh_state FOR EACH ROW EXECUTE FUNCTION catalogue_source.capture_change('game_id')` |
| `public.steam_reviews` | `catalogue_capture_change` | Origin | `AFTER INSERT OR DELETE OR UPDATE ON steam_reviews FOR EACH ROW EXECUTE FUNCTION catalogue_source.capture_change('game_id')` |
| `public.user_games` | `catalogue_capture_change` | Origin | `AFTER INSERT OR DELETE OR UPDATE ON user_games FOR EACH ROW EXECUTE FUNCTION catalogue_source.capture_change('game_id')` |
| `public.user_games` | `set_user_games_updated_at` | Origin | `BEFORE UPDATE ON user_games FOR EACH ROW EXECUTE FUNCTION update_updated_at_column()` |

## Row-level policies

USING filters existing rows. WITH CHECK applies to inserted or resulting rows. Review table- and column-level grants alongside these policies.

| Relation | Policy | Action | Roles | Using | With check |
| --- | --- | --- | --- | --- | --- |
| `public.admin_audit_log` | `Service manage audit_log` | ALL / permissive | `service_role` | `true` | `true` |
| `public.api_provider_budgets` | `Service role full access to api_provider_budgets` | ALL / permissive | `service_role` | `true` | `true` |
| `public.api_provider_usage` | `Service role full access to api_provider_usage` | ALL / permissive | `service_role` | `true` | `true` |
| `public.api_rate_limits` | `Service manage API rate limits` | ALL / permissive | `service_role` | `true` | `true` |
| `public.editorial_reviews` | `Admins can delete editorial reviews` | DELETE / permissive | `authenticated` | `( SELECT is_admin_user() AS is_admin_user)` | — |
| `public.editorial_reviews` | `Admins can insert editorial reviews` | INSERT / permissive | `authenticated` | — | `(( SELECT is_admin_user() AS is_admin_user) AND (author_id = ( SELECT auth_profile_id() AS auth_profile_id)))` |
| `public.editorial_reviews` | `Admins can read unpublished editorial reviews` | SELECT / permissive | `authenticated` | `( SELECT is_admin_user() AS is_admin_user)` | — |
| `public.editorial_reviews` | `Admins can update editorial reviews` | UPDATE / permissive | `authenticated` | `( SELECT is_admin_user() AS is_admin_user)` | `( SELECT is_admin_user() AS is_admin_user)` |
| `public.editorial_reviews` | `Public can read published editorial reviews` | SELECT / permissive | `anon`, `authenticated` | `(is_published = true)` | — |
| `public.explore_input_state` | `explore_input_state_public` | SELECT / permissive | `anon`, `authenticated`, `service_role` | `true` | — |
| `public.explore_inputs` | `explore_inputs_source_visibility` | SELECT / permissive | `anon`, `authenticated`, `service_role` | `( SELECT explore_source_unrestricted() AS explore_source_unrestricted)` | — |
| `public.follows` | `Public read follows` | SELECT / permissive | `public` | `true` | — |
| `public.follows` | `Service manage follows` | ALL / permissive | `service_role` | `true` | `true` |
| `public.follows` | `Users delete own follows` | DELETE / permissive | `authenticated` | `(follower_id = ( SELECT auth_profile_id() AS auth_profile_id))` | — |
| `public.follows` | `Users insert own follows` | INSERT / permissive | `authenticated` | — | `(follower_id = ( SELECT auth_profile_id() AS auth_profile_id))` |
| `public.game_sources` | `Public read game_sources` | SELECT / permissive | `public` | `true` | — |
| `public.game_sources` | `Service insert game_sources` | INSERT / permissive | `service_role` | — | `true` |
| `public.game_sources` | `Service update game_sources` | UPDATE / permissive | `service_role` | `true` | `true` |
| `public.games` | `Public read games` | SELECT / permissive | `public` | `true` | — |
| `public.games` | `Service delete games` | DELETE / permissive | `service_role` | `true` | — |
| `public.games` | `Service insert games` | INSERT / permissive | `service_role` | — | `true` |
| `public.games` | `Service update games` | UPDATE / permissive | `service_role` | `true` | `true` |
| `public.gx_calendar_month_snapshots` | `Service manage gx_calendar_month_snapshots` | ALL / permissive | `service_role` | `true` | `true` |
| `public.ingest_runs` | `Ingest runs are publicly readable` | SELECT / permissive | `public` | `true` | — |
| `public.ingest_runs` | `Service manage ingest_runs` | ALL / permissive | `service_role` | `true` | `true` |
| `public.list_items` | `Public read list_items` | SELECT / permissive | `anon`, `authenticated` | `(EXISTS ( SELECT 1 FROM lists l WHERE ((l.id = list_items.list_id) AND (l.is_public OR (l.owner_id = ( SELECT auth_profile_id() AS auth_profile_id))))))` | — |
| `public.list_items` | `Service delete list_items` | DELETE / permissive | `service_role` | `true` | — |
| `public.list_items` | `Service insert list_items` | INSERT / permissive | `service_role` | — | `true` |
| `public.lists` | `Public read lists` | SELECT / permissive | `anon`, `authenticated` | `(is_public OR (owner_id = ( SELECT auth_profile_id() AS auth_profile_id)))` | — |
| `public.lists` | `Service insert lists` | INSERT / permissive | `service_role` | — | `true` |
| `public.lists` | `Service update lists` | UPDATE / permissive | `service_role` | `true` | `true` |
| `public.lists` | `Users insert own lists` | INSERT / permissive | `authenticated` | — | `(owner_id = ( SELECT auth_profile_id() AS auth_profile_id))` |
| `public.lists` | `Users update own lists` | UPDATE / permissive | `authenticated` | `(owner_id = ( SELECT auth_profile_id() AS auth_profile_id))` | — |
| `public.maintenance_item_due_state` | `maintenance_item_due_service` | ALL / permissive | `service_role` | `true` | `true` |
| `public.mobile_store_listings` | `Public read mobile_store_listings` | SELECT / permissive | `public` | `true` | — |
| `public.mobile_store_listings` | `Service manage mobile_store_listings` | ALL / permissive | `service_role` | `true` | `true` |
| `public.player_snapshots` | `Service delete player_snapshots` | DELETE / permissive | `service_role` | `true` | — |
| `public.player_snapshots` | `Service insert player_snapshots` | INSERT / permissive | `service_role` | — | `true` |
| `public.profiles` | `Public read profiles` | SELECT / permissive | `public` | `true` | — |
| `public.profiles` | `Service insert profiles` | INSERT / permissive | `service_role` | — | `true` |
| `public.profiles` | `Service update profiles` | UPDATE / permissive | `service_role` | `true` | `true` |
| `public.profiles` | `Users insert own profile` | INSERT / permissive | `authenticated` | — | `((auth_id = ( SELECT auth.uid() AS uid)) AND (COALESCE(role, 'user'::text) = 'user'::text))` |
| `public.profiles` | `Users update own profile` | UPDATE / permissive | `authenticated` | `(auth_id = ( SELECT auth.uid() AS uid))` | `(auth_id = ( SELECT auth.uid() AS uid))` |
| `public.review_comments` | `Public read comments` | SELECT / permissive | `public` | `true` | — |
| `public.review_comments` | `Service manage comments` | ALL / permissive | `service_role` | `true` | `true` |
| `public.review_comments` | `Users delete own comments` | DELETE / permissive | `authenticated` | `(profile_id = ( SELECT auth_profile_id() AS auth_profile_id))` | — |
| `public.review_comments` | `Users insert own comments` | INSERT / permissive | `authenticated` | — | `(profile_id = ( SELECT auth_profile_id() AS auth_profile_id))` |
| `public.review_comments` | `Users update own comments` | UPDATE / permissive | `authenticated` | `(profile_id = ( SELECT auth_profile_id() AS auth_profile_id))` | — |
| `public.review_votes` | `Public read votes` | SELECT / permissive | `public` | `true` | — |
| `public.review_votes` | `Service manage votes` | ALL / permissive | `service_role` | `true` | `true` |
| `public.review_votes` | `Users delete own votes` | DELETE / permissive | `authenticated` | `(profile_id = ( SELECT auth_profile_id() AS auth_profile_id))` | — |
| `public.review_votes` | `Users insert own votes` | INSERT / permissive | `authenticated` | — | `(profile_id = ( SELECT auth_profile_id() AS auth_profile_id))` |
| `public.review_votes` | `Users update own votes` | UPDATE / permissive | `authenticated` | `(profile_id = ( SELECT auth_profile_id() AS auth_profile_id))` | — |
| `public.reviews` | `Public read reviews` | SELECT / permissive | `public` | `true` | — |
| `public.reviews` | `Service insert reviews` | INSERT / permissive | `service_role` | — | `true` |
| `public.reviews` | `Service update reviews` | UPDATE / permissive | `service_role` | `true` | `true` |
| `public.reviews` | `Users insert own reviews` | INSERT / permissive | `authenticated` | — | `(profile_id = ( SELECT auth_profile_id() AS auth_profile_id))` |
| `public.reviews` | `Users update own reviews` | UPDATE / permissive | `authenticated` | `(profile_id = ( SELECT auth_profile_id() AS auth_profile_id))` | — |
| `public.scheduler_runs` | `Service manage scheduler_runs` | ALL / permissive | `service_role` | `true` | `true` |
| `public.steam_review_refresh_state` | `Service manage Steam refresh state` | ALL / permissive | `service_role` | `true` | `true` |
| `public.steam_reviews` | `Service manage steam_reviews` | ALL / permissive | `service_role` | `true` | `true` |
| `public.steam_reviews` | `Steam reviews are publicly readable` | SELECT / permissive | `public` | `true` | — |
| `public.user_games` | `Service manage user_games` | ALL / permissive | `service_role` | `true` | `true` |
| `public.user_games` | `Users delete own user_games` | DELETE / permissive | `authenticated` | `(user_id = ( SELECT auth_profile_id() AS auth_profile_id))` | — |
| `public.user_games` | `Users insert own user_games` | INSERT / permissive | `authenticated` | — | `(user_id = ( SELECT auth_profile_id() AS auth_profile_id))` |
| `public.user_games` | `Users read own user_games` | SELECT / permissive | `authenticated` | `(user_id = ( SELECT auth_profile_id() AS auth_profile_id))` | — |
| `public.user_games` | `Users update own user_games` | UPDATE / permissive | `authenticated` | `(user_id = ( SELECT auth_profile_id() AS auth_profile_id))` | `(user_id = ( SELECT auth_profile_id() AS auth_profile_id))` |
| `storage.objects` | `Public avatar read access` | SELECT / permissive | `public` | `(bucket_id = 'avatars'::text)` | — |
| `storage.objects` | `Users can delete own avatar` | DELETE / permissive | `authenticated` | `((bucket_id = 'avatars'::text) AND ((name = ANY (ARRAY[((( SELECT auth.uid() AS uid))::text \|\| '.jpeg'::text), ((( SELECT auth.uid() AS uid))::text \|\| '.jpg'::text), ((( SELECT auth.uid() AS uid))::text \|\| '.png'::text), ((( SELECT auth.uid() AS uid))::text \|\| '.webp'::text)])) OR ((storage.foldername(name))[1] = (( SELECT auth.uid() AS uid))::text)))` | — |
| `storage.objects` | `Users can update own avatar` | UPDATE / permissive | `authenticated` | `((bucket_id = 'avatars'::text) AND ((name = ANY (ARRAY[((( SELECT auth.uid() AS uid))::text \|\| '.jpeg'::text), ((( SELECT auth.uid() AS uid))::text \|\| '.jpg'::text), ((( SELECT auth.uid() AS uid))::text \|\| '.png'::text), ((( SELECT auth.uid() AS uid))::text \|\| '.webp'::text)])) OR ((storage.foldername(name))[1] = (( SELECT auth.uid() AS uid))::text)))` | `((bucket_id = 'avatars'::text) AND ((name = ANY (ARRAY[((( SELECT auth.uid() AS uid))::text \|\| '.jpeg'::text), ((( SELECT auth.uid() AS uid))::text \|\| '.jpg'::text), ((( SELECT auth.uid() AS uid))::text \|\| '.png'::text), ((( SELECT auth.uid() AS uid))::text \|\| '.webp'::text)])) OR ((storage.foldername(name))[1] = (( SELECT auth.uid() AS uid))::text)))` |
| `storage.objects` | `Users can upload own avatar` | INSERT / permissive | `authenticated` | — | `((bucket_id = 'avatars'::text) AND ((name = ANY (ARRAY[((( SELECT auth.uid() AS uid))::text \|\| '.jpeg'::text), ((( SELECT auth.uid() AS uid))::text \|\| '.jpg'::text), ((( SELECT auth.uid() AS uid))::text \|\| '.png'::text), ((( SELECT auth.uid() AS uid))::text \|\| '.webp'::text)])) OR ((storage.foldername(name))[1] = (( SELECT auth.uid() AS uid))::text)))` |

## Views

- `public.api_provider_daily_usage` aggregates provider totals by day. Security-invoker operation preserves caller privileges.

## Ordered migrations

| Order | Migration | Effect |
| ---: | --- | --- |
| 1 | [`000_initial_schema.sql`](../../supabase/migrations/000_initial_schema.sql) | Initial profiles, games, sources, reviews and list tables. |
| 2 | [`001_multi_source.sql`](../../supabase/migrations/001_multi_source.sql) | Extend provider metadata and multi-source fields. |
| 3 | [`002_player_snapshots.sql`](../../supabase/migrations/002_player_snapshots.sql) | Add player snapshot history and refresh evidence. |
| 4 | [`003_security_lint_fixes.sql`](../../supabase/migrations/003_security_lint_fixes.sql) | Fix function search paths and limit privileged policies. |
| 5 | [`004_user_features.sql`](../../supabase/migrations/004_user_features.sql) | Link profiles to Auth and add library, follow, comment and vote tables. |
| 6 | [`005_admin_role.sql`](../../supabase/migrations/005_admin_role.sql) | Add database-backed administrator role. |
| 7 | [`006_admin_overrides.sql`](../../supabase/migrations/006_admin_overrides.sql) | Add editorial and manual game overrides. |
| 8 | [`007_refresh_lock.sql`](../../supabase/migrations/007_refresh_lock.sql) | Add refresh concurrency locking. |
| 9 | [`008_refresh_started_at.sql`](../../supabase/migrations/008_refresh_started_at.sql) | Track refresh lease start and stale recovery. |
| 10 | [`009_provisional_and_audit.sql`](../../supabase/migrations/009_provisional_and_audit.sql) | Add provisional state and admin audit records. |
| 11 | [`010_rls_refactor.sql`](../../supabase/migrations/010_rls_refactor.sql) | Replace duplicated policies with a caller-profile helper. |
| 12 | [`011_storage_avatars.sql`](../../supabase/migrations/011_storage_avatars.sql) | Create avatar bucket and initial object ownership rules. |
| 13 | [`012_steam_reviews_and_ingest_runs.sql`](../../supabase/migrations/012_steam_reviews_and_ingest_runs.sql) | Add Steam excerpt cache and ingest receipts. |
| 14 | [`013_mobile_store_listings_rls.sql`](../../supabase/migrations/013_mobile_store_listings_rls.sql) | Add mobile store listing evidence and policies. |
| 15 | [`014_comprehensive_security_fix.sql`](../../supabase/migrations/014_comprehensive_security_fix.sql) | Harden service, owner and role privilege boundaries. |
| 16 | [`015_verdict_scoring.sql`](../../supabase/migrations/015_verdict_scoring.sql) | Add community/critic/Verdict scores, confidence and indexes. |
| 17 | [`016_media_provenance.sql`](../../supabase/migrations/016_media_provenance.sql) | Persist media provenance and completeness evidence. |
| 18 | [`017_api_provider_usage.sql`](../../supabase/migrations/017_api_provider_usage.sql) | Add provider usage buckets and reservation budgets. |
| 19 | [`018_public_safety_columns.sql`](../../supabase/migrations/018_public_safety_columns.sql) | Persist catalogue content safety markers. |
| 20 | [`019_gx_cache_table.sql`](../../supabase/migrations/019_gx_cache_table.sql) | Create the durable GX feed cache. |
| 21 | [`020_editorial_reviews.sql`](../../supabase/migrations/020_editorial_reviews.sql) | Add authored editorial reviews and publication state. |
| 22 | [`021_system_list_governance.sql`](../../supabase/migrations/021_system_list_governance.sql) | Govern system-curated list identity and placement. |
| 23 | [`022_gx_calendar_month_snapshots.sql`](../../supabase/migrations/022_gx_calendar_month_snapshots.sql) | Persist GX calendar month snapshots. |
| 24 | [`023_sanitize_username_trigger.sql`](../../supabase/migrations/023_sanitize_username_trigger.sql) | Sanitize Auth-created profile names. |
| 25 | [`024_score_source_columns.sql`](../../supabase/migrations/024_score_source_columns.sql) | Persist per-provider review counts and attribution. |
| 26 | [`025_review_helpful_upvote_count.sql`](../../supabase/migrations/025_review_helpful_upvote_count.sql) | Maintain the helpful count from positive votes. |
| 27 | [`026_profile_auth_insert_policy.sql`](../../supabase/migrations/026_profile_auth_insert_policy.sql) | Permit narrowly scoped authenticated profile bootstrap. |
| 28 | [`20260403061500_fix_provider_usage_view_security.sql`](../../supabase/migrations/20260403061500_fix_provider_usage_view_security.sql) | Use invoker semantics for the provider roll-up. |
| 29 | [`20260403062000_add_player_snapshots_recorded_at_index.sql`](../../supabase/migrations/20260403062000_add_player_snapshots_recorded_at_index.sql) | Index player snapshot observation time. |
| 30 | [`20260403063000_lock_internal_tables_and_batch_momentum.sql`](../../supabase/migrations/20260403063000_lock_internal_tables_and_batch_momentum.sql) | Lock internal tables and batch derived player momentum. |
| 31 | [`20260403064000_add_homepage_surface_indexes.sql`](../../supabase/migrations/20260403064000_add_homepage_surface_indexes.sql) | Index homepage recommendation and top-rated pools. |
| 32 | [`20260404223411_harden_editorial_rls_and_internal_indexes.sql`](../../supabase/migrations/20260404223411_harden_editorial_rls_and_internal_indexes.sql) | Harden editorial/admin RLS and internal access indexes. |
| 33 | [`20260406113518_harden_profile_username_trigger.sql`](../../supabase/migrations/20260406113518_harden_profile_username_trigger.sql) | Improve Auth profile naming and collision recovery. |
| 34 | [`20260721000000_add_players_updated_at.sql`](../../supabase/migrations/20260721000000_add_players_updated_at.sql) | Track player evidence freshness separately from metadata. |
| 35 | [`20260910000000_add_related_games_filter_indexes.sql`](../../supabase/migrations/20260910000000_add_related_games_filter_indexes.sql) | Index Related Games genre, tags, studio and franchise. |
| 36 | [`20261110175651_secure_profiles_and_private_lists.sql`](../../supabase/migrations/20261110175651_secure_profiles_and_private_lists.sql) | Restrict profile columns and enforce private list ownership. |
| 37 | [`20261110180133_steam_review_refresh_state.sql`](../../supabase/migrations/20261110180133_steam_review_refresh_state.sql) | Persist Steam review refresh state. |
| 38 | [`20261110181537_shared_mutation_rate_limits.sql`](../../supabase/migrations/20261110181537_shared_mutation_rate_limits.sql) | Add shared mutation-rate counters and RPC. |
| 39 | [`20261110190614_restrict_internal_functions.sql`](../../supabase/migrations/20261110190614_restrict_internal_functions.sql) | Restrict internal function execution. |
| 40 | [`20261110191807_preserve_public_editorial_reads.sql`](../../supabase/migrations/20261110191807_preserve_public_editorial_reads.sql) | Keep published editorial reads reachable. |
| 41 | [`20261110202120_index_catalog_text_search.sql`](../../supabase/migrations/20261110202120_index_catalog_text_search.sql) | Add trigram indexes for game title, studio and publisher. |
| 42 | [`20261114121612_isolate_private_profile_library_and_avatars.sql`](../../supabase/migrations/20261114121612_isolate_private_profile_library_and_avatars.sql) | Isolate private profile/library data and avatar writes. |
| 43 | [`20261115094938_enforce_username_integrity.sql`](../../supabase/migrations/20261115094938_enforce_username_integrity.sql) | Enforce normalized username integrity and uniqueness. |
| 44 | [`20261115191625_optimize_public_explore_queries.sql`](../../supabase/migrations/20261115191625_optimize_public_explore_queries.sql) | Rank and page public Explore with caller RLS. |
| 45 | [`20261115203820_cache_explore_classification.sql`](../../supabase/migrations/20261115203820_cache_explore_classification.sql) | Cache derived Explore classification and maintain it on edits. |
| 46 | [`20261116101802_maintain_live_explore_inputs.sql`](../../supabase/migrations/20261116101802_maintain_live_explore_inputs.sql) | Maintain the compact live Explore input table. |
| 47 | [`20261117141832_respect_verified_full_release_status.sql`](../../supabase/migrations/20261117141832_respect_verified_full_release_status.sql) | Respect verified full release status. |
| 48 | [`20261117141906_index_homepage_trending_pool.sql`](../../supabase/migrations/20261117141906_index_homepage_trending_pool.sql) | Index the homepage Trending pool. |
| 49 | [`20261117185654_index_default_browse_pool.sql`](../../supabase/migrations/20261117185654_index_default_browse_pool.sql) | Index default Browse candidates. |
| 50 | [`20261118080200_index_browse_trending_pool.sql`](../../supabase/migrations/20261118080200_index_browse_trending_pool.sql) | Index the Browse Trending pool. |
| 51 | [`20261118140247_distinguish_mature_from_adult_only.sql`](../../supabase/migrations/20261118140247_distinguish_mature_from_adult_only.sql) | Separate mature catalogue content from adult-only exclusions. |
| 52 | [`20261119153400_cover_browse_trending_ids.sql`](../../supabase/migrations/20261119153400_cover_browse_trending_ids.sql) | Cover Browse Trending candidate IDs before hydration. |
| 53 | [`20261124161111_maintenance_item_due_state.sql`](../../supabase/migrations/20261124161111_maintenance_item_due_state.sql) | Persist per-item maintenance due state. |
| 54 | [`20261128182700_add_indexed_newest_browse.sql`](../../supabase/migrations/20261128182700_add_indexed_newest_browse.sql) | Prepare indexed Newest Browse. Runtime use remains gated. |
| 55 | [`20261128201800_capture_catalogue_publication.sql`](../../supabase/migrations/20261128201800_capture_catalogue_publication.sql) | Stage authority, outbox, sitemap membership and certified reader. |

## Separately gated operational SQL

The DDL inventory records committed migrations. Source guards, withdrawal bridge, dirty-key capture, outbox batching and rollback bundles live alongside the [catalogue runbook](../../ops/catalogue/README.md). Hosted installation requires separate authority and readiness evidence. The replay used synthetic managed-schema stand-ins and no production rows, credentials or Storage objects.
