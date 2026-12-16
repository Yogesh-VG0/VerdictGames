-- One snapshot, no caller-supplied owner. Apply only through the protected
-- migration path before enabling OWNER_AGGREGATE_ENABLED on private Workers.
create function public.my_library_summary_v1()
returns jsonb language sql stable security invoker
set search_path = ''
set row_security = on
as $$
  with owner as materialized (select public.auth_profile_id() as id),
  entries as materialized (
    select u.game_id, u.status, u.personal_rating, u.hours_played, g.genres
    from public.user_games u join public.games g on g.id = u.game_id
    where u.user_id = (select id from owner)
  ), counts as (
    select genre, count(*) as n from entries, unnest(genres) as genre
    group by genre
  )
  select case when (select id from owner) is not null
    and count(*) = count(distinct game_id)
    and count(*) filter (where personal_rating not between 0 and 100) = 0
    then jsonb_build_object(
      'owner', (select id from owner),
      'total', count(*),
      'wishlist', count(*) filter (where status = 'wishlist'),
      'playing', count(*) filter (where status = 'playing'),
      'completed', count(*) filter (where status = 'completed'),
      'paused', count(*) filter (where status = 'paused'),
      'dropped', count(*) filter (where status = 'dropped'),
      'totalHours', coalesce(sum(hours_played),0),
      'averageRating', coalesce(round(avg(personal_rating)),0),
      'genreBreakdown', coalesce((select jsonb_object_agg(genre,n) from counts),'{}'::jsonb)
    ) end
  from entries;
$$;
revoke all on function public.my_library_summary_v1() from public, anon, service_role;
grant execute on function public.my_library_summary_v1() to authenticated;
