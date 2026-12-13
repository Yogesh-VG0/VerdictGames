-- Only a measured sample can identify its Steam app. Leave legacy samples unbound.
alter table public.player_snapshots add column if not exists steam_app_id bigint check (steam_app_id > 0);

-- The guarded Steam writer computes growth and stores the corresponding
-- observation atomically. Retire the older adjacent-sample recalculation.
revoke execute on function public.refresh_recent_game_momentum() from service_role;
