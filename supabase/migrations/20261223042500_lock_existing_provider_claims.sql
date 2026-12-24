-- No role, ACL, trigger mode or provider data changes.
do $verify$
begin
  if not exists (
    select from pg_catalog.pg_proc p where oid='public.claim_game_provider_ids()'::regprocedure
    and not p.prosecdef and p.proconfig=array['search_path=""']
    and encode(sha256(convert_to(replace(p.prosrc,chr(13)||chr(10),chr(10)),'UTF8')),'hex')='8a81cd9109585a8e5cd391e6687ffd3c45114df4fc30138730a51b74a27dd8db'
  ) then raise exception 'Unexpected provider claim trigger'; end if;
end $verify$;

create or replace function public.claim_game_provider_ids() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare
  claim record;
  current_game public.games%rowtype;
begin
  select * into current_game from public.games where id = new.id;
  if not found then return null; end if;

  for claim in
    select * from (values
      ('rawg', new.rawg_id, old.rawg_id, current_game.rawg_id),
      ('steam', new.steam_app_id, old.steam_app_id, current_game.steam_app_id),
      ('igdb', new.igdb_id, old.igdb_id, current_game.igdb_id)
    ) as v(provider, external_id, previous_id, final_id)
    where external_id is not null and external_id is distinct from previous_id
      and external_id = final_id
  loop
    if claim.external_id <= 0 or exists (
      select from public.games g where g.id <> new.id and (
        (claim.provider = 'steam' and g.steam_app_id = claim.external_id) or
        (claim.provider = 'rawg' and g.rawg_id = claim.external_id) or
        (claim.provider = 'igdb' and g.igdb_id = claim.external_id)
      )
    ) then
      raise exception 'Invalid or shared provider identity' using errcode = '23514';
    end if;

    -- A scoped importer can already have inserted provenance in this
    -- transaction. Lock that exact owner without firing an INSERT statement
    -- trigger. Missing and competing claims still use unique arbitration.
    perform 1 from public.game_sources
      where source_name = claim.provider and source_game_id = claim.external_id::text
        and game_id = new.id for update;
    if found then continue; end if;

    -- The unique index arbitrates even if both importers passed preflight.
    insert into public.game_sources(game_id, source_name, source_game_id)
    values (new.id, claim.provider, claim.external_id::text)
    on conflict (source_name, source_game_id) do nothing;
    perform 1 from public.game_sources
      where source_name = claim.provider and source_game_id = claim.external_id::text
        and game_id = new.id for update;
    if not found then
      raise exception 'Provider mapping ownership conflict' using errcode = '23514';
    end if;
  end loop;
  return null;
end;
$$;
