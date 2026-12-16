-- Private comparison receipts. Never advance a game's full enrichment clock here.
create table public.igdb_rotation (
  game_id uuid primary key references public.games(id) on delete cascade,
  provider_id integer not null check (provider_id > 0),
  attempted_at timestamptz not null,
  checked_at timestamptz,
  provider_updated_at timestamptz,
  outcome text not null check (outcome in ('current','patched','pending','review','missing','unavailable')),
  failures integer not null check (failures between 0 and 6),
  due_at timestamptz not null
);
alter table public.igdb_rotation enable row level security;
revoke all on public.igdb_rotation from public,anon,authenticated;
grant select,insert,update,delete on public.igdb_rotation to service_role;
create policy igdb_rotation_service on public.igdb_rotation for all to service_role using (true) with check (true);
-- Record the previous milestone in the same transaction as the transition.
create table public.igdb_release_transition (
  game_id uuid not null references public.games(id) on delete cascade,
  provider_id integer not null,
  previous_status text,
  previous_date date,
  full_release date not null,
  provider_updated_at timestamptz not null,
  observed_at timestamptz not null default now(),
  primary key(game_id,provider_id,full_release)
);
alter table public.igdb_release_transition enable row level security;
revoke all on public.igdb_release_transition from public,anon,authenticated;
grant select,insert on public.igdb_release_transition to service_role;
create policy igdb_transition_service on public.igdb_release_transition for all to service_role using (true) with check (true);
