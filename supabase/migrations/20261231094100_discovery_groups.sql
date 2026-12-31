-- Shared public editorial metadata. Only server reads and scheduled database writes.
create table public.discovery_groups (
  key text primary key check (length(key) between 3 and 180),
  payload jsonb not null check (jsonb_typeof(payload)='object' and octet_length(payload::text)<=32000),
  saved_at timestamptz not null default now()
);
alter table public.discovery_groups enable row level security;
revoke all on public.discovery_groups from public, anon, authenticated, service_role;
grant select on public.discovery_groups to service_role;

-- Never expose the graph through anonymous PostgREST. Only hydrate published IDs.
create view public.discovery_similar_cards with (security_invoker=true) as
select s.key,coalesce(cards.items,'[]'::jsonb) as cards
from public.discovery_groups s
cross join lateral (
  select jsonb_agg(to_jsonb(c) order by c.position) as items from (
    select i.position,g.id,g.slug,g.title,g.cover_image,g.header_image,g.genres,g.tags,
      g.release_date,g.release_status,g.is_adult,g.is_provisional,g.igdb_id,g.rawg_id,
      g.steam_app_id,g.verdict_label,g.platforms,g.developer,g.franchise,g.score,
      g.verdict_score,g.confidence,g.review_count,left(g.description,1500) as description
    from jsonb_array_elements_text(s.payload->'ids') with ordinality as i(id,position)
    join public.games g on g.id=i.id::uuid
    where i.position<=12 and g.is_adult=false and g.is_provisional=false
      and g.release_date<=current_date
  ) c
) cards
where s.key like 'similar:%' and jsonb_typeof(s.payload->'ids')='array';
revoke all on public.discovery_similar_cards from public,anon,authenticated,service_role;
grant select on public.discovery_similar_cards to service_role;
