-- Shared public editorial metadata. Only server reads and scheduled database writes.
create table public.discovery_groups (
  key text primary key check (length(key) between 3 and 180),
  payload jsonb not null check (jsonb_typeof(payload)='object' and octet_length(payload::text)<=32000),
  saved_at timestamptz not null default now()
);
alter table public.discovery_groups enable row level security;
revoke all on public.discovery_groups from public, anon, authenticated, service_role;
grant select on public.discovery_groups to service_role;
