-- Public editorial data, refreshed off the request path. No browser grants.
create table public.discovery_snapshots (
  kind text not null check (kind in ('game','events')),
  source_id integer not null,
  game_id uuid,
  payload jsonb not null check (jsonb_typeof(payload) = 'object'),
  saved_at timestamp with time zone not null default now(),
  primary key(kind, source_id),
  unique(game_id),
  check ((kind='game' and source_id>0 and game_id is not null and octet_length(payload::text)<=8192)
      or (kind='events' and source_id=0 and game_id is null and octet_length(payload::text)<=100000))
);
alter table public.discovery_snapshots enable row level security;
revoke all on public.discovery_snapshots from public, anon, authenticated, service_role;
grant select on public.discovery_snapshots to service_role;
