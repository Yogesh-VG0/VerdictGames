CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  _raw_name TEXT;
  _base TEXT;
  _final TEXT;
  _suffix TEXT;
  _exists BOOLEAN;
  _attempts INT := 0;
BEGIN
  _raw_name := COALESCE(NULLIF(NEW.raw_user_meta_data ->> 'preferred_username',''), 'player_' || left(replace(NEW.id::text,'-',''),12));

  _base := substring(lower(regexp_replace(_raw_name, '[^a-zA-Z0-9_]', '', 'g')) FROM 1 FOR 24);
  IF length(_base) < 3 OR _base IN (
    'admin',
    'administrator',
    'mod',
    'moderator',
    'system',
    'verdict',
    'verdictgames',
    'support',
    'help',
    'staff',
    'official',
    'root',
    'null',
    'undefined',
    'api',
    'www',
    'blog',
    'news'
  ) THEN
    _base := 'user';
  END IF;

  _final := _base;

  LOOP
    SELECT EXISTS(SELECT 1 FROM public.profiles WHERE username = _final) INTO _exists;
    EXIT WHEN NOT _exists AND _final NOT IN (
      'admin',
      'administrator',
      'mod',
      'moderator',
      'system',
      'verdict',
      'verdictgames',
      'support',
      'help',
      'staff',
      'official',
      'root',
      'null',
      'undefined',
      'api',
      'www',
      'blog',
      'news'
    );
    _attempts := _attempts + 1;
    IF _attempts > 20 THEN
      RAISE EXCEPTION 'Could not allocate an available username';
    END IF;
    _suffix := floor(1000 + random() * 9000)::TEXT;
    _final := substring(_base FROM 1 FOR 19) || '_' || _suffix;
  END LOOP;

  INSERT INTO public.profiles (auth_id, username, display_name, avatar_url)
  VALUES (
    NEW.id,
    _final,
    _final,
    COALESCE(NEW.raw_user_meta_data ->> 'avatar_url', '')
  );
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.sync_review_helpful_count() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $sync$
DECLARE target uuid;
BEGIN
 IF TG_RELID <> 'public.review_votes'::regclass THEN RAISE EXCEPTION 'Unexpected relation'; END IF;
 target:=coalesce(NEW.review_id,OLD.review_id);
 UPDATE public.reviews SET helpful=(SELECT count(*) FROM public.review_votes WHERE review_id=target AND value=1) WHERE id=target;
 IF TG_OP='UPDATE' AND OLD.review_id IS DISTINCT FROM NEW.review_id THEN
   UPDATE public.reviews SET helpful=(SELECT count(*) FROM public.review_votes WHERE review_id=OLD.review_id AND value=1) WHERE id=OLD.review_id;
 END IF;
 RETURN NULL;
END $sync$;

alter function public.sync_review_helpful_count() security definer set search_path = '';
revoke all on function public.sync_review_helpful_count() from public, anon, authenticated;

revoke insert, update on public.reviews from authenticated;
grant insert (game_id, profile_id, rating, title, body, pros, cons, platform) on public.reviews to authenticated;
grant update (rating, title, body, pros, cons, platform) on public.reviews to authenticated;

revoke insert, update, delete on public.lists, public.list_items from authenticated;

create unique index reviews_one_per_game on public.reviews (profile_id, game_id);
alter table public.reviews add constraint reviews_text_limits check (
  length(title) <= 200 and length(body) <= 10000
  and cardinality(pros) <= 10 and cardinality(cons) <= 10
  and length(array_to_string(pros, '')) <= 2000
  and length(array_to_string(cons, '')) <= 2000) not valid;
alter table public.profiles add constraint profiles_text_limits check (
  length(display_name) <= 100 and length(bio) <= 1000
  and length(avatar_url) <= 2048 and cardinality(favorite_genres) <= 20) not valid;

ALTER TABLE public.profiles VALIDATE CONSTRAINT profiles_text_limits;
ALTER TABLE public.reviews VALIDATE CONSTRAINT reviews_text_limits;
