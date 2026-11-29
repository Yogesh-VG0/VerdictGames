
CREATE TABLE public.games(id uuid PRIMARY KEY, slug text, title text, developer text, cover_image text, tags text[], genres text[], description text, current_players integer);
CREATE TABLE public.profiles(id uuid PRIMARY KEY, username text, email text);
CREATE TABLE public.lists(id uuid PRIMARY KEY, slug text, is_public boolean);
CREATE TABLE public.explore_inputs(id uuid PRIMARY KEY);
CREATE TABLE public.gx_cache(feed_key text PRIMARY KEY,payload jsonb,fetched_at timestamptz,updated_at timestamptz);
DO $$ DECLARE n text; BEGIN
FOREACH n IN ARRAY ARRAY['editorial_reviews','game_sources','list_items','maintenance_item_due_state','mobile_store_listings','player_snapshots','reviews','steam_review_refresh_state','steam_reviews','user_games'] LOOP
EXECUTE format('CREATE TABLE public.%I(id uuid PRIMARY KEY,game_id uuid NOT NULL REFERENCES public.games ON DELETE CASCADE, private_payload text)',n);
END LOOP;
END $$;
ALTER TABLE public.games ENABLE ROW LEVEL SECURITY;
CREATE POLICY games_visible ON public.games FOR SELECT TO anon USING (true);
GRANT SELECT ON public.games TO anon;
GRANT SELECT (id, username) ON public.profiles TO anon;
GRANT SELECT ON public.lists TO anon;
